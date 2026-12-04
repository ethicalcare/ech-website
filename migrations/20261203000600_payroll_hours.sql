-- Worked hours evidence only. No rate, wage, payment, invoice or export authority.
begin;
-- Explicit database-side activation is independent of application configuration.
-- Installing this migration never activates payroll-hours writes or grants anyone
-- authority to flip the switch through the application.
create table public.ech_payroll_hours_activation (
 singleton boolean primary key default true check (singleton),
 enabled boolean not null default false
);
insert into public.ech_payroll_hours_activation(singleton,enabled) values (true,false);
alter table public.ech_payroll_hours_activation enable row level security;
revoke all on public.ech_payroll_hours_activation from public,anon,authenticated,service_role;
create table public.ech_payroll_hours (
 id uuid primary key default gen_random_uuid(),
 visit_id uuid not null unique references public.ech_schedule_visits(id),
 worker_id uuid not null references public.ech_schedule_workers(id),
 version bigint not null default 1 check (version between 1 and 9007199254740991),
 status text not null check (status in ('submitted','returned','approved')),
 actual_start timestamptz(0) not null,
 actual_end timestamptz(0) not null,
 break_minutes integer not null check (break_minutes >= 0),
 approved_minutes integer check (approved_minutes >= 0),
 submitted_at timestamptz(3) not null,
 events jsonb not null default '[]'::jsonb,
 check (actual_end > actual_start and actual_end - actual_start <= interval '24 hours'),
 check (break_minutes < extract(epoch from actual_end - actual_start)/60),
 check ((status='approved') = (approved_minutes is not null)),
 check (approved_minutes is null or approved_minutes <= extract(epoch from actual_end - actual_start)/60 - break_minutes)
);
create index ech_payroll_hours_period on public.ech_payroll_hours(actual_start, id);
alter table public.ech_payroll_hours enable row level security;
revoke all on public.ech_payroll_hours from public, anon, authenticated, service_role;

create function public.ech_payroll_hours_command(p_action text, p_payload jsonb, p_role text, p_membership_revision bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
 actor uuid := auth.uid(); claim text := auth.jwt()->>'session_id'; access text;
 v public.ech_schedule_visits; h public.ech_payroll_hours;
 observed timestamptz(3) := clock_timestamp();
 operation uuid; target uuid; expected bigint; started timestamptz; ended timestamptz;
 breaks integer; payable integer; decision text; reason text; worker uuid;
 result jsonb;
begin
 if not exists(select 1 from public.ech_payroll_hours_activation a where a.singleton and a.enabled)
   then raise sqlstate 'PT403' using message='Payroll hours are not activated'; end if;
 if actor is null or claim is null or claim !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
 perform pg_advisory_xact_lock(617243902117::bigint);
 perform 1 from auth.sessions s where s.id=claim::uuid and s.user_id=actor
   and (s.not_after is null or s.not_after>observed) for share;
 if not found or not exists (select 1 from public.ech_sessions s where s.session_id=claim::uuid
   and s.user_id=actor and s.revoked_at is null and s.expires_at>observed
   and s.created_at+interval '7 days'>observed) then raise sqlstate 'PT403'; end if;
 access:=public.ech_schedule_lock_access(actor,null);
 if access is null or public.ech_session_active() is not true or not exists (
   select 1 from public.ech_memberships m where m.user_id=actor and m.active
   and m.operational_role=p_role and m.revision=p_membership_revision
 ) then raise sqlstate 'PT403'; end if;
 if p_action='list' then
   if p_payload is null or jsonb_typeof(p_payload)<>'object' or
     (select count(*) from jsonb_object_keys(p_payload))<>2 or
     not (p_payload ? 'from' and p_payload ? 'to') then raise sqlstate 'PT400'; end if;
   begin started:=(p_payload->>'from')::timestamptz; ended:=(p_payload->>'to')::timestamptz;
   exception when others then raise sqlstate 'PT400'; end;
   if started is null or ended is null or started>=ended or ended-started>interval '32 days' then raise sqlstate 'PT400'; end if;
   if (select count(*) from public.ech_payroll_hours e where e.actual_start>=started and e.actual_end<=ended
       and (access='manager' or exists(select 1 from public.ech_schedule_workers w
         where w.id=e.worker_id and w.user_id=actor and public.ech_schedule_lock_access(actor,w.id)='staff'))) > 500
     then raise sqlstate 'PT413'; end if;
   select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'visitId',e.visit_id,'staffId',w.user_id,
     'workerName',w.name,'version',e.version,'status',e.status,
     'actualStart',to_char(e.actual_start at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'actualEnd',to_char(e.actual_end at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'unpaidBreakMinutes',e.break_minutes,'approvedPayableMinutes',e.approved_minutes,
     'submittedAt',to_char(e.submitted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'events',e.events) order by e.actual_start,e.id),'[]'::jsonb) into result
   from public.ech_payroll_hours e join public.ech_schedule_workers w on w.id=e.worker_id
   where e.actual_start>=started and e.actual_end<=ended
     and (access='manager' or (w.user_id=actor and public.ech_schedule_lock_access(actor,w.id)='staff'));
   return jsonb_build_object('schema',1,'entries',result,'billedMinutes',null,
     'amountOwed',null,'amountStatus','confirmed_ech_pay_rules_missing');
 end if;
 if p_action not in ('submit','approve','return') or p_payload is null or jsonb_typeof(p_payload)<>'object'
   then raise sqlstate 'PT400'; end if;
 begin
   target:=(p_payload->>'visitId')::uuid; operation:=(p_payload->>'operationId')::uuid;
   expected:=(p_payload->>'expectedVersion')::bigint;
 exception when others then raise sqlstate 'PT400'; end;
 if target is null or operation is null or expected is null or expected<0 or expected>9007199254740990
   then raise sqlstate 'PT400'; end if;
 select * into v from public.ech_schedule_visits s where s.id=target for share;
 if not found or v.worker_id is null or v.status='Cancelled' then raise sqlstate 'PT403'; end if;
 select * into h from public.ech_payroll_hours e where e.visit_id=target for update;
 if p_action='submit' then
   if access<>'staff' or public.ech_schedule_lock_access(actor,v.worker_id) is distinct from 'staff'
     or v.status not in ('Confirmed','In progress','Completed') or v.starts_at>observed
     then raise sqlstate 'PT403'; end if;
   if (h.id is null and expected<>0) or (h.id is not null and (h.version<>expected or h.status<>'returned'))
     then raise sqlstate 'PT409'; end if;
   if (select count(*) from jsonb_object_keys(p_payload))<>(case when h.id is null then 6 else 7 end) or
     not (p_payload ?& array['visitId','operationId','expectedVersion','actualStart','actualEnd','unpaidBreakMinutes'])
     then raise sqlstate 'PT400'; end if;
   if h.id is not null then
     reason:=p_payload->>'reason';
     if reason is null or length(btrim(reason))<1 or length(reason)>500 or reason ~ '[[:cntrl:]]'
       then raise sqlstate 'PT400'; end if;
   end if;
   begin
     started:=(p_payload->>'actualStart')::timestamptz; ended:=(p_payload->>'actualEnd')::timestamptz;
     breaks:=(p_payload->>'unpaidBreakMinutes')::integer;
   exception when others then raise sqlstate 'PT400'; end;
   if started is null or ended is null or breaks is null or started>observed or ended>observed
      or started>=ended or ended-started>interval '24 hours' or
      extract(second from started)<>0 or extract(second from ended)<>0 or
      breaks<0 or breaks>=extract(epoch from ended-started)/60 then raise sqlstate 'PT400'; end if;
   if h.id is null then
     insert into public.ech_payroll_hours(visit_id,worker_id,status,actual_start,actual_end,break_minutes,submitted_at,events)
       values(target,v.worker_id,'submitted',started,ended,breaks,observed,
         jsonb_build_array(jsonb_build_object('kind','submit','version',1,'actorId',actor,'operationId',operation,'at',observed,
           'actualStart',started,'actualEnd',ended,'unpaidBreakMinutes',breaks))) returning * into h;
   else
     if h.worker_id<>v.worker_id then raise sqlstate 'PT409'; end if;
     update public.ech_payroll_hours e set version=h.version+1,status='submitted',actual_start=started,
       actual_end=ended,break_minutes=breaks,approved_minutes=null,submitted_at=observed,
       events=e.events||jsonb_build_array(jsonb_build_object('kind','submit','version',h.version+1,
         'actorId',actor,'operationId',operation,'at',observed,'actualStart',started,'actualEnd',ended,
         'unpaidBreakMinutes',breaks,'reason',reason)) where e.id=h.id returning * into h;
   end if;
 else
   if access<>'manager' or actor=(select w.user_id from public.ech_schedule_workers w where w.id=v.worker_id)
      then raise sqlstate 'PT403'; end if;
   if h.id is null or h.worker_id<>v.worker_id or h.version<>expected or h.status<>'submitted' then raise sqlstate 'PT409'; end if;
   if p_action='approve' then
     if (select count(*) from jsonb_object_keys(p_payload))<>4 or
       not (p_payload ?& array['visitId','operationId','expectedVersion','approvedPayableMinutes']) then raise sqlstate 'PT400'; end if;
     begin payable:=(p_payload->>'approvedPayableMinutes')::integer; exception when others then raise sqlstate 'PT400'; end;
     if payable is null or payable<0 or payable>extract(epoch from h.actual_end-h.actual_start)/60-h.break_minutes
       then raise sqlstate 'PT400'; end if;
   else
     if (select count(*) from jsonb_object_keys(p_payload))<>4 or
       not (p_payload ?& array['visitId','operationId','expectedVersion','reason']) then raise sqlstate 'PT400'; end if;
     reason:=p_payload->>'reason';
     if reason is null or length(btrim(reason))<1 or length(reason)>500 or reason ~ '[[:cntrl:]]'
       then raise sqlstate 'PT400'; end if;
   end if;
   update public.ech_payroll_hours e set status=case when p_action='approve' then 'approved' else 'returned' end,
     approved_minutes=payable,events=e.events||jsonb_build_array(jsonb_build_object('kind',p_action,
       'version',h.version,'actorId',actor,'operationId',operation,'at',observed,'reason',reason,
       'approvedPayableMinutes',payable))
     where e.id=h.id returning * into h;
 end if;
 return jsonb_build_object('schema',1,'visitId',target,'version',h.version,'status',h.status,
   'operationId',operation,'recordedAt',to_char(observed at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end; $$;
revoke all on function public.ech_payroll_hours_command(text,jsonb,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.ech_payroll_hours_command(text,jsonb,text,bigint) to authenticated;
commit;
