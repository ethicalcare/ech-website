-- Planning-only, structured future availability. This does not replace reviewed
-- dispatch windows, authorize assignments, or change committed visits.
begin;
create table public.ech_staff_future_availability (
  staff_id uuid primary key references public.ech_staff_profiles(staff_id),
  version bigint not null default 1 check (version between 1 and 9007199254740991),
  employment_type text not null default 'unclassified'
    check (employment_type in ('unclassified','full_time','part_time','casual'))
);
create table public.ech_staff_future_availability_windows (
  staff_id uuid not null references public.ech_staff_future_availability(staff_id),
  starts_at timestamptz(3) not null,
  ends_at timestamptz(3) not null,
  kind text not null check (kind in ('available','unavailable')),
  primary key (staff_id,starts_at),
  check (isfinite(starts_at) and isfinite(ends_at) and starts_at < ends_at)
);
create index ech_staff_future_availability_windows_end on public.ech_staff_future_availability_windows(staff_id,ends_at);
alter table public.ech_staff_future_availability enable row level security;
alter table public.ech_staff_future_availability_windows enable row level security;
revoke all on public.ech_staff_future_availability,public.ech_staff_future_availability_windows from public,anon,authenticated,service_role;

-- Both operations repeat the existing active-session and scoped staff-membership
-- checks. No caller may enumerate arbitrary staff records or write the tables.
create function public.ech_staff_future_availability_read(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.ech_memberships; target public.ech_memberships; manager boolean;
begin
  if p_staff is null or public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
  select m.* into actor from public.ech_memberships m where m.user_id=auth.uid() and m.active;
  if not found then raise sqlstate 'PT403'; end if;
  select m.* into target from public.ech_memberships m where m.user_id=p_staff and m.active
    and m.operational_role='staff' and not m.application_admin and not m.technical_admin
    and not m.delegated_user_admin;
  if not found then raise sqlstate 'PT403'; end if;
  manager:=actor.application_admin or (actor.delegated_user_admin and actor.operational_role='manager'
    and not actor.technical_admin and public.ech_managed_account(target));
  if manager is not true and actor.user_id is distinct from p_staff then raise sqlstate 'PT403'; end if;
  if not exists (select 1 from public.ech_staff_profiles where staff_id=p_staff) then return null; end if;
  return (select jsonb_build_object(
    'version',coalesce(a.version,0),'employmentType',coalesce(a.employment_type,'unclassified'),
    'windows',coalesce((select jsonb_agg(jsonb_build_object('start',w.starts_at,'end',w.ends_at,'kind',w.kind)
      order by w.starts_at) from public.ech_staff_future_availability_windows w where w.staff_id=p_staff),'[]'::jsonb),
    'conflicts',case when manager then coalesce((
      select jsonb_agg(jsonb_build_object('visitId',v.id,'status',v.status,'start',v.starts_at,'end',v.ends_at)
        order by v.starts_at,v.id)
      from public.ech_schedule_visits v join public.ech_schedule_workers worker on worker.id=v.worker_id
      where worker.user_id=p_staff and v.status in ('Assigned','Confirmed','In progress')
        and exists (select 1 from public.ech_staff_future_availability_windows w
          where w.staff_id=p_staff and w.kind='unavailable'
            and w.starts_at<v.ends_at and w.ends_at>v.starts_at)
    ),'[]'::jsonb) else null end)
    from (select 1) seed left join public.ech_staff_future_availability a on a.staff_id=p_staff);
end;
$$;

-- Entire replacement has one optimistic version; validation precedes deletion.
-- A conflicting request is retained for manager review, not silently reconciled.
create function public.ech_staff_future_availability_save(
  p_staff uuid,p_expected_version bigint,p_employment_type text,p_windows jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare actor public.ech_memberships; target public.ech_memberships;
  current_version bigint; current_type text; manager boolean; item jsonb; start_text text; end_text text;
  window_start timestamptz; window_end timestamptz; previous_end timestamptz;
  next_version bigint;
begin
  if p_staff is null or p_expected_version is null or p_expected_version < 0
    or p_expected_version >= 9007199254740991
    or p_employment_type is null or p_employment_type not in ('unclassified','full_time','part_time','casual')
    or jsonb_typeof(p_windows) is distinct from 'array' or jsonb_array_length(p_windows)>100
    or public.ech_session_active() is not true then raise sqlstate 'PT400'; end if;
  -- Match dispatch's advisory-before-row order. Hold through replacement and
  -- commit so a visit cannot validate against a superseded window snapshot.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise sqlstate 'PT409' using message='Availability saves require read committed isolation';
  end if;
  perform pg_advisory_xact_lock(617243902117::bigint);
  select m.* into actor from public.ech_memberships m where m.user_id=auth.uid() and m.active for share;
  if not found then raise sqlstate 'PT403'; end if;
  select m.* into target from public.ech_memberships m where m.user_id=p_staff and m.active
    and m.operational_role='staff' and not m.application_admin and not m.technical_admin
    and not m.delegated_user_admin for share;
  if not found then raise sqlstate 'PT403'; end if;
  manager:=actor.application_admin or (actor.delegated_user_admin and actor.operational_role='manager'
    and not actor.technical_admin and public.ech_managed_account(target));
  if manager is not true and actor.user_id is distinct from p_staff then raise sqlstate 'PT403'; end if;
  perform 1 from public.ech_staff_profiles where staff_id=p_staff for update;
  if not found then raise sqlstate 'PT409'; end if;
  select version,employment_type into current_version,current_type
    from public.ech_staff_future_availability where staff_id=p_staff for update;
  if coalesce(current_version,0)<>p_expected_version then raise sqlstate 'PT409'; end if;
  -- Staff can set their own future windows but never classify their employment.
  -- The exact current type is an optimistic pin, not an authority grant.
  if manager is not true and p_employment_type is distinct from coalesce(current_type,'unclassified')
    then raise sqlstate 'PT403'; end if;
  -- Refuse unsupported shapes and ambiguous timezone-free timestamps. Parsed
  -- instants must round-trip exactly at millisecond precision.
  for item in select value from jsonb_array_elements(p_windows) loop
    if jsonb_typeof(item) is distinct from 'object' or not item ?& array['start','end','kind']
      or item - array['start','end','kind']::text[] <> '{}'::jsonb
      or jsonb_typeof(item->'start') is distinct from 'string'
      or jsonb_typeof(item->'end') is distinct from 'string'
      or jsonb_typeof(item->'kind') is distinct from 'string'
      or item->>'kind' not in ('available','unavailable') then raise sqlstate 'PT400'; end if;
    start_text:=item->>'start'; end_text:=item->>'end';
    if start_text !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
      or end_text !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
      then raise sqlstate 'PT400'; end if;
    begin
      window_start:=start_text::timestamptz; window_end:=end_text::timestamptz;
    exception when invalid_datetime_format or datetime_field_overflow then raise sqlstate 'PT400'; end;
    if to_char(window_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')<>start_text
      or to_char(window_end at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')<>end_text
      or window_start<clock_timestamp() or window_end<=window_start
      or window_end>window_start+interval '366 days'
      or (previous_end is not null and window_start<previous_end)
      then raise sqlstate 'PT400'; end if;
    previous_end:=window_end;
  end loop;
  next_version:=p_expected_version+1;
  insert into public.ech_staff_future_availability(staff_id,version,employment_type)
    values(p_staff,next_version,p_employment_type)
    on conflict(staff_id) do update set version=excluded.version,employment_type=excluded.employment_type;
  delete from public.ech_staff_future_availability_windows where staff_id=p_staff;
  insert into public.ech_staff_future_availability_windows(staff_id,starts_at,ends_at,kind)
    select p_staff,(value->>'start')::timestamptz,(value->>'end')::timestamptz,value->>'kind'
    from jsonb_array_elements(p_windows);
  if public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
  return jsonb_build_object('version',next_version,'status','saved');
end;
$$;
-- A new assignment/offer must respect staff-declared future unavailability.
-- Casual staff require an explicit covering available window. Editing windows
-- never updates or removes committed visits; manager reads expose conflicts.
create function public.ech_schedule_check_future_availability() returns trigger
language plpgsql volatile set search_path='' as $$
declare kind text;
begin
  if new.worker_id is null or new.status in ('Open','Cancelled','Completed') then return null; end if;
  -- A reoffer resolves its pending row before changing the visit revision.
  -- Check only an offer replaced in this transaction; an old replaced offer
  -- must not turn an unrelated historical edit into fresh dispatch.
  if tg_op='UPDATE' and new.worker_id is not distinct from old.worker_id
    and new.starts_at=old.starts_at and new.ends_at=old.ends_at
    and new.status=old.status
    and not (new.status='Assigned' and new.revision is distinct from old.revision
      and exists (select 1 from public.ech_schedule_visit_offers offer
        where offer.visit_id=new.id and offer.worker_id=new.worker_id
          and offer.status='replaced' and offer.resolved_at>=transaction_timestamp()))
    then return null; end if;
  select a.employment_type into kind from public.ech_schedule_workers w
    join public.ech_staff_future_availability a on a.staff_id=w.user_id
    where w.id=new.worker_id;
  if exists (select 1 from public.ech_schedule_workers worker
    join public.ech_staff_future_availability_windows win on win.staff_id=worker.user_id
    where worker.id=new.worker_id and win.kind='unavailable'
      and win.starts_at<new.ends_at and win.ends_at>new.starts_at) then
    raise sqlstate 'PT409' using message='Visit conflicts with future unavailability';
  end if;
  if kind='casual' and not exists (select 1 from public.ech_schedule_workers worker
    join public.ech_staff_future_availability_windows win on win.staff_id=worker.user_id
    where worker.id=new.worker_id and win.kind='available'
      and win.starts_at<=new.starts_at and win.ends_at>=new.ends_at) then
    raise sqlstate 'PT409' using message='Casual staff needs an available future window';
  end if;
  return null;
end;
$$;
create trigger ech_schedule_future_availability_visit
  after insert or update on public.ech_schedule_visits
  for each row execute function public.ech_schedule_check_future_availability();
revoke all on function public.ech_schedule_check_future_availability() from public,anon,authenticated,service_role;
revoke all on function public.ech_staff_future_availability_read(uuid),
  public.ech_staff_future_availability_save(uuid,bigint,text,jsonb) from public,anon,authenticated,service_role;
do $$
declare item record;
begin
  for item in
    select distinct p.oid::regprocedure as routine,r.rolname from pg_catalog.pg_proc p
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
    join pg_catalog.pg_roles r on r.oid=acl.grantee
    where p.oid in ('public.ech_schedule_check_future_availability()'::regprocedure,
      'public.ech_staff_future_availability_read(uuid)'::regprocedure,
      'public.ech_staff_future_availability_save(uuid,bigint,text,jsonb)'::regprocedure)
      and acl.grantee<>p.proowner
  loop execute format('revoke all on function %s from %I',item.routine,item.rolname); end loop;
  for item in
    select distinct c.oid::regclass as routine,r.rolname from pg_catalog.pg_class c
    cross join lateral pg_catalog.aclexplode(coalesce(c.relacl,pg_catalog.acldefault('r',c.relowner))) acl
    join pg_catalog.pg_roles r on r.oid=acl.grantee
    where c.oid in ('public.ech_staff_future_availability'::regclass,
      'public.ech_staff_future_availability_windows'::regclass) and acl.grantee<>c.relowner
  loop execute format('revoke all on table %s from %I',item.routine,item.rolname); end loop;
end;
$$;
grant execute on function public.ech_staff_future_availability_read(uuid),
  public.ech_staff_future_availability_save(uuid,bigint,text,jsonb) to authenticated;
do $$
declare role_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(role_name,'public.ech_schedule_check_future_availability()','EXECUTE')
      or has_table_privilege(role_name,'public.ech_staff_future_availability','SELECT,INSERT,UPDATE,DELETE')
      or has_table_privilege(role_name,'public.ech_staff_future_availability_windows','SELECT,INSERT,UPDATE,DELETE')
      or has_function_privilege(role_name,'public.ech_staff_future_availability_read(uuid)','EXECUTE')
        is distinct from (role_name='authenticated')
      or has_function_privilege(role_name,'public.ech_staff_future_availability_save(uuid,bigint,text,jsonb)','EXECUTE')
        is distinct from (role_name='authenticated') then raise exception 'Unexpected future availability ACL'; end if;
  end loop;
end;
$$;
commit;
