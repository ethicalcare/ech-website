-- Forward-only: no profile is created for manager badge subjects.
begin;
alter table public.ech_badge_demo_tokens drop constraint ech_badge_demo_tokens_subject_id_fkey;
-- Preserve the entire preparation/receipt history and its issuance cap while
-- retiring all unresolved operations from the previously deployed algorithm.
alter table public.ech_badge_demo_preparations add column invalidated boolean not null default false;
update public.ech_badge_demo_preparations p set invalidated=true
 where not exists(select 1 from public.ech_badge_demo_receipts r where r.operation_id=p.operation_id);
create index ech_badge_demo_preparations_live_subject_idx on public.ech_badge_demo_preparations(subject_id) where not invalidated;
-- Removing the profile FK must not allow a deleted/recreated staff profile to
-- revive an old credential or an operation prepared before the deletion.
create function public.ech_badge_demo_profile_invalidate() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' or new.staff_id is distinct from old.staff_id then
  update public.ech_badge_demo_preparations set invalidated=true where subject_id=old.staff_id and not invalidated;
  update public.ech_badge_demo_tokens set active=false,version=version+1 where subject_id=old.staff_id;
  if not found and exists(select 1 from public.ech_badge_demo_preparations where subject_id=old.staff_id) then
   insert into public.ech_badge_demo_tokens(subject_id,token,active,version)
   values(old.staff_id,replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''),false,1)
   on conflict(subject_id) do update set active=false,version=public.ech_badge_demo_tokens.version+1;
  end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
revoke all on function public.ech_badge_demo_profile_invalidate() from public,anon,authenticated,service_role;
do $$ declare x record; begin
 for x in select distinct r.rolname from pg_catalog.pg_proc p
 cross join lateral pg_catalog.aclexplode(p.proacl) a join pg_catalog.pg_roles r on r.oid=a.grantee
 where p.oid='public.ech_badge_demo_profile_invalidate()'::regprocedure and a.grantee<>p.proowner
 loop execute format('revoke all on function public.ech_badge_demo_profile_invalidate() from %I',x.rolname); end loop;
 if has_function_privilege('anon','public.ech_badge_demo_profile_invalidate()','EXECUTE') or
    has_function_privilege('authenticated','public.ech_badge_demo_profile_invalidate()','EXECUTE') or
    has_function_privilege('service_role','public.ech_badge_demo_profile_invalidate()','EXECUTE') then
  raise exception 'Unexpected badge trigger privilege';
 end if;
end $$;
create trigger ech_badge_demo_profile_delete before delete or update of staff_id on public.ech_staff_profiles for each row execute function public.ech_badge_demo_profile_invalidate();
create or replace function public.ech_badge_demo_membership_invalidate() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then
   update public.ech_badge_demo_preparations set invalidated=true where subject_id=old.user_id and not invalidated;
   update public.ech_badge_demo_tokens set active=false,version=version+1 where subject_id=old.user_id;
   if not found and exists(select 1 from public.ech_badge_demo_preparations where subject_id=old.user_id) then
   insert into public.ech_badge_demo_tokens(subject_id,token,active,version)
   values(old.user_id,replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''),false,1)
   on conflict(subject_id) do update set active=false,version=public.ech_badge_demo_tokens.version+1;
  end if;
   return old;
 end if;
 -- Any membership eligibility or authority change invalidates prior artifacts,
 -- even if the new membership is also eligible, and even when fields are NULL.
 if new.user_id is distinct from old.user_id or new.active is distinct from old.active
    or new.operational_role is distinct from old.operational_role
    or new.application_admin is distinct from old.application_admin
    or new.technical_admin is distinct from old.technical_admin
    or new.delegated_user_admin is distinct from old.delegated_user_admin then
   update public.ech_badge_demo_preparations set invalidated=true where subject_id=old.user_id and not invalidated;
   update public.ech_badge_demo_tokens set active=false,version=version+1 where subject_id=old.user_id;
   if not found and exists(select 1 from public.ech_badge_demo_preparations where subject_id=old.user_id) then
   insert into public.ech_badge_demo_tokens(subject_id,token,active,version)
   values(old.user_id,replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''),false,1)
   on conflict(subject_id) do update set active=false,version=public.ech_badge_demo_tokens.version+1;
  end if;
 end if;
 return new;
end $$;
create or replace function public.ech_badge_demo_write(p_subject uuid,p_action text,p_version bigint,p_operation uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare new_token text; new_operation uuid; actor public.ech_memberships; target public.ech_memberships; v bigint; receipt public.ech_badge_demo_receipts; preparation public.ech_badge_demo_preparations; badge public.ech_badge_demo_tokens;
begin
  perform pg_catalog.set_config('response.headers','[{"Cache-Control":"no-store"},{"Referrer-Policy":"no-referrer"},{"X-Robots-Tag":"noindex"}]',true);
  -- Lock the switch so a disable operation cannot race a write.
  perform 1 from public.ech_badge_demo_config where singleton and enabled for share;
  if not found or public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
  select m.* into actor from public.ech_memberships m where m.user_id=auth.uid() and m.active for share;
  if not found then raise sqlstate 'PT403'; end if;
  select m.* into target from public.ech_memberships m where m.user_id=p_subject and m.active and m.operational_role in ('staff','manager') and not m.application_admin and not m.technical_admin for share;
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
  -- Serialize badge writes independently of staff profile existence.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_subject::text,728401923));
  if target.operational_role='staff' then
    perform 1 from public.ech_staff_profiles where staff_id=p_subject for update;
    if not found then raise sqlstate 'PT404'; end if;
  end if;
  select * into badge from public.ech_badge_demo_tokens where subject_id=p_subject;
  v:=coalesce(badge.version,0);
  if p_action='read' then return jsonb_build_object('version',v,'active',coalesce(badge.active,false)); end if;
  if p_action in ('prepare-issue','prepare-revoke') then
    -- A reservation is bound to the serialized current version, never a future one.
    if p_version<>v then raise sqlstate 'PT409'; end if;
    -- The issuance-only capacity check above never applies to revocation.
    new_operation:=gen_random_uuid();
    insert into public.ech_badge_demo_preparations(operation_id,actor_id,subject_id,action,expected_version) values(new_operation,auth.uid(),p_subject,substring(p_action from 9),p_version);
    return jsonb_build_object('operationId',new_operation);
  end if;
  -- Serialize equal operation IDs even across different subjects.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_operation::text,0));
  select * into preparation from public.ech_badge_demo_preparations where operation_id=p_operation;
  if not found or preparation.actor_id is distinct from auth.uid() or preparation.subject_id is distinct from p_subject or preparation.action is distinct from p_action or preparation.expected_version is distinct from p_version then raise sqlstate 'PT409'; end if;
  if preparation.invalidated then return jsonb_build_object('outcome','superseded','version',v); end if;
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
create or replace function public.ech_badge_demo_status(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
begin
  -- PostgREST also exposes this RPC directly; prohibit caches there too.
  perform pg_catalog.set_config('response.headers','[{"Cache-Control":"no-store"},{"Referrer-Policy":"no-referrer"},{"X-Robots-Tag":"noindex"}]',true);
  return jsonb_build_object('status',case when exists (
    select 1 from public.ech_badge_demo_config c join public.ech_badge_demo_tokens b on true
    join public.ech_memberships m on m.user_id=b.subject_id and m.active and m.operational_role in ('staff','manager') and not m.application_admin and not m.technical_admin
    where (m.operational_role='manager' or exists (select 1 from public.ech_staff_profiles p where p.staff_id=b.subject_id))
      and c.singleton and c.enabled and b.active and p_token ~ '^[0-9a-f]{64}$' and b.token=p_token
  ) then 'active' else 'invalid' end);
end;
$$;
commit;