-- Separate simple schedule; existing clinical scheduling/QR objects are untouched.
-- Install as postgres on the ECH target after coordinating the QR release.
begin;
do $$ begin
 if current_user<>'postgres' then raise exception 'Install as postgres'; end if;
 if to_regprocedure('public.ech_session_active()') is null then raise exception 'Session verifier missing'; end if;
end $$;
create table public.ech_simple_schedule_items (
 id uuid primary key, worker_id uuid not null references public.ech_memberships(user_id),
 client_label text not null check(length(btrim(client_label)) between 1 and 120 and client_label=btrim(client_label) and client_label !~ '[[:cntrl:]]'),
 service_label text not null check(length(btrim(service_label)) between 1 and 120 and service_label=btrim(service_label) and service_label !~ '[[:cntrl:]]'),
 starts_at timestamptz not null, ends_at timestamptz not null,
 revision bigint not null check(revision between 1 and 9007199254740991), cancelled_at timestamptz,
 check(isfinite(starts_at) and isfinite(ends_at) and ends_at>starts_at and ends_at-starts_at<=interval '24 hours')
);
create table public.ech_simple_schedule_events (
 operation_id uuid primary key, actor_id uuid not null references public.ech_memberships(user_id),
 item_id uuid not null references public.ech_simple_schedule_items(id), action text not null check(action in ('create','edit','cancel')),
 payload jsonb not null, snapshot jsonb not null, revision bigint not null, occurred_at timestamptz not null default clock_timestamp(),
 unique(item_id,revision)
);
alter table public.ech_simple_schedule_items enable row level security;
alter table public.ech_simple_schedule_events enable row level security;
revoke all on public.ech_simple_schedule_items,public.ech_simple_schedule_events from public,anon,authenticated,service_role;
create function public.ech_simple_schedule_keep_history() returns trigger language plpgsql set search_path='' as $$ begin raise sqlstate 'PT409' using message='Simple schedule history is immutable';end $$;
create trigger ech_simple_events_immutable before update or delete or truncate on public.ech_simple_schedule_events for each statement execute function public.ech_simple_schedule_keep_history();
create trigger ech_simple_items_no_delete before delete or truncate on public.ech_simple_schedule_items for each statement execute function public.ech_simple_schedule_keep_history();
create function public.ech_simple_schedule(p_action text,p_role text,p_revision bigint,p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=auth.uid(); sid text:=auth.jwt()->>'session_id'; member public.ech_memberships; item public.ech_simple_schedule_items; event public.ech_simple_schedule_events; op uuid; item_id uuid; worker uuid; start_at timestamptz; end_at timestamptz; from_at timestamptz; to_at timestamptz; snapshot jsonb; items jsonb; workers jsonb;
begin
 if actor is null or auth.jwt()->>'sub' is distinct from actor::text or sid is null or sid !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or coalesce(auth.jwt()->>'exp','') !~ '^[0-9]{1,15}$' or (auth.jwt()->>'exp')::bigint<=extract(epoch from clock_timestamp()) then raise sqlstate 'PT403' using message='Current session required';end if;
 perform pg_advisory_xact_lock(617243902118::bigint);
 select * into member from public.ech_memberships where user_id=actor for share;
 if not found or not member.active or member.operational_role is distinct from p_role or member.revision is distinct from p_revision or p_role not in ('owner','manager','staff') or public.ech_session_active() is not true then raise sqlstate 'PT403' using message='Current operational access required';end if;
 perform 1 from auth.users u where u.id=actor and u.deleted_at is null and u.is_anonymous is not true and (u.banned_until is null or u.banned_until<=clock_timestamp()) for share;
 if not found then raise sqlstate 'PT403' using message='Current identity required';end if;
 perform 1 from public.ech_access_requests r where r.user_id=actor for share;
 perform 1 from public.ech_sessions s where s.user_id=actor and s.session_id=sid::uuid and s.revoked_at is null and s.expires_at>clock_timestamp() and s.created_at+interval '7 days'>clock_timestamp() for share;
 if not found or public.ech_session_active() is not true then raise sqlstate 'PT403' using message='Current session required';end if;
 perform 1 from auth.sessions s where s.id=sid::uuid and s.user_id=actor and (s.not_after is null or s.not_after>clock_timestamp()) for share;
 if not found then raise sqlstate 'PT403' using message='Current provider session required';end if;
 if jsonb_typeof(p_payload) is distinct from 'object' then raise sqlstate 'PT400' using message='Invalid request';end if;
 if p_action='list' then
  if p_payload-array['from','to']<>'{}'::jsonb or not(p_payload ?& array['from','to']) then raise sqlstate 'PT400' using message='Choose a schedule window'; end if;
  from_at:=(p_payload->>'from')::timestamptz;to_at:=(p_payload->>'to')::timestamptz;
  if from_at is null or to_at is null or not isfinite(from_at) or not isfinite(to_at) or from_at>=to_at or to_at-from_at>interval '43 days' then raise sqlstate 'PT400' using message='Invalid schedule window';end if;
  if (select count(*) from public.ech_simple_schedule_items v where v.cancelled_at is null and v.starts_at<to_at and v.ends_at>from_at and (p_role<>'staff' or v.worker_id=actor))>1000 then raise sqlstate 'PT413' using message='Schedule window too large';end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'workerId',v.worker_id,'client',v.client_label,'service',v.service_label,'start',to_char(v.starts_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'end',to_char(v.ends_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'revision',v.revision) order by v.starts_at,v.id),'[]'::jsonb) into items from public.ech_simple_schedule_items v where v.cancelled_at is null and v.starts_at<to_at and v.ends_at>from_at and (p_role<>'staff' or v.worker_id=actor);
  if p_role='staff' then workers:='[]'::jsonb;else select coalesce(jsonb_agg(jsonb_build_object('id',m.user_id,'name',m.display_name) order by m.display_name,m.user_id),'[]'::jsonb) into workers from public.ech_memberships m where m.active and m.operational_role='staff' and exists(select 1 from auth.users u where u.id=m.user_id and u.deleted_at is null and u.is_anonymous is not true and (u.banned_until is null or u.banned_until<=clock_timestamp())); end if;
  return jsonb_build_object('schema',1,'items',items,'workers',workers);
 end if;
 if p_role not in ('owner','manager') or p_action not in ('create','edit','cancel') then raise sqlstate 'PT403' using message='Manager access required';end if;
 if coalesce(p_payload->>'operationId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or coalesce(p_payload->>'id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise sqlstate 'PT400' using message='Invalid identity';end if;
 op:=(p_payload->>'operationId')::uuid;item_id:=(p_payload->>'id')::uuid;
 select * into event from public.ech_simple_schedule_events where operation_id=op;
 if found then if event.actor_id<>actor or event.action<>p_action or event.payload<>p_payload then raise sqlstate 'PT409' using message='Operation identity conflict';end if;return event.snapshot;end if;
 if p_action='cancel' then
  if not(p_payload ?& array['operationId','id','revision']) or p_payload-array['operationId','id','revision']<>'{}'::jsonb then raise sqlstate 'PT400' using message='Invalid cancellation';end if;
 else
  if not(p_payload ?& array['operationId','id','revision','workerId','client','service','start','end']) or p_payload-array['operationId','id','revision','workerId','client','service','start','end']<>'{}'::jsonb or coalesce(p_payload->>'workerId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or jsonb_typeof(p_payload->'client') is distinct from 'string' or jsonb_typeof(p_payload->'service') is distinct from 'string' then raise sqlstate 'PT400' using message='Invalid schedule item';end if;
  worker:=(p_payload->>'workerId')::uuid;start_at:=(p_payload->>'start')::timestamptz;end_at:=(p_payload->>'end')::timestamptz;
  perform 1 from public.ech_memberships m join auth.users u on u.id=m.user_id where m.user_id=worker and m.active and m.operational_role='staff' and u.deleted_at is null and u.is_anonymous is not true and (u.banned_until is null or u.banned_until<=clock_timestamp()) for share of m,u;
  if not found then raise sqlstate 'PT409' using message='Select a current staff account';end if;
  if start_at is null or end_at is null or not isfinite(start_at) or not isfinite(end_at) or end_at<=start_at or end_at-start_at>interval '24 hours' then raise sqlstate 'PT400' using message='Invalid visit times';end if;
 end if;
 if jsonb_typeof(p_payload->'revision') is distinct from 'number' or coalesce(p_payload->>'revision','') !~ '^(0|[1-9][0-9]{0,15})$' or (p_payload->>'revision')::numeric>9007199254740990 then raise sqlstate 'PT400' using message='Invalid revision';end if;
 if p_action='create' then
  if (p_payload->>'revision')::bigint<>0 then raise sqlstate 'PT400' using message='Invalid revision';end if;
  insert into public.ech_simple_schedule_items(id,worker_id,client_label,service_label,starts_at,ends_at,revision) values(item_id,worker,p_payload->>'client',p_payload->>'service',start_at,end_at,1) returning * into item;
 else
  select * into item from public.ech_simple_schedule_items where id=item_id for update;
  if not found or item.cancelled_at is not null or item.revision<>(p_payload->>'revision')::bigint then raise sqlstate 'PT409' using message='Schedule item changed';end if;
  if p_action='cancel' then update public.ech_simple_schedule_items set cancelled_at=clock_timestamp(),revision=revision+1 where id=item_id returning * into item;
  else update public.ech_simple_schedule_items set worker_id=worker,client_label=p_payload->>'client',service_label=p_payload->>'service',starts_at=start_at,ends_at=end_at,revision=revision+1 where id=item_id returning * into item;end if;
 end if;
 snapshot:=jsonb_build_object('schema',1,'id',item.id,'revision',item.revision,'cancelled',item.cancelled_at is not null);
 insert into public.ech_simple_schedule_events(operation_id,actor_id,item_id,action,payload,snapshot,revision) values(op,actor,item_id,p_action,p_payload,snapshot,item.revision);
 return snapshot;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range or check_violation then raise sqlstate 'PT400' using message='Invalid schedule fields';when unique_violation then raise sqlstate 'PT409' using message='Schedule identity conflict';end $$;
revoke all on function public.ech_simple_schedule(text,text,bigint,jsonb),public.ech_simple_schedule_keep_history() from public,anon,authenticated,service_role;
grant execute on function public.ech_simple_schedule(text,text,bigint,jsonb) to authenticated;
commit;
