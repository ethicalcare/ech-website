-- Family portal: inert until separately approved and activated by ECH.
-- No onboarding, invitations, notifications, or schedule writes.
begin;
create table public.ech_family_activation(singleton boolean primary key default true check(singleton),enabled boolean not null default false);
insert into public.ech_family_activation(singleton,enabled) values(true,false);
alter table public.ech_family_activation enable row level security;
revoke all on public.ech_family_activation from public,anon,authenticated,service_role;
create table public.ech_family_client_links(
 id uuid primary key, user_id uuid not null references auth.users(id), client_id uuid not null references public.ech_schedule_clients(id),
 active boolean not null default false, authorized_at timestamptz(3), revoked_at timestamptz(3),
 unique(user_id,client_id), check(not active or (authorized_at is not null and revoked_at is null))
);
create index ech_family_links_client on public.ech_family_client_links(client_id) where active;
create table public.ech_family_requests(
 id uuid primary key, client_id uuid not null references public.ech_schedule_clients(id), user_id uuid not null references auth.users(id),
 kind text not null check(kind in ('extra_visit','change','other')),
 message text not null check(length(message) between 1 and 1000),
 status text not null default 'received' check(status in ('received','being_handled','resolved')),
 owner_id uuid references public.ech_memberships(user_id), resolution text,
 version bigint not null default 1 check(version between 1 and 9007199254740991),
 created_at timestamptz(3) not null default clock_timestamp(),
 events jsonb not null default '[]'::jsonb,
 check((status='received' and owner_id is null and resolution is null) or
       (status='being_handled' and owner_id is not null and resolution is null) or
       (status='resolved' and owner_id is not null and resolution is not null))
);
create index ech_family_requests_client on public.ech_family_requests(client_id,created_at,id);
create table public.ech_family_summaries(
 id uuid primary key, visit_id uuid not null unique references public.ech_schedule_visits(id),
 text text not null check(length(text) between 1 and 500),
 approved_by uuid not null references public.ech_memberships(user_id), approved_at timestamptz(3) not null,
 operation_id uuid not null unique
);
alter table public.ech_family_client_links enable row level security;
alter table public.ech_family_requests enable row level security;
alter table public.ech_family_summaries enable row level security;
revoke all on public.ech_family_client_links,public.ech_family_requests,public.ech_family_summaries from public,anon,authenticated,service_role;

-- Family identity has no Operations membership or ECH staff session.
-- Check the live provider session and account on every RPC; manager RPC separately
-- requires the ECH staff session and current manager grant.
create function public.ech_family_session_ok(p_actor uuid) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare claim text:=auth.jwt()->>'session_id'; observed timestamptz:=clock_timestamp();
begin
 if p_actor is null or claim is null or claim !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
 perform pg_advisory_xact_lock(617243902117::bigint);
 perform 1 from auth.sessions s join auth.users u on u.id=s.user_id
  where s.id=claim::uuid and s.user_id=p_actor and (s.not_after is null or s.not_after>observed)
   and u.deleted_at is null and u.is_anonymous is not true and (u.banned_until is null or u.banned_until<=observed) for share of s;
 return found and coalesce((auth.jwt()->>'exp')::bigint,0)>extract(epoch from observed);
end; $$;
revoke all on function public.ech_family_session_ok(uuid) from public,anon,authenticated,service_role;

create function public.ech_family_command(p_action text,p_payload jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=auth.uid(); target uuid; request_id uuid; kind_value text; msg text;
 existing public.ech_family_requests; clients jsonb; page_offset integer; linked_count integer;
begin
 if not exists(select 1 from public.ech_family_activation where singleton and enabled)
  or not public.ech_family_session_ok(actor) then raise sqlstate 'PT403'; end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' then raise sqlstate 'PT400'; end if;
 if p_action='read' then
  if p_payload<>'{}'::jsonb and ((select count(*) from jsonb_object_keys(p_payload))<>1 or not p_payload ? 'offset') then raise sqlstate 'PT400'; end if;
  if p_payload<>'{}'::jsonb then
   if jsonb_typeof(p_payload->'offset')<>'number' or (p_payload->>'offset') !~ '^(0|[1-9][0-9]*)$'
    or length(p_payload->>'offset')>6 then raise sqlstate 'PT400'; end if;
   page_offset:=(p_payload->>'offset')::integer;
   if page_offset>100000 then raise sqlstate 'PT400'; end if;
  else page_offset:=0; end if;
  select count(*) into linked_count from (select 1 from public.ech_family_client_links l
   where l.user_id=actor and l.active and l.authorized_at is not null and l.revoked_at is null
   limit 101 for share) bounded;
  if linked_count>100 then raise sqlstate 'PT413'; end if;
  if linked_count=0 then raise sqlstate 'PT403'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'displayName',c.name,
   'visits',vp.items,'hasMoreVisits',vp.has_more,
   'requests',rp.items,'hasMoreRequests',rp.has_more,
   'summaries',sp.items,'hasMoreSummaries',sp.has_more) order by c.name,c.id),'[]'::jsonb) into clients
  from public.ech_schedule_clients c
  cross join lateral (select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'startAt',v.starts_at,'endAt',v.ends_at,'service',v.service,'status',v.status)
    order by v.starts_at,v.id) filter (where v.rn<=50),'[]'::jsonb) items,count(*)>50 has_more
   from (select v.*,row_number() over (order by v.starts_at,v.id) rn from
    (select id,starts_at,ends_at,service,status from public.ech_schedule_visits
     where client_id=c.id and status='Confirmed' and starts_at>clock_timestamp()
     order by starts_at,id limit 51 offset page_offset) v) v) vp
  cross join lateral (select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'message',r.message,'status',r.status,'createdAt',r.created_at,'resolution',r.resolution)
    order by r.created_at desc,r.id) filter (where r.rn<=50),'[]'::jsonb) items,count(*)>50 has_more
   from (select r.*,row_number() over (order by r.created_at desc,r.id) rn from
    (select id,kind,message,status,created_at,resolution from public.ech_family_requests
     where client_id=c.id and user_id=actor order by created_at desc,id limit 51 offset page_offset) r) r) rp
  cross join lateral (select coalesce(jsonb_agg(jsonb_build_object('visitId',s.visit_id,'text',s.text,'approvedAt',s.approved_at)
    order by s.approved_at desc,s.id) filter (where s.rn<=50),'[]'::jsonb) items,count(*)>50 has_more
   from (select s.*,row_number() over (order by s.approved_at desc,s.id) rn from
    (select s.id,s.visit_id,s.text,s.approved_at from public.ech_family_summaries s
     join public.ech_schedule_visits v on v.id=s.visit_id where v.client_id=c.id and v.status='Completed'
     order by s.approved_at desc,s.id limit 51 offset page_offset) s) s) sp
  where exists(select 1 from public.ech_family_client_links l
   where l.user_id=actor and l.client_id=c.id and l.active and l.authorized_at is not null and l.revoked_at is null);
  return jsonb_build_object('schema',1,'clients',clients);
 elsif p_action='request' then
  if (select count(*) from jsonb_object_keys(p_payload))<>4 or not (p_payload ?& array['clientId','requestId','kind','message']) then raise sqlstate 'PT400'; end if;
  begin target:=(p_payload->>'clientId')::uuid; request_id:=(p_payload->>'requestId')::uuid;
  exception when others then raise sqlstate 'PT400'; end;
  kind_value:=p_payload->>'kind'; msg:=p_payload->>'message';
  if target is null or request_id is null or kind_value not in ('extra_visit','change','other') or kind_value is null
   or msg is null or length(msg) not between 1 and 1000 or msg<>btrim(msg) or msg~'[[:cntrl:]]' then raise sqlstate 'PT400'; end if;
  perform 1 from public.ech_family_client_links l where l.user_id=actor and l.client_id=target
   and l.active and l.authorized_at is not null and l.revoked_at is null for share;
  if not found then raise sqlstate 'PT403'; end if;
  insert into public.ech_family_requests(id,client_id,user_id,kind,message,events)
   values(request_id,target,actor,kind_value,msg,jsonb_build_array(jsonb_build_object('kind','request','actorId',actor,'at',clock_timestamp())))
   on conflict(id) do nothing;
  select * into existing from public.ech_family_requests where id=request_id;
  if existing.user_id is distinct from actor or existing.client_id is distinct from target or existing.kind is distinct from kind_value or existing.message is distinct from msg then raise sqlstate 'PT409'; end if;
  return jsonb_build_object('schema',1,'id',existing.id,'status',existing.status);
 end if;
 raise sqlstate 'PT400';
end; $$;
revoke all on function public.ech_family_command(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.ech_family_command(text,jsonb) to authenticated;

create function public.ech_family_manager_command(p_action text,p_payload jsonb,p_role text,p_membership_revision bigint) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=auth.uid(); r public.ech_family_requests; v public.ech_schedule_visits;
 target uuid; operation uuid; expected bigint; summary_id uuid; message_value text; observed timestamptz(3):=clock_timestamp(); result jsonb; event jsonb; page_offset integer; has_more boolean;
begin
 if not exists(select 1 from public.ech_family_activation where singleton and enabled)
  or not public.ech_family_session_ok(actor) or public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
 if p_role not in ('owner','manager') or p_membership_revision is null or not exists(
  select 1 from public.ech_memberships m join public.ech_operations_grants g on g.user_id=m.user_id
  where m.user_id=actor and m.active and m.operational_role=p_role and m.revision=p_membership_revision
   and g.active and g.access_level='manager' and g.membership_revision=m.revision) then raise sqlstate 'PT403'; end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' then raise sqlstate 'PT400'; end if;
 if p_action='inbox' then
  if p_payload<>'{}'::jsonb and ((select count(*) from jsonb_object_keys(p_payload))<>1 or not p_payload ? 'offset') then raise sqlstate 'PT400'; end if;
  if p_payload<>'{}'::jsonb then
   if jsonb_typeof(p_payload->'offset')<>'number' or (p_payload->>'offset') !~ '^(0|[1-9][0-9]*)$'
    or length(p_payload->>'offset')>6 then raise sqlstate 'PT400'; end if;
   page_offset:=(p_payload->>'offset')::integer;
   if page_offset>100000 then raise sqlstate 'PT400'; end if;
  else page_offset:=0; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'clientId',q.client_id,'kind',q.kind,'message',q.message,
   'status',q.status,'ownerId',q.owner_id,'version',q.version,'createdAt',q.created_at,'resolution',q.resolution)
   order by case q.status when 'received' then 0 when 'being_handled' then 1 else 2 end,q.created_at desc,q.id)
   filter (where q.rn<=50),'[]'::jsonb),count(*)>50 into result,has_more
   from (select q.*,row_number() over (order by case q.status when 'received' then 0 when 'being_handled' then 1 else 2 end,q.created_at desc,q.id) rn
    from (select id,client_id,kind,message,status,owner_id,version,created_at,resolution from public.ech_family_requests
     order by case status when 'received' then 0 when 'being_handled' then 1 else 2 end,created_at desc,id
     limit 51 offset page_offset) q) q;
  return jsonb_build_object('schema',1,'items',result,'hasMore',has_more);
 end if;
 if p_action='approve_summary' then
  if (select count(*) from jsonb_object_keys(p_payload))<>4 or not (p_payload ?& array['visitId','summaryId','text','operationId']) then raise sqlstate 'PT400'; end if;
  begin target:=(p_payload->>'visitId')::uuid; summary_id:=(p_payload->>'summaryId')::uuid; operation:=(p_payload->>'operationId')::uuid;
  exception when others then raise sqlstate 'PT400'; end;
  message_value:=p_payload->>'text';
  if target is null or summary_id is null or operation is null or message_value is null or length(message_value) not between 1 and 500
   or message_value<>btrim(message_value) or message_value~'[[:cntrl:]]' then raise sqlstate 'PT400'; end if;
  select * into v from public.ech_schedule_visits where id=target for share;
  if not found or v.status<>'Completed' then raise sqlstate 'PT409'; end if;
  insert into public.ech_family_summaries(id,visit_id,text,approved_by,approved_at,operation_id)
   values(summary_id,target,message_value,actor,observed,operation) on conflict do nothing;
  if not exists(select 1 from public.ech_family_summaries s where s.id=summary_id and s.visit_id=target and s.text=message_value
   and s.approved_by=actor and s.operation_id=operation) then raise sqlstate 'PT409'; end if;
  return jsonb_build_object('schema',1,'visitId',target,'summaryId',summary_id);
 end if;
 if p_action not in ('claim','resolve') then raise sqlstate 'PT400'; end if;
 if (select count(*) from jsonb_object_keys(p_payload))<>(case when p_action='claim' then 3 else 4 end)
  or not (p_payload ?& array['id','expectedVersion','operationId']) or (p_action='resolve' and not p_payload ? 'resolution') then raise sqlstate 'PT400'; end if;
 begin target:=(p_payload->>'id')::uuid; expected:=(p_payload->>'expectedVersion')::bigint; operation:=(p_payload->>'operationId')::uuid;
 exception when others then raise sqlstate 'PT400'; end;
 if target is null or operation is null or expected is null or expected<1 or expected>9007199254740990 then raise sqlstate 'PT400'; end if;
 message_value:=p_payload->>'resolution';
 if p_action='resolve' and (message_value is null or length(message_value) not between 1 and 1000 or message_value<>btrim(message_value) or message_value~'[[:cntrl:]]') then raise sqlstate 'PT400'; end if;
 select * into r from public.ech_family_requests where id=target for update;
 if not found then raise sqlstate 'PT403'; end if;
 if exists(select 1 from jsonb_array_elements(r.events) e where e->>'operationId'=operation::text) then
  if not exists(select 1 from jsonb_array_elements(r.events) e where e->>'operationId'=operation::text
   and e->>'kind'=p_action and e->>'actorId'=actor::text and e->'payload'=p_payload) then raise sqlstate 'PT409'; end if;
  return jsonb_build_object('schema',1,'id',r.id,'status',r.status,'version',r.version);
 end if;
 if r.version<>expected then raise sqlstate 'PT409'; end if;
 if p_action='claim' and r.status<>'received' then raise sqlstate 'PT409'; end if;
 if p_action='resolve' and (r.status<>'being_handled' or r.owner_id<>actor) then raise sqlstate 'PT409'; end if;
 event:=jsonb_build_object('kind',p_action,'actorId',actor,'at',observed,'operationId',operation,'payload',p_payload);
 update public.ech_family_requests set status=case when p_action='claim' then 'being_handled' else 'resolved' end,
  owner_id=actor,resolution=case when p_action='resolve' then message_value else null end,
  version=version+1,events=events||jsonb_build_array(event) where id=target returning * into r;
 return jsonb_build_object('schema',1,'id',r.id,'status',r.status,'version',r.version);
end; $$;
revoke all on function public.ech_family_manager_command(text,jsonb,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.ech_family_manager_command(text,jsonb,text,bigint) to authenticated;
commit;
