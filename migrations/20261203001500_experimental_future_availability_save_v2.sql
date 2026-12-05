-- Experimental, local-only additive contract. NOT approved for deployment:
-- the legacy writer can still erase retained history until a safe cutover.
begin;
create function public.ech_staff_future_availability_save_v2(
  p_staff uuid,p_expected_version bigint,p_employment_type text,p_windows jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare actor public.ech_memberships; target public.ech_memberships;
  current_version bigint; current_type text; manager boolean; item jsonb; start_text text; end_text text;
  window_start timestamptz; window_end timestamptz; previous_end timestamptz;
  next_version bigint; cutoff timestamptz;
begin
  if p_staff is null or p_expected_version is null or p_expected_version < 0
    or p_expected_version >= 9007199254740991
    or p_employment_type is null or p_employment_type not in ('unclassified','full_time','part_time','casual')
    or jsonb_typeof(p_windows) is distinct from 'array' or jsonb_array_length(p_windows)>100
    or public.ech_session_active() is not true then raise sqlstate 'PT400'; end if;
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
  if manager is not true and p_employment_type is distinct from coalesce(current_type,'unclassified')
    then raise sqlstate 'PT403'; end if;
  cutoff:=clock_timestamp();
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
      or window_start<cutoff or window_end<=window_start
      or window_end>window_start+interval '366 days'
      or (previous_end is not null and window_start<previous_end)
      then raise sqlstate 'PT400'; end if;
    if exists (select 1 from public.ech_staff_future_availability_windows w
      where w.staff_id=p_staff and w.starts_at<cutoff
        and w.starts_at<window_end and w.ends_at>window_start) then
      raise sqlstate 'PT409' using message='Availability overlaps retained history';
    end if;
    previous_end:=window_end;
  end loop;
  next_version:=p_expected_version+1;
  insert into public.ech_staff_future_availability(staff_id,version,employment_type)
    values(p_staff,next_version,p_employment_type)
    on conflict(staff_id) do update set version=excluded.version,employment_type=excluded.employment_type;
  delete from public.ech_staff_future_availability_windows where staff_id=p_staff and starts_at>=cutoff;
  insert into public.ech_staff_future_availability_windows(staff_id,starts_at,ends_at,kind)
    select p_staff,(value->>'start')::timestamptz,(value->>'end')::timestamptz,value->>'kind'
    from jsonb_array_elements(p_windows);
  if public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
  return jsonb_build_object('version',next_version,'status','saved','employmentType',p_employment_type,'windows',p_windows);
end;
$$;
revoke all on function public.ech_staff_future_availability_save_v2(uuid,bigint,text,jsonb) from public,anon,authenticated,service_role;
do $$ declare item record; begin
  for item in select distinct r.rolname from pg_catalog.pg_proc p
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
    join pg_catalog.pg_roles r on r.oid=acl.grantee
    where p.oid='public.ech_staff_future_availability_save_v2(uuid,bigint,text,jsonb)'::regprocedure and acl.grantee<>p.proowner
  loop execute format('revoke all on function public.ech_staff_future_availability_save_v2(uuid,bigint,text,jsonb) from %I',item.rolname); end loop;
end; $$;
grant execute on function public.ech_staff_future_availability_save_v2(uuid,bigint,text,jsonb) to authenticated;
commit;
