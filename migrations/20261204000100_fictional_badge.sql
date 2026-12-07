-- Default off; subjects are existing staff profiles. Enable only when authorized.
begin;
create table public.ech_badge_demo_config (singleton boolean primary key default true check (singleton), enabled boolean not null default false);
insert into public.ech_badge_demo_config(singleton) values (true);
create table public.ech_badge_demo_tokens (
  subject_id uuid primary key references public.ech_staff_profiles(staff_id),
  token text not null unique check (token ~ '^[0-9a-f]{64}$'),
  active boolean not null default true,
  version bigint not null default 1
);
create table public.ech_badge_demo_receipts (operation_id uuid primary key, actor_id uuid not null, subject_id uuid not null, action text not null, expected_version bigint not null, result_version bigint not null);
-- The database, not the caller, allocates actor-bound operation IDs.
create table public.ech_badge_demo_preparations (operation_id uuid primary key, actor_id uuid not null, subject_id uuid not null, action text not null, expected_version bigint not null);
-- Keep the issuance count independent of the potentially unbounded revoke history.
create index ech_badge_demo_issue_preparations_idx on public.ech_badge_demo_preparations (operation_id) where action='issue';
alter table public.ech_badge_demo_preparations enable row level security;
revoke all on public.ech_badge_demo_preparations from public,anon,authenticated,service_role;
alter table public.ech_badge_demo_config enable row level security;

alter table public.ech_badge_demo_tokens enable row level security;
revoke all on public.ech_badge_demo_config,public.ech_badge_demo_tokens from public,anon,authenticated,service_role;
alter table public.ech_badge_demo_receipts enable row level security;
revoke all on public.ech_badge_demo_receipts from public,anon,authenticated,service_role;

-- Losing eligibility permanently invalidates the existing token, including after reactivation.
create function public.ech_badge_demo_membership_invalidate() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then
   update public.ech_badge_demo_tokens set active=false,version=version+1 where subject_id=old.user_id;
   return old;
 end if;
 if old.active and old.operational_role='staff' and not old.application_admin and not old.technical_admin and not old.delegated_user_admin
    and (new.user_id is distinct from old.user_id or (new.active and new.operational_role='staff' and not new.application_admin and not new.technical_admin and not new.delegated_user_admin) is not true) then
   update public.ech_badge_demo_tokens set active=false,version=version+1 where subject_id=old.user_id;
 end if;
 return new;
end $$;
revoke all on function public.ech_badge_demo_membership_invalidate() from public,anon,authenticated,service_role;
create trigger ech_badge_demo_membership_invalidate after update on public.ech_memberships for each row execute function public.ech_badge_demo_membership_invalidate();
create trigger ech_badge_demo_membership_delete before delete on public.ech_memberships for each row execute function public.ech_badge_demo_membership_invalidate();

create function public.ech_badge_demo_write(p_subject uuid,p_action text,p_version bigint,p_operation uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare new_token text; new_operation uuid; actor public.ech_memberships; target public.ech_memberships; v bigint; receipt public.ech_badge_demo_receipts; preparation public.ech_badge_demo_preparations; badge public.ech_badge_demo_tokens;
begin
  perform pg_catalog.set_config('response.headers','[{"Cache-Control":"no-store"},{"Referrer-Policy":"no-referrer"},{"X-Robots-Tag":"noindex"}]',true);
  -- Lock the switch so a disable operation cannot race a write.
  perform 1 from public.ech_badge_demo_config where singleton and enabled for share;
  if not found or public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
  select m.* into actor from public.ech_memberships m where m.user_id=auth.uid() and m.active for share;
  if not found then raise sqlstate 'PT403'; end if;
  select m.* into target from public.ech_memberships m where m.user_id=p_subject and m.active and m.operational_role='staff' and not m.application_admin and not m.technical_admin and not m.delegated_user_admin for share;
  if not found then raise sqlstate 'PT403'; end if;
  if (actor.application_admin or (actor.delegated_user_admin and actor.operational_role='manager' and not actor.technical_admin and public.ech_managed_account(target))) is not true then raise sqlstate 'PT403'; end if;
  if p_action is null or p_action not in ('read','prepare-issue','prepare-revoke','issue','revoke') or (p_action<>'read' and (p_version is null or p_version<0)) or (p_action in ('issue','revoke') and p_operation is null) or (p_action in ('prepare-issue','prepare-revoke') and p_operation is not null) then raise sqlstate 'PT400'; end if;
  -- Reject snapshot isolation: a stale snapshot could defeat the serialized count.
  -- Acquire this issuance-only lock before the profile lock so an issuance queued
  -- at capacity cannot hold that profile while a revocation waits for it.
  if p_action='prepare-issue' then
    if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then raise sqlstate 'PT503'; end if;
    perform pg_catalog.pg_advisory_xact_lock(728401923, 1);
    if (select count(*) from public.ech_badge_demo_preparations where action='issue') >= 10000 then
      raise sqlstate 'PT503';
    end if;
  end if;
  perform 1 from public.ech_staff_profiles where staff_id=p_subject for update;
  if not found then raise sqlstate 'PT404'; end if;
  select * into badge from public.ech_badge_demo_tokens where subject_id=p_subject;
  v:=coalesce(badge.version,0);
  if p_action='read' then return jsonb_build_object('version',v,'active',coalesce(badge.active,false)); end if;
  if p_action in ('prepare-issue','prepare-revoke') then
    -- The issuance-only capacity check above never applies to revocation.
    new_operation:=gen_random_uuid();
    insert into public.ech_badge_demo_preparations values(new_operation,auth.uid(),p_subject,substring(p_action from 9),p_version);
    return jsonb_build_object('operationId',new_operation);
  end if;
  -- Serialize equal operation IDs even across different subjects.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_operation::text,0));
  select * into preparation from public.ech_badge_demo_preparations where operation_id=p_operation;
  if not found or preparation.actor_id is distinct from auth.uid() or preparation.subject_id is distinct from p_subject or preparation.action is distinct from p_action or preparation.expected_version is distinct from p_version then raise sqlstate 'PT409'; end if;
  select * into receipt from public.ech_badge_demo_receipts where operation_id=p_operation;
  if found then
    if receipt.actor_id<>auth.uid() or receipt.subject_id<>p_subject or receipt.action<>p_action or receipt.expected_version<>p_version then raise sqlstate 'PT409'; end if;
    if receipt.result_version<>v then return jsonb_build_object('outcome','superseded','version',v); end if;
    if p_action='issue' and badge.active then return jsonb_build_object('outcome','applied','version',v,'token',badge.token); end if;
    return jsonb_build_object('outcome','applied','version',v);
  end if;
  if p_version<>v then return jsonb_build_object('outcome','conflict','version',v); end if;
  if p_action='issue' then
    new_token:=replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
    insert into public.ech_badge_demo_tokens(subject_id,token,active,version) values(p_subject,new_token,true,v+1)
    on conflict(subject_id) do update set token=excluded.token,active=true,version=excluded.version;
  else
    -- Keep a version even when revoking a subject with no prior badge.
    insert into public.ech_badge_demo_tokens(subject_id,token,active,version) values(p_subject,replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''),false,v+1)
    on conflict(subject_id) do update set active=false,version=excluded.version;
  end if;
  insert into public.ech_badge_demo_receipts values(p_operation,auth.uid(),p_subject,p_action,p_version,v+1);
  if p_action='issue' then return jsonb_build_object('outcome','applied','version',v+1,'token',new_token); end if;
  return jsonb_build_object('outcome','applied','version',v+1);
end;
$$;
create function public.ech_badge_demo_status(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
begin
  -- PostgREST also exposes this RPC directly; prohibit caches there too.
  perform pg_catalog.set_config('response.headers','[{"Cache-Control":"no-store"},{"Referrer-Policy":"no-referrer"},{"X-Robots-Tag":"noindex"}]',true);
  return jsonb_build_object('status',case when exists (
    select 1 from public.ech_badge_demo_config c join public.ech_badge_demo_tokens b on true
    join public.ech_staff_profiles p on p.staff_id=b.subject_id
    join public.ech_memberships m on m.user_id=p.staff_id and m.active and m.operational_role='staff' and not m.application_admin and not m.technical_admin and not m.delegated_user_admin
    where c.singleton and c.enabled and b.active and p_token ~ '^[0-9a-f]{64}$' and b.token=p_token
  ) then 'active' else 'invalid' end);
end;
$$;
revoke all on function public.ech_badge_demo_write(uuid,text,bigint,uuid),public.ech_badge_demo_status(text) from public,anon,authenticated,service_role;
-- Remove every non-owner table and column grant, including hosted default ACLs.
-- Revoking named API roles alone does not remove grants to their parent roles.
do $$ declare x record; begin
 for x in
  select distinct c.oid::regclass relation, a.grantee, r.rolname
  from pg_catalog.pg_class c
  cross join lateral pg_catalog.aclexplode(c.relacl) a
  left join pg_catalog.pg_roles r on r.oid=a.grantee
  where c.oid in ('public.ech_badge_demo_config'::regclass,'public.ech_badge_demo_tokens'::regclass,'public.ech_badge_demo_receipts'::regclass,'public.ech_badge_demo_preparations'::regclass)
    and a.grantee<>c.relowner
 loop
  execute format('revoke all privileges on table %s from %s',x.relation,case when x.grantee=0 then 'PUBLIC' else format('%I',x.rolname) end);
 end loop;
 for x in
  select distinct c.oid::regclass relation, col.attname, a.grantee, r.rolname
  from pg_catalog.pg_class c join pg_catalog.pg_attribute col on col.attrelid=c.oid and col.attnum>0 and not col.attisdropped
  cross join lateral pg_catalog.aclexplode(col.attacl) a
  left join pg_catalog.pg_roles r on r.oid=a.grantee
  where c.oid in ('public.ech_badge_demo_config'::regclass,'public.ech_badge_demo_tokens'::regclass,'public.ech_badge_demo_receipts'::regclass,'public.ech_badge_demo_preparations'::regclass)
    and a.grantee<>c.relowner
 loop
  execute format('revoke all privileges (%I) on table %s from %s',x.attname,x.relation,case when x.grantee=0 then 'PUBLIC' else format('%I',x.rolname) end);
 end loop;
end $$;
-- Remove hosted function default grants as well; abort if inherited privileges differ.
do $$ declare x record; begin
 for x in select distinct p.oid::regprocedure routine,r.rolname from pg_catalog.pg_proc p
 cross join lateral pg_catalog.aclexplode(p.proacl) a join pg_catalog.pg_roles r on r.oid=a.grantee
 where p.oid in ('public.ech_badge_demo_write(uuid,text,bigint,uuid)'::regprocedure,'public.ech_badge_demo_status(text)'::regprocedure,'public.ech_badge_demo_membership_invalidate()'::regprocedure) and a.grantee<>p.proowner
 loop execute format('revoke all on function %s from %I',x.routine,x.rolname); end loop;
end $$;
grant execute on function public.ech_badge_demo_write(uuid,text,bigint,uuid) to authenticated;
grant execute on function public.ech_badge_demo_status(text) to anon,authenticated;
do $$ declare r text; t text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
  foreach t in array array['public.ech_badge_demo_config','public.ech_badge_demo_tokens','public.ech_badge_demo_receipts','public.ech_badge_demo_preparations'] loop
   if has_table_privilege(r,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege(r,t,'SELECT,INSERT,UPDATE,REFERENCES') then
    raise exception 'Unexpected badge table or column privilege for % on %',r,t;
   end if;
  end loop;
  if has_function_privilege(r,'public.ech_badge_demo_write(uuid,text,bigint,uuid)','EXECUTE') is distinct from (r='authenticated')
   or has_function_privilege(r,'public.ech_badge_demo_status(text)','EXECUTE') is distinct from (r in ('anon','authenticated'))
   or has_function_privilege(r,'public.ech_badge_demo_membership_invalidate()','EXECUTE')
  then raise exception 'Unexpected badge function privilege'; end if;
 end loop;
end $$;
commit;
