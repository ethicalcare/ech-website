-- Connect approved profile vacation dates to the existing dispatch boundary.
-- Free-text availability is not a reviewed scheduling window; the existing
-- worker availability table and its committed-visit denial remain unchanged.
begin;

-- Both profile updates and visit writes serialize on the dispatch writer lock.
-- Dates are local calendar days; a visit ending at the first day's midnight or
-- starting at the day after the last day does not overlap the vacation.
create function public.ech_schedule_profile_vacation_overlaps(
  p_fields jsonb, p_starts timestamptz, p_ends timestamptz
) returns boolean language sql stable set search_path = '' as $$
  select coalesce(
    (p_starts at time zone 'America/Vancouver') < ((nullif(p_fields->>'vacationEnd','')::date + 1)::timestamp)
    and (p_ends at time zone 'America/Vancouver') > nullif(p_fields->>'vacationStart','')::date::timestamp,
    false
  )
$$;

-- Run after the existing dispatch validator, so every assignment/confirmation
-- still has to satisfy its existing role, qualification and availability checks.
create function public.ech_schedule_check_profile_vacation_visit() returns trigger
language plpgsql volatile set search_path = '' as $$
begin
  -- Revising a completed historical record is not a new assignment. A change
  -- to its worker, interval, status or client still takes the normal check.
  if tg_op = 'UPDATE' and old.status = 'Completed' and new.status = 'Completed'
    and new.worker_id is not distinct from old.worker_id
    and new.starts_at = old.starts_at and new.ends_at = old.ends_at
    and new.client_id = old.client_id and new.service = old.service then
    return null;
  end if;
  if new.worker_id is not null and new.status <> 'Cancelled' and exists (
    select 1 from public.ech_schedule_workers w
    join public.ech_staff_profiles p on p.staff_id = w.user_id
    where w.id = new.worker_id and public.ech_schedule_profile_vacation_overlaps(
      p.public_fields, new.starts_at, new.ends_at)
  ) then
    raise sqlstate 'PT409' using message = 'Visit overlaps approved staff vacation';
  end if;
  return null;
end;
$$;
create trigger ech_schedule_visit_profile_vacation
  after insert or update on public.ech_schedule_visits
  for each row execute function public.ech_schedule_check_profile_vacation_visit();

-- A management save or approval is atomic with the conflict check. A pending
-- submission itself does not change the canonical profile. Never reassign,
-- cancel, or mutate an already committed visit on a conflicting request.
create function public.ech_schedule_check_profile_vacation_edit() returns trigger
language plpgsql volatile set search_path = '' as $$
declare conflict_visit uuid;
begin
  if new.public_fields->>'vacationStart' is distinct from old.public_fields->>'vacationStart'
    or new.public_fields->>'vacationEnd' is distinct from old.public_fields->>'vacationEnd' then
    if current_setting('transaction_isolation') <> 'read committed' then
      raise sqlstate 'PT409' using message = 'Schedule changes require read committed isolation';
    end if;
    perform pg_advisory_xact_lock(617243902117::bigint);
    select v.id into conflict_visit
      from public.ech_schedule_workers w
      join public.ech_schedule_visits v on v.worker_id = w.id
      where w.user_id = new.staff_id and v.status in ('Assigned', 'Confirmed', 'In progress')
        and public.ech_schedule_profile_vacation_overlaps(new.public_fields, v.starts_at, v.ends_at)
      order by v.starts_at,v.id limit 1;
    if conflict_visit is not null then
      raise sqlstate 'PT409' using message = 'Vacation conflicts with committed visit ' || conflict_visit || '; arrange coverage before approving';
    end if;
  end if;
  return new;
end;
$$;
create trigger ech_staff_profile_schedule_vacation
  before update of public_fields on public.ech_staff_profiles
  for each row execute function public.ech_schedule_check_profile_vacation_edit();

-- Existing scoped profile read is the manager's review surface. Only its
-- management branch exposes pending changes, so attach visit IDs there.
create or replace function public.ech_staff_profile_store_read(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  snapshot jsonb;
  details jsonb;
  pending jsonb;
  exposed_pending jsonb;
  profile_fields text[]:=array['workerType','availability','vacationStart','vacationEnd','credentials'];
begin
  snapshot:=public.ech_staff_profile_store_read_private(p_staff);
  if snapshot is null then return null; end if;
  details:=snapshot->'profile';
  pending:=snapshot->'pending';
  if jsonb_typeof(pending)='object' then
    exposed_pending:=jsonb_build_object('id',pending->'id','submittedAt',pending->'submittedAt',
      'status','pending_review','stale',pending->'stale');
    if pending ? 'changes' then
      exposed_pending:=exposed_pending || jsonb_build_object(
        'changes',public.ech_staff_profile_project_fields(pending->'changes',profile_fields),
        'conflicts',coalesce((select jsonb_agg(jsonb_build_object('visitId',v.id,'status',v.status,
          'start',to_char(v.starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) order by v.starts_at,v.id)
          from public.ech_schedule_workers w join public.ech_schedule_visits v on v.worker_id=w.id
          where w.user_id=p_staff and v.status in ('Assigned','Confirmed','In progress')
            and public.ech_schedule_profile_vacation_overlaps(
              (details - array['id','name','revision']) || pending->'changes',v.starts_at,v.ends_at)),
          '[]'::jsonb));
    end if;
  end if;
  return jsonb_build_object('storageVersion',snapshot->'storageVersion',
    'profile',jsonb_build_object('id',details->'id','name',details->'name','revision',details->'revision')
      || public.ech_staff_profile_project_fields(details,profile_fields || array['payGrade','hourlyRate','performance']),
    'pending',exposed_pending);
end;
$$;

-- A manager can decline the exact pending submission without changing the
-- canonical profile or any visits. The same scoped membership/session checks
-- as the existing profile writer apply before the version and pending locks.
alter table public.ech_staff_profile_events drop constraint ech_staff_profile_events_action_check;
alter table public.ech_staff_profile_events add constraint ech_staff_profile_events_action_check
  check (action in ('initialized','submitted','approved','admin_saved','credential_verified','declined'));
alter table public.ech_staff_profile_events drop constraint ech_staff_profile_events_check;
alter table public.ech_staff_profile_events add constraint ech_staff_profile_events_check
  check ((action in ('submitted','approved','declined'))=(submission_id is not null));

create function public.ech_staff_profile_decline(p_staff uuid,p_expected_version bigint,p_submission uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor public.ech_memberships;
  target public.ech_memberships;
  saved public.ech_staff_profiles;
  pending public.ech_staff_profile_pending;
  next_version bigint;
begin
  if p_staff is null or p_submission is null or p_expected_version is null
    or p_expected_version < 1 or p_expected_version >= 9007199254740991
    or public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
  select m.* into actor from public.ech_memberships m where m.user_id=auth.uid() and m.active for share;
  if not found then raise sqlstate 'PT403'; end if;
  select m.* into target from public.ech_memberships m where m.user_id=p_staff and m.active
    and m.operational_role='staff' and not m.application_admin and not m.technical_admin
    and not m.delegated_user_admin for share;
  if not found or not (actor.application_admin or
    (actor.delegated_user_admin and actor.operational_role='manager' and not actor.technical_admin
      and public.ech_managed_account(target))) then raise sqlstate 'PT403'; end if;
  select p.* into saved from public.ech_staff_profiles p where p.staff_id=p_staff for update;
  if not found or saved.storage_version<>p_expected_version then raise sqlstate 'PT409'; end if;
  select q.* into pending from public.ech_staff_profile_pending q where q.staff_id=p_staff for update;
  if not found or pending.submission_id<>p_submission or pending.expected_revision<>saved.revision
    then raise sqlstate 'PT409'; end if;
  next_version:=saved.storage_version+1;
  delete from public.ech_staff_profile_pending where staff_id=p_staff and submission_id=p_submission;
  update public.ech_staff_profiles set storage_version=next_version where staff_id=p_staff;
  if public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
  insert into public.ech_staff_profile_events(staff_id,storage_version,action,actor_id,recorded_at,submission_id)
    values(p_staff,next_version,'declined',actor.user_id,clock_timestamp(),p_submission);
  return jsonb_build_object('status','declined','storageVersion',next_version,'submissionId',p_submission);
end;
$$;

revoke all on function public.ech_schedule_profile_vacation_overlaps(jsonb,timestamptz,timestamptz),
  public.ech_schedule_check_profile_vacation_visit(),
  public.ech_schedule_check_profile_vacation_edit(),
  public.ech_staff_profile_decline(uuid,bigint,uuid) from public,anon,authenticated,service_role;
-- Hosted default ACLs can grant to other roles. Remove every non-owner
-- explicit grant before adding the single authenticated callable boundary.
do $$
declare item record;
begin
  for item in
    select distinct p.oid::regprocedure as routine,r.rolname
    from pg_catalog.pg_proc p cross join lateral pg_catalog.aclexplode(p.proacl) a
    join pg_catalog.pg_roles r on r.oid=a.grantee
    where p.oid in (
      'public.ech_schedule_profile_vacation_overlaps(jsonb,timestamptz,timestamptz)'::regprocedure,
      'public.ech_schedule_check_profile_vacation_visit()'::regprocedure,
      'public.ech_schedule_check_profile_vacation_edit()'::regprocedure,
      'public.ech_staff_profile_decline(uuid,bigint,uuid)'::regprocedure)
      and a.grantee<>p.proowner
  loop execute format('revoke all on function %s from %I',item.routine,item.rolname); end loop;
end;
$$;
grant execute on function public.ech_staff_profile_decline(uuid,bigint,uuid) to authenticated;
do $$
declare role_name text; routine_name text;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    foreach routine_name in array array[
      'public.ech_schedule_profile_vacation_overlaps(jsonb,timestamptz,timestamptz)',
      'public.ech_schedule_check_profile_vacation_visit()',
      'public.ech_schedule_check_profile_vacation_edit()'] loop
      if has_function_privilege(role_name,routine_name,'EXECUTE') then
        raise exception 'Unexpected private schedule vacation execute'; end if;
    end loop;
    if has_function_privilege(role_name,'public.ech_staff_profile_decline(uuid,bigint,uuid)','EXECUTE')
      is distinct from (role_name='authenticated') then
      raise exception 'Unexpected callable profile decline boundary'; end if;
  end loop;
end;
$$;
commit;
