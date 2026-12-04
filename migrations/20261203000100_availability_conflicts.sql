-- Preserve committed visits when approved dispatch availability changes.
-- A private conflict view supports manager reconciliation; no app table grants.
begin;
create or replace function public.ech_schedule_check_availability_edit()
returns trigger language plpgsql volatile set search_path = '' as $$
begin
  if tg_op <> 'DELETE' and exists (
    select 1 from public.ech_schedule_worker_availability a
    join public.ech_schedule_worker_availability b on b.worker_id = a.worker_id
      and b.starts_at > a.starts_at and b.starts_at < a.ends_at
    where a.worker_id = new.worker_id
  ) then
    raise sqlstate 'PT409' using message = 'Worker availability windows overlap';
  end if;
  return null;
end;
$$;
create view public.ech_schedule_availability_conflicts as
 select v.id as visit_id, v.worker_id, v.starts_at, v.ends_at, v.status
 from public.ech_schedule_visits v
 where v.status in ('Assigned', 'Confirmed', 'In progress')
   and not exists (
     select 1 from public.ech_schedule_worker_availability a
     where a.worker_id = v.worker_id and a.starts_at <= v.starts_at and a.ends_at >= v.ends_at
   );
revoke all on public.ech_schedule_availability_conflicts from public,anon,authenticated,service_role;
do $$
declare item record;
begin
  for item in select distinct r.rolname from pg_catalog.pg_class c
    cross join lateral pg_catalog.aclexplode(coalesce(c.relacl,pg_catalog.acldefault('r',c.relowner))) a
    join pg_catalog.pg_roles r on r.oid=a.grantee
    where c.oid='public.ech_schedule_availability_conflicts'::regclass and a.grantee<>c.relowner
  loop execute format('revoke all on public.ech_schedule_availability_conflicts from %I',item.rolname); end loop;
  if has_table_privilege('authenticated','public.ech_schedule_availability_conflicts','SELECT')
    or has_table_privilege('anon','public.ech_schedule_availability_conflicts','SELECT') then
    raise exception 'Unexpected availability conflict visibility'; end if;
end;
$$;
commit;