-- Opt-in offer commands. Existing committed assignments remain untouched.
begin;
create table public.ech_schedule_visit_offers (
  id uuid primary key,
  visit_id uuid not null references public.ech_schedule_visits(id),
  worker_id uuid not null references public.ech_schedule_workers(id),
  offered_by uuid not null references public.ech_memberships(user_id),
  deadline timestamptz not null check (isfinite(deadline)),
  status text not null check (status in ('pending','accepted','declined','expired','replaced','withdrawn','cancelled')),
  created_at timestamptz not null default clock_timestamp(),
  resolved_at timestamptz,
  check ((status='pending')=(resolved_at is null))
);
create unique index ech_visit_offers_one_pending on public.ech_schedule_visit_offers(visit_id) where status='pending';
create index ech_visit_offers_worker on public.ech_schedule_visit_offers(worker_id,deadline) where status='pending';
alter table public.ech_schedule_visit_offers enable row level security;
revoke all on public.ech_schedule_visit_offers from public,anon,authenticated,service_role;
create trigger ech_visit_offers_serialize before insert or update or delete or truncate on public.ech_schedule_visit_offers
 for each statement execute function public.ech_schedule_serialize_dispatch();
create trigger ech_visit_offers_no_delete before delete or truncate on public.ech_schedule_visit_offers
 for each statement execute function public.ech_schedule_keep_history();
-- A transaction-bound, single-use permit is written only by the offer RPC.
-- A client-set GUC is not a trusted marker: authenticated callers can set GUCs.
create table public.ech_schedule_offer_permits (
  transaction_id bigint not null,
  visit_id uuid not null,
  worker_id uuid not null,
  revision bigint not null,
  primary key (transaction_id,visit_id)
);
revoke all on public.ech_schedule_offer_permits from public,anon,authenticated,service_role;
alter table public.ech_schedule_offer_permits enable row level security;
create function public.ech_schedule_offer_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
 if tg_op='INSERT' then
   if new.worker_id is not null or new.status<>'Open' then
     raise sqlstate 'PT409' using message='New staffing requires an offer';
   end if;
   return new;
 end if;
 if exists(select 1 from public.ech_schedule_visit_offers o where o.visit_id=old.id and o.status='pending') then
   raise sqlstate 'PT409' using message='Pending offer requires offer resolution';
 end if;
 if tg_op='DELETE' then return old; end if;
 -- Grandfather existing assignments: Assigned -> Confirmed remains a legacy
 -- worker action, but no legacy create, assignment, or reassignment is allowed.
 if (new.worker_id is distinct from old.worker_id and new.worker_id is not null)
    or (old.status='Open' and new.status<>'Open' and new.worker_id is not null) then
   delete from public.ech_schedule_offer_permits p
     where p.transaction_id=txid_current() and p.visit_id=old.id
       and p.worker_id=new.worker_id and p.revision=new.revision
       and new.status='Assigned';
   if not found then raise sqlstate 'PT409' using message='New staffing requires an offer'; end if;
 end if;
 return new;
end $$;
create trigger ech_schedule_offer_guard before insert or update or delete on public.ech_schedule_visits
 for each row execute function public.ech_schedule_offer_guard();
alter table public.ech_schedule_events drop constraint ech_schedule_events_action_check;
alter table public.ech_schedule_events add constraint ech_schedule_events_action_check
 check (action in ('create','assign','unassign','reschedule','cancel','confirm','start','complete','offer','accept_offer','decline_offer','expire_offer','withdraw_offer','cancel_offer'));

create function public.ech_operations_visit_offer(p_envelope jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
 actor uuid:=auth.uid(); sid text:=auth.jwt()->>'session_id'; access text;
 op uuid; vid uuid; wid uuid; oid uuid; expected bigint; role_pin text; revision_pin bigint;
 cmd jsonb; action text; target public.ech_schedule_visits; current_offer public.ech_schedule_visit_offers;
 saved public.ech_schedule_operation_receipts; before_visit jsonb; after_visit jsonb; result jsonb;
 deadline_at timestamptz; actor_worker uuid; session public.ech_sessions;
 uuid_pattern constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
 if jsonb_typeof(p_envelope) is distinct from 'object' or p_envelope->'schema' is distinct from '2'::jsonb
   or not (p_envelope ?& array['schema','operationId','expectedRevision','expectedRole','membershipRevision','command'])
   or p_envelope-array['schema','operationId','expectedRevision','expectedRole','membershipRevision','command'] <> '{}'::jsonb
   or jsonb_typeof(p_envelope->'operationId') is distinct from 'string' or p_envelope->>'operationId' !~ uuid_pattern
   or jsonb_typeof(p_envelope->'expectedRevision') is distinct from 'number'
   or p_envelope->>'expectedRevision' !~ '^[1-9][0-9]{0,15}$'
   or jsonb_typeof(p_envelope->'membershipRevision') is distinct from 'number'
   or p_envelope->>'membershipRevision' !~ '^[1-9][0-9]{0,15}$'
   or p_envelope->>'expectedRole' not in ('owner','manager','staff')
   or jsonb_typeof(p_envelope->'command') is distinct from 'object' then
   raise sqlstate 'PT400' using message='Invalid offer command envelope';
 end if;
 op:=(p_envelope->>'operationId')::uuid; expected:=(p_envelope->>'expectedRevision')::bigint;
 revision_pin:=(p_envelope->>'membershipRevision')::bigint; role_pin:=p_envelope->>'expectedRole'; cmd:=p_envelope->'command'; action:=cmd->>'type';
 if expected>=9007199254740991 or revision_pin>9007199254740991
   or action not in ('offer','accept_offer','decline_offer','expire_offer','withdraw_offer','cancel_offer')
   or jsonb_typeof(cmd->'visitId') is distinct from 'string' or cmd->>'visitId' !~ uuid_pattern
   or (action='offer' and (not (cmd ?& array['type','visitId','workerId','deadline'])
      or cmd-array['type','visitId','workerId','deadline'] <> '{}'::jsonb
      or jsonb_typeof(cmd->'workerId') is distinct from 'string' or cmd->>'workerId' !~ uuid_pattern
      or jsonb_typeof(cmd->'deadline') is distinct from 'string'
      or cmd->>'deadline' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,3})?(Z|[+-]((0[0-9]|1[0-3]):[0-5][0-9]|14:00))$'))
   or (action<>'offer' and (not (cmd ?& array['type','visitId','offerId'])
      or cmd-array['type','visitId','offerId'] <> '{}'::jsonb
      or jsonb_typeof(cmd->'offerId') is distinct from 'string' or cmd->>'offerId' !~ uuid_pattern)) then
   raise sqlstate 'PT400' using message='Invalid offer command';
 end if;
 vid:=(cmd->>'visitId')::uuid;
 if action='offer' then
   wid:=(cmd->>'workerId')::uuid;
   begin deadline_at:=(cmd->>'deadline')::timestamptz;
   exception when invalid_datetime_format or datetime_field_overflow or invalid_time_zone_displacement_value then
     raise sqlstate 'PT400' using message='Invalid offer deadline'; end;
   if not isfinite(deadline_at) then raise sqlstate 'PT400' using message='Invalid offer deadline'; end if;
 else oid:=(cmd->>'offerId')::uuid; end if;
 if actor is null or sid is null or sid !~* uuid_pattern
   or coalesce(auth.jwt()->>'exp','') !~ '^[0-9]{1,15}$'
   or (auth.jwt()->>'exp')::bigint<=extract(epoch from clock_timestamp())
   or current_setting('transaction_isolation')<>'read committed'
   or public.ech_session_active() is not true then raise sqlstate 'PT403' using message='Offer access denied'; end if;
 -- Preflight avoids placing an unauthenticated caller in the writer queue.
 if not exists(select 1 from public.ech_memberships m join public.ech_operations_grants g
   on g.user_id=m.user_id and g.active and g.membership_revision=m.revision
   join auth.sessions s on s.user_id=m.user_id and s.id=sid::uuid
   where m.user_id=actor and m.active and (s.not_after is null or s.not_after>clock_timestamp())) then
   raise sqlstate 'PT403' using message='Offer access denied'; end if;
 perform pg_advisory_xact_lock(617243902117::bigint);
 perform 1 from auth.users u where u.id=actor and (u.banned_until is null or u.banned_until<=clock_timestamp())
   and u.deleted_at is null and u.is_anonymous is not true for share nowait;
 if not found then raise sqlstate 'PT403' using message='Offer access denied'; end if;
 perform 1 from auth.sessions s where s.id=sid::uuid and s.user_id=actor
   and (s.not_after is null or s.not_after>clock_timestamp()) for share nowait;
 if not found then raise sqlstate 'PT403' using message='Offer access denied'; end if;
 select * into session from public.ech_sessions s where s.session_id=sid::uuid and s.user_id=actor for share;
 access:=public.ech_schedule_lock_access(actor,null);
 if session.session_id is null or session.revoked_at is not null or session.expires_at<=clock_timestamp()
   or session.created_at+interval '7 days'<=clock_timestamp() or public.ech_session_active() is not true
   or (action in ('offer','expire_offer','withdraw_offer','cancel_offer') and access is distinct from 'manager')
   or (action in ('accept_offer','decline_offer') and access is distinct from 'staff') then
   raise sqlstate 'PT403' using message='Offer access denied'; end if;
 if not exists(select 1 from public.ech_memberships m where m.user_id=actor and m.revision=revision_pin
    and m.operational_role=role_pin) then raise sqlstate 'PT409' using message='Offer access changed'; end if;
 select * into target from public.ech_schedule_visits v where v.id=vid for update;
 select * into current_offer from public.ech_schedule_visit_offers o where o.visit_id=vid and o.status='pending' for update;
 select * into saved from public.ech_schedule_operation_receipts r where r.operation_id=op;
 if found then
   if saved.actor_id<>actor or saved.envelope<>p_envelope then raise sqlstate 'PT409' using message='Operation identity conflict'; end if;
   if session.expires_at<=clock_timestamp() or (auth.jwt()->>'exp')::bigint<=extract(epoch from clock_timestamp())
     then raise sqlstate 'PT403'; end if;
   return saved.response;
 end if;
 if action in ('accept_offer','decline_offer') then
   select g.worker_id into actor_worker from public.ech_operations_grants g where g.user_id=actor;
   if actor_worker is null or target.worker_id is distinct from actor_worker
     or current_offer.worker_id is distinct from actor_worker
     or public.ech_schedule_lock_access(actor,actor_worker) is null then
     raise sqlstate 'PT403' using message='Offer access denied'; end if;
 end if;
 if exists(select 1 from public.ech_visit_report_events e where e.operation_id=op) then
   raise sqlstate 'PT409' using message='Operation identity conflict'; end if;
 if target.id is null or target.revision<>expected then raise sqlstate 'PT409' using message='Visit changed; reload before retrying'; end if;
 if action='offer' then
   if target.status not in ('Open','Assigned') or (target.status='Assigned' and current_offer.id is null) then
     raise sqlstate 'PT409' using message='Only an Open or pending-offer visit can be offered'; end if;
   if deadline_at<=clock_timestamp() or deadline_at>=target.starts_at then
     raise sqlstate 'PT409' using message='Offer deadline must precede visit and be in the future'; end if;
   perform 1 from public.ech_schedule_workers w where w.id=wid and w.user_id is not null
      and public.ech_schedule_lock_access(w.user_id,w.id)='staff';
   if not found then raise sqlstate 'PT409' using message='Worker is unavailable for offer'; end if;
   -- Validate the proposed row without overwriting the audited prior row.
   -- Same-worker re-offers still need eligibility checks.
   perform public.ech_schedule_validate_dispatch(
     jsonb_populate_record(target,jsonb_build_object('worker_id',wid,'status','Assigned')),false);
 else
   if current_offer.id is distinct from oid or target.status<>'Assigned'
     or target.worker_id is distinct from current_offer.worker_id then
     raise sqlstate 'PT409' using message='Offer is no longer pending'; end if;
   if (action='expire_offer' and current_offer.deadline>clock_timestamp())
     or (action in ('accept_offer','decline_offer') and current_offer.deadline<=clock_timestamp()) then
     raise sqlstate 'PT409' using message='Offer deadline has changed'; end if;
 end if;
 before_visit:=public.ech_schedule_visit_snapshot(target);
 if action='offer' then
   if current_offer.id is not null then
     update public.ech_schedule_visit_offers set status='replaced',resolved_at=clock_timestamp() where id=current_offer.id;
   end if;
   target.worker_id:=wid; target.status:='Assigned';
 elsif action='accept_offer' then
   update public.ech_schedule_visit_offers set status='accepted',resolved_at=clock_timestamp() where id=oid;
   target.status:='Confirmed';
 elsif action in ('withdraw_offer','cancel_offer') then
   update public.ech_schedule_visit_offers set status=case when action='cancel_offer' then 'cancelled' else 'withdrawn' end,
     resolved_at=clock_timestamp() where id=oid;
   target.worker_id:=null;
   target.status:=case when action='cancel_offer' then 'Cancelled' else 'Open' end;
 else
   update public.ech_schedule_visit_offers set status=case when action='expire_offer' then 'expired' else 'declined' end,
     resolved_at=clock_timestamp() where id=oid;
   target.worker_id:=null; target.status:='Open';
 end if;
 target.revision:=expected+1;
 if action='offer' and (current_offer.id is null or current_offer.worker_id is distinct from wid) then
   insert into public.ech_schedule_offer_permits(transaction_id,visit_id,worker_id,revision)
     values(txid_current(),vid,wid,target.revision);
 end if;
 begin
   update public.ech_schedule_visits v set worker_id=target.worker_id,status=target.status,revision=target.revision where v.id=vid;
 exception when sqlstate 'PT409' then
   if access='staff' then raise sqlstate 'PT409' using message='Visit needs manager review before offer resolution'; end if;
   raise;
 end;
 if action='offer' then
   insert into public.ech_schedule_visit_offers(id,visit_id,worker_id,offered_by,deadline,status)
     values(op,vid,wid,actor,deadline_at,'pending');
 end if;
 if session.expires_at<=clock_timestamp() or session.created_at+interval '7 days'<=clock_timestamp()
   or (auth.jwt()->>'exp')::bigint<=extract(epoch from clock_timestamp())
   or public.ech_session_active() is not true then raise sqlstate 'PT403' using message='Offer access denied'; end if;
 after_visit:=public.ech_schedule_visit_snapshot(target);
 result:=jsonb_build_object('visit',after_visit,'offerId',case when action='offer' then op else oid end,
   'receipt',jsonb_build_object('operationId',op,'expectedRevision',expected,'revision',target.revision));
 insert into public.ech_schedule_events(operation_id,actor_id,visit_id,revision,action,previous_visit,next_visit)
   values(op,actor,vid,target.revision,action,before_visit,after_visit);
 insert into public.ech_schedule_operation_receipts(operation_id,actor_id,envelope,response)
   values(op,actor,p_envelope,result);
 if session.expires_at<=clock_timestamp() or (auth.jwt()->>'exp')::bigint<=extract(epoch from clock_timestamp())
   or public.ech_session_active() is not true then raise sqlstate 'PT403' using message='Offer access denied'; end if;
 return result;
exception when lock_not_available then raise sqlstate 'PT409' using message='Account access is changing; retry operation';
end $$;
-- The read exposes only a current pending offer and never an unrelated
-- caregiver's offer or historical decision. Recheck live membership and the
-- exact revision pin rather than trusting the browser's selected visit.
create function public.ech_operations_visit_offer_read(p_visit_id uuid,p_membership_revision bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare actor uuid:=auth.uid(); access text; actor_worker uuid;
  membership public.ech_memberships; visit public.ech_schedule_visits;
  offer public.ech_schedule_visit_offers;
begin
 if p_visit_id is null or p_membership_revision is null or public.ech_session_active() is not true
    then raise sqlstate 'PT403'; end if;
 select * into membership from public.ech_memberships where user_id=actor and active;
 if not found or membership.revision<>p_membership_revision then raise sqlstate 'PT403'; end if;
 access:=public.ech_schedule_lock_access(actor,null);
 if access not in ('manager','staff') or access is null then raise sqlstate 'PT403'; end if;
 select * into visit from public.ech_schedule_visits where id=p_visit_id;
 if not found then raise sqlstate 'PT404'; end if;
 if access='staff' then
   select worker_id into actor_worker from public.ech_operations_grants where user_id=actor;
   if actor_worker is null or visit.worker_id is distinct from actor_worker
      or public.ech_schedule_lock_access(actor,actor_worker) is null then raise sqlstate 'PT403'; end if;
 end if;
 select * into offer from public.ech_schedule_visit_offers where visit_id=p_visit_id and status='pending';
 if offer.id is not null and (visit.status<>'Assigned' or visit.worker_id is distinct from offer.worker_id)
   then raise sqlstate 'PT409'; end if;
 return jsonb_build_object('visitId',p_visit_id,'offer',
   case when offer.id is null then null else jsonb_build_object(
     'id',offer.id,'visitId',offer.visit_id,'workerId',offer.worker_id,
     'deadline',to_char(offer.deadline at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'status',offer.status) end);
end $$;
revoke all on function public.ech_schedule_offer_guard(),public.ech_operations_visit_offer(jsonb),
 public.ech_operations_visit_offer_read(uuid,bigint)
 from public,anon,authenticated,service_role;
do $$ declare item record; begin
 for item in select distinct p.oid::regprocedure as routine,r.rolname from pg_catalog.pg_proc p
   cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a
   join pg_catalog.pg_roles r on r.oid=a.grantee
   where p.oid in ('public.ech_schedule_offer_guard()'::regprocedure,'public.ech_operations_visit_offer(jsonb)'::regprocedure,
     'public.ech_operations_visit_offer_read(uuid,bigint)'::regprocedure)
   and a.grantee<>p.proowner loop
   execute format('revoke all on function %s from %I',item.routine,item.rolname);
 end loop;
 for item in select distinct r.rolname,c.oid::regclass as relation from pg_catalog.pg_class c
   cross join lateral pg_catalog.aclexplode(coalesce(c.relacl,pg_catalog.acldefault('r',c.relowner))) a
   join pg_catalog.pg_roles r on r.oid=a.grantee
   where c.oid in ('public.ech_schedule_visit_offers'::regclass,'public.ech_schedule_offer_permits'::regclass)
     and a.grantee<>c.relowner loop
   execute format('revoke all on %s from %I',item.relation,item.rolname);
 end loop;
end $$;
grant execute on function public.ech_operations_visit_offer(jsonb),
 public.ech_operations_visit_offer_read(uuid,bigint) to authenticated;
commit;
