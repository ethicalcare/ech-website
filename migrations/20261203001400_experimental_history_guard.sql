-- Experimental local-only cutover guard. Install before enabling the v2 writer.
-- Not approved for production. Removing this guard permits legacy saves to erase history.
begin;
select pg_advisory_xact_lock(617243902117::bigint);
-- Disable the legacy writer even when there is no historical row to trigger the
-- deletion guard. CREATE OR REPLACE also preserves its existing privileges.
create or replace function public.ech_staff_future_availability_save(
  p_staff uuid,p_expected_version bigint,p_employment_type text,p_windows jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(617243902117::bigint);
  raise sqlstate 'PT409' using message='Availability changed. Refresh the application before saving.';
end;
$$;
create function public.ech_guard_retained_availability_history() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.starts_at < clock_timestamp() then
    raise sqlstate 'PT409' using message='Availability changed. Refresh the application before saving.';
  end if;
  return old;
end;
$$;
revoke all on function public.ech_guard_retained_availability_history() from public,anon,authenticated,service_role;
create trigger ech_guard_retained_availability_history
before delete on public.ech_staff_future_availability_windows
for each row execute function public.ech_guard_retained_availability_history();
commit;
