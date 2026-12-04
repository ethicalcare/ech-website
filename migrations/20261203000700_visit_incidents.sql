-- Private in-app incident inbox. No external alert, family disclosure, or clinical triage.
begin;
create table public.ech_incident_activation(singleton boolean primary key default true check(singleton),enabled boolean not null default false);
insert into public.ech_incident_activation values(true,false);
alter table public.ech_incident_activation enable row level security;
revoke all on public.ech_incident_activation from public,anon,authenticated,service_role;
create table public.ech_visit_incidents(
 id uuid primary key, visit_id uuid not null references public.ech_schedule_visits(id),
 client_id uuid not null, reporter_id uuid not null, event_at timestamptz(3) not null,
 description text not null check(length(description) between 1 and 2000),
 immediate_action text not null check(length(immediate_action) between 1 and 2000),
 status text not null default 'open' check(status in ('open','closed')),
 owner_id uuid, next_action text, outcome text, version bigint not null default 1 check(version>0),
 created_at timestamptz(3) not null default clock_timestamp(), events jsonb not null default '[]'::jsonb,
 check(status <> 'closed' or (owner_id is not null and outcome is not null))
);
create index ech_visit_incidents_inbox on public.ech_visit_incidents(status,created_at desc,id);
create index ech_visit_incidents_visit on public.ech_visit_incidents(visit_id,created_at desc);
alter table public.ech_visit_incidents enable row level security;
revoke all on public.ech_visit_incidents from public,anon,authenticated,service_role;
create function public.ech_incident_command(p_action text,p_payload jsonb,p_role text,p_membership_revision bigint)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
 actor uuid:=auth.uid(); claim text:=auth.jwt()->>'session_id'; access text;
 v public.ech_schedule_visits; i public.ech_visit_incidents;
 target uuid; incident_id uuid; operation uuid; expected bigint; observed timestamptz(3):=clock_timestamp();
 description text; immediate text; next_step text; outcome_text text; notified text;
 moment timestamptz; result jsonb; receipt jsonb; event jsonb;
begin
 if not exists(select 1 from public.ech_incident_activation a where a.singleton and a.enabled) then raise sqlstate 'PT403'; end if;
 if actor is null or claim is null or claim !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
 perform pg_advisory_xact_lock(617243902117::bigint);
 perform 1 from auth.sessions s where s.id=claim::uuid and s.user_id=actor and (s.not_after is null or s.not_after>observed) for share;
 if not found or not exists(select 1 from public.ech_sessions s where s.session_id=claim::uuid and s.user_id=actor and s.revoked_at is null and s.expires_at>observed and s.created_at+interval '7 days'>observed) then raise sqlstate 'PT403'; end if;
 access:=public.ech_schedule_lock_access(actor,null);
 if access is null or public.ech_session_active() is not true or not exists(select 1 from public.ech_memberships m where m.user_id=actor and m.active and m.operational_role=p_role and m.revision=p_membership_revision) then raise sqlstate 'PT403'; end if;
 if p_payload is null or jsonb_typeof(p_payload)<>'object' then raise sqlstate 'PT400'; end if;
 if p_action='inbox' then
   if access<>'manager' or p_role not in ('owner','manager') or p_payload<>'{}'::jsonb then raise sqlstate 'PT403'; end if;
   if (select count(*) from public.ech_visit_incidents where status='open')>500 then raise sqlstate 'PT413'; end if;
   select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'visitId',e.visit_id,'clientId',e.client_id,'reporterId',e.reporter_id,'eventAt',e.event_at,'description',e.description,'immediateAction',e.immediate_action,'status',e.status,'ownerId',e.owner_id,'nextAction',e.next_action,'outcome',e.outcome,'version',e.version,'createdAt',e.created_at,'events',e.events) order by e.status desc,e.created_at desc,e.id),'[]'::jsonb) into result from (select * from public.ech_visit_incidents order by status desc,created_at desc,id limit 500) e;
   return jsonb_build_object('schema',1,'items',result);
 end if;
 if p_action='visit' then
   if (select count(*) from jsonb_object_keys(p_payload))<>1 or not p_payload ? 'visitId' then raise sqlstate 'PT400'; end if;
   begin target:=(p_payload->>'visitId')::uuid; exception when others then raise sqlstate 'PT400'; end;
   select * into v from public.ech_schedule_visits s where s.id=target for share;
   if not found then raise sqlstate 'PT403'; end if;
   if access<>'manager' and not (access='staff' and exists(select 1 from public.ech_schedule_workers w where w.id=v.worker_id and w.user_id=actor and public.ech_schedule_lock_access(actor,w.id)='staff')) then raise sqlstate 'PT403'; end if;
   select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'status',e.status,'createdAt',e.created_at) order by e.created_at desc),'[]'::jsonb) into result from public.ech_visit_incidents e where e.visit_id=target and (access='manager' or e.reporter_id=actor);
   return jsonb_build_object('schema',1,'items',result);
 end if;
 if p_action not in ('file','assign','follow_up','notify','close','reopen') then raise sqlstate 'PT400'; end if;
 begin target:=(p_payload->>'visitId')::uuid; operation:=(p_payload->>'operationId')::uuid; expected:=(p_payload->>'expectedVersion')::bigint; exception when others then raise sqlstate 'PT400'; end;
 if target is null or operation is null or expected is null or expected<0 or expected>9007199254740990 then raise sqlstate 'PT400'; end if;
 select * into v from public.ech_schedule_visits s where s.id=target for share;
 if not found then raise sqlstate 'PT403'; end if;
 if p_action='file' then
   if access<>'staff' or p_role<>'staff' or v.status='Cancelled' or not exists(select 1 from public.ech_schedule_workers w where w.id=v.worker_id and w.user_id=actor and public.ech_schedule_lock_access(actor,w.id)='staff') then raise sqlstate 'PT403'; end if;
   if (select count(*) from jsonb_object_keys(p_payload))<>7 or not (p_payload ?& array['visitId','operationId','expectedVersion','id','eventAt','description','immediateAction']) or expected<>0 then raise sqlstate 'PT400'; end if;
   begin moment:=(p_payload->>'eventAt')::timestamptz; incident_id:=(p_payload->>'id')::uuid; exception when others then raise sqlstate 'PT400'; end;
   description:=p_payload->>'description'; immediate:=p_payload->>'immediateAction';
   if incident_id is null or moment is null or moment>observed+interval '5 minutes' or moment<observed-interval '365 days' or description is null or immediate is null or length(description) not between 1 and 2000 or length(immediate) not between 1 and 2000 or description<>btrim(description) or immediate<>btrim(immediate) or description~'[[:cntrl:]]' or immediate~'[[:cntrl:]]' then raise sqlstate 'PT400'; end if;
   select * into i from public.ech_visit_incidents e where e.id=incident_id for update;
   if found then
     if i.reporter_id=actor and i.visit_id=target and i.events->0->>'operationId'=operation::text and i.events->0->'payload'=p_payload then return jsonb_build_object('schema',1,'id',i.id,'version',i.version,'status',i.status,'operationId',operation); end if;
     raise sqlstate 'PT409';
   end if;
   insert into public.ech_visit_incidents(id,visit_id,client_id,reporter_id,event_at,description,immediate_action,events)
   values(incident_id,target,v.client_id,actor,moment,description,immediate,jsonb_build_array(jsonb_build_object('kind','file','actorId',actor,'operationId',operation,'at',observed,'payload',p_payload))) returning * into i;
 else
   if access<>'manager' or p_role not in ('owner','manager') then raise sqlstate 'PT403'; end if;
   begin incident_id:=(p_payload->>'id')::uuid; exception when others then raise sqlstate 'PT400'; end;
   if incident_id is null then raise sqlstate 'PT400'; end if;
   select * into i from public.ech_visit_incidents e where e.id=incident_id for update;
   if not found or i.visit_id<>target then raise sqlstate 'PT403'; end if;
   if exists(select 1 from jsonb_array_elements(i.events) e where e->>'operationId'=operation::text) then
     if not exists(select 1 from jsonb_array_elements(i.events) e where e->>'operationId'=operation::text and e->>'kind'=p_action and e->>'actorId'=actor::text and e->'payload'=p_payload) then raise sqlstate 'PT409'; end if;
     return jsonb_build_object('schema',1,'id',i.id,'version',i.version,'status',i.status,'operationId',operation);
   end if;
   if i.version<>expected then raise sqlstate 'PT409'; end if;
   next_step:=p_payload->>'nextAction'; outcome_text:=p_payload->>'outcome'; notified:=p_payload->>'notification';
   if p_action='assign' then
     if (select count(*) from jsonb_object_keys(p_payload))<>5 or not p_payload ? 'nextAction' or i.status<>'open' or next_step is null or length(next_step) not between 1 and 500 or next_step<>btrim(next_step) or next_step~'[[:cntrl:]]' then raise sqlstate 'PT400'; end if;
     update public.ech_visit_incidents set owner_id=actor,next_action=next_step,version=version+1 where id=i.id;
   elsif p_action='follow_up' then
     if (select count(*) from jsonb_object_keys(p_payload))<>5 or not p_payload ? 'nextAction' or i.status<>'open' or i.owner_id is distinct from actor or next_step is null or length(next_step) not between 1 and 500 or next_step<>btrim(next_step) or next_step~'[[:cntrl:]]' then raise sqlstate 'PT400'; end if;
     update public.ech_visit_incidents set next_action=next_step,version=version+1 where id=i.id;
   elsif p_action='notify' then
     if (select count(*) from jsonb_object_keys(p_payload))<>5 or not p_payload ? 'notification' or i.owner_id is distinct from actor or notified is null or length(notified) not between 1 and 500 or notified<>btrim(notified) or notified~'[[:cntrl:]]' then raise sqlstate 'PT400'; end if;
     update public.ech_visit_incidents set version=version+1 where id=i.id;
   elsif p_action='close' then
     if (select count(*) from jsonb_object_keys(p_payload))<>5 or not p_payload ? 'outcome' or i.status<>'open' or i.owner_id is distinct from actor or i.next_action is null or not exists(select 1 from jsonb_array_elements(i.events) with ordinality e(value,n) where e.value->>'kind'='follow_up' and e.n>coalesce((select max(r.n) from jsonb_array_elements(i.events) with ordinality r(value,n) where r.value->>'kind'='reopen'),0)) or outcome_text is null or length(outcome_text) not between 1 and 1000 or outcome_text<>btrim(outcome_text) or outcome_text~'[[:cntrl:]]' then raise sqlstate 'PT400'; end if;
     update public.ech_visit_incidents set outcome=outcome_text,status='closed',version=version+1 where id=i.id;
   else
     if (select count(*) from jsonb_object_keys(p_payload))<>5 or not p_payload ? 'nextAction' or i.status<>'closed' or next_step is null or length(next_step) not between 1 and 500 or next_step<>btrim(next_step) or next_step~'[[:cntrl:]]' then raise sqlstate 'PT400'; end if;
     update public.ech_visit_incidents set status='open',outcome=null,owner_id=actor,next_action=next_step,version=version+1 where id=i.id;
   end if;
   event:=jsonb_build_object('kind',p_action,'actorId',actor,'operationId',operation,'at',observed,'nextAction',next_step,'outcome',outcome_text,'notification',notified,'payload',p_payload);
   update public.ech_visit_incidents set events=events||jsonb_build_array(event) where id=i.id;
   select * into i from public.ech_visit_incidents where id=i.id;
 end if;
 return jsonb_build_object('schema',1,'id',i.id,'version',i.version,'status',i.status,'operationId',operation);
end; $$;
revoke all on function public.ech_incident_command(text,jsonb,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.ech_incident_command(text,jsonb,text,bigint) to authenticated;
commit;
