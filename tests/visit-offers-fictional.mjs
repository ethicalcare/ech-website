// Disposable socket-only fictional PostgreSQL; no supplied DB or credentials.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {schemaManifest} from './operations-final-schema-plan.js';
// The shared candidate's migrations are intentionally ahead of the parent's
// manifest during parallel work; use its ordered paths and the live SQL.
const sources=owner=>{
 const entries=schemaManifest.migrations.map(entry=>{
  const source=readFileSync(entry.file,'utf8');
  return {...entry,sql:source};
 });
 const admin=entries.find(s=>s.file.endsWith('20261022_application_admin.sql'));
 const match=admin.sql.match(/where id='([0-9a-f-]{36})'::uuid and lower\(email\)='([^']+)'/u);
 assert.ok(match);assert.notEqual(owner,match[1]);
 return entries.map(s=>({...s,sql:s.sql.replaceAll(match[1],owner).replaceAll(match[2],'owner@example.invalid')}));
};
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')));
env.LC_ALL='C';
const bin=cmd=>`/opt/homebrew/opt/postgresql@18/bin/${cmd}`;
function run(cmd,args,input){const result=spawnSync(bin(cmd),args,{input,encoding:'utf8',env,timeout:120000,maxBuffer:8*1024*1024});assert.ifError(result.error);assert.equal(result.status,0,result.stderr);return result.stdout.trim();}
for(const command of ['initdb','pg_ctl','psql'])run(command,['--version']);
const root=mkdtempSync(join(process.env.TMPDIR||'/tmp','ech-offers-fictional-')),data=join(root,'data');
const args=['-XqAt','-h',root,'-p','5432','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const sql=text=>run('psql',args,`set statement_timeout='15s';\n${text}`);
function rejected(text,pattern){const p=spawnSync(bin('psql'),args,{input:text,encoding:'utf8',env,timeout:20000});assert.notEqual(p.status,0,'unexpected success');assert.match(p.stderr,pattern);}
const owner=randomUUID(),staff=randomUUID(),staff2=randomUUID(),worker=randomUUID(),worker2=randomUUID(),client=randomUUID(),visit=randomUUID(),managerVisit=randomUUID(),committed=randomUUID(),grandfathered=randomUUID(),legacyCreate=randomUUID(),ownerSession=randomUUID(),staffSession=randomUUID(),staffSession2=randomUUID();
const jwt=(actor,session)=>`set request.jwt.claims='{"sub":"${actor}","session_id":"${session}","exp":4102444800}';`;
const context=(actor,session)=>`set role authenticated;${jwt(actor,session)}`;
const envelope=(actor,op,revision,command)=>({schema:2,operationId:op,expectedRevision:revision,expectedRole:actor===owner?'owner':'staff',membershipRevision:1,command});
const offer=(actor,session,payload)=>`${context(actor,session)} select public.ech_operations_visit_offer('${JSON.stringify(payload)}'::jsonb);`;
const state=()=>sql(`select status||':'||revision||':'||coalesce(worker_id::text,'none') from public.ech_schedule_visits where id='${visit}'`);
let started=false;
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
 run('pg_ctl',['-D',data,'-l',join(root,'server.log'),'-o',`-k '${root}' -p 5432 -c listen_addresses=''`,'-w','start']);started=true;
 assert.equal(sql('show data_directory'),data);assert.equal(sql('show listen_addresses'),'');
 sql(`create role anon;create role authenticated;create role supabase_auth_admin;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean default false);
 create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz,created_at timestamptz not null default now());create table auth.identities(user_id uuid,provider text,identity_data jsonb);
 grant usage on schema auth,public to anon,authenticated,service_role;
 create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
 create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 insert into auth.users(id,email,email_confirmed_at) values('${owner}','owner@example.invalid',now());`);
 for(const source of sources(owner))sql(source.sql);
 if(!sources(owner).some(s=>s.file.endsWith('20261203000300_visit_offers.sql')))
   sql(readFileSync('migrations/20261203000300_visit_offers.sql','utf8'));
 sql(`grant execute on function public.ech_operations_visit_commit(jsonb),public.ech_operations_creation_draft(text,text,bigint,jsonb) to authenticated;
 insert into auth.users(id,email,email_confirmed_at) values('${staff}','worker@example.invalid',now()),('${staff2}','second@example.invalid',now());
 insert into public.ech_memberships(user_id,display_name,operational_role,active) values('${staff}','Fictional worker','staff',true),('${staff2}','Second fictional worker','staff',true);
 insert into auth.sessions(id,user_id,not_after) values('${ownerSession}','${owner}',now()+interval '2 days'),('${staffSession}','${staff}',now()+interval '2 days'),('${staffSession2}','${staff2}',now()+interval '2 days');
 insert into public.ech_sessions(session_id,user_id,expires_at) values('${ownerSession}','${owner}',now()+interval '2 days'),('${staffSession}','${staff}',now()+interval '2 days'),('${staffSession2}','${staff2}',now()+interval '2 days');
 insert into public.ech_schedule_workers(id,name,user_id) values('${worker}','Fictional worker','${staff}'),('${worker2}','Second fictional worker','${staff2}');
 insert into public.ech_operations_grants(user_id,membership_revision,access_level,active)
 select user_id,revision,'manager',true from public.ech_memberships where user_id='${owner}';
 insert into public.ech_operations_grants(user_id,membership_revision,access_level,worker_id,active)
 select user_id,revision,'staff',case when user_id='${staff}' then '${worker}'::uuid else '${worker2}'::uuid end,true
 from public.ech_memberships where user_id in ('${staff}','${staff2}');
 insert into public.ech_schedule_clients(id,name) values('${client}','Fictional client');
 insert into public.ech_schedule_service_instructions(client_id,version,saved_at,saved_by,evidence_ref) values('${client}',1,now(),'${owner}','fictional plan');
 insert into public.ech_schedule_client_readiness(client_id,service,area,confirmed_by,confirmed_at,instructions_version) values('${client}','Home support','Fictional area','${owner}',now(),1);
 insert into public.ech_schedule_service_rules(service,min_minutes,max_minutes,travel_buffer_minutes,required_credentials,review_ref) values('Home support',15,1440,0,array[]::text[],'fictional rules');
 insert into public.ech_schedule_worker_qualifications(worker_id,service,review_ref) values('${worker}','Home support','fictional review'),('${worker2}','Home support','fictional review');
 insert into public.ech_schedule_worker_availability(worker_id,starts_at,ends_at) values('${worker}','2027-01-01 00:00+00','2027-01-05 00:00+00'),('${worker2}','2027-01-01 00:00+00','2027-01-05 00:00+00');
 insert into public.ech_schedule_visits(id,client_id,service,starts_at,ends_at,status) values('${visit}','${client}','Home support','2027-01-02 18:00+00','2027-01-02 19:00+00','Open');
 -- Historical confirmed visit predates the offer migration (replica fixture
 -- bypasses only the new row trigger, never an authenticated API command).
 set session_replication_role=replica;
 insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${committed}','${client}','${worker}','Home support','2027-01-03 18:00+00','2027-01-03 19:00+00','Confirmed');
 insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${grandfathered}','${client}','${worker2}','Home support','2027-01-04 20:00+00','2027-01-04 21:00+00','Assigned');
 set session_replication_role=origin;`);
 assert.equal(sql(`select has_table_privilege('authenticated','public.ech_schedule_offer_permits','insert')`),'f');
 assert.equal(sql(`select has_table_privilege('authenticated','public.ech_schedule_offer_permits','select')`),'f');
 rejected(`${context(owner,ownerSession)} insert into public.ech_schedule_offer_permits values(1,'${visit}','${worker}',2)`,/permission denied/);
 rejected(`${context(owner,ownerSession)} insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${legacyCreate}','${client}','${worker}','Home support','2027-01-02 20:00+00','2027-01-02 21:00+00','Assigned')`,/permission denied/);
 rejected(`insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${legacyCreate}','${client}','${worker}','Home support','2027-01-02 20:00+00','2027-01-02 21:00+00','Assigned')`,/PT409.*New staffing requires an offer/s);
 rejected(`select set_config('ech.offer_permit','true',false); update public.ech_schedule_visits set worker_id='${worker}',status='Assigned',revision=2 where id='${visit}'`,/PT409.*New staffing requires an offer/s);
 const legacy=(actor,session,payload)=>`${context(actor,session)} select public.ech_operations_visit_commit('${JSON.stringify(payload)}'::jsonb);`;
 const source=JSON.parse(sql(`select public.ech_schedule_creation_source('${client}','Home support')`));
 const createEnvelope=envelope(owner,randomUUID(),0,{type:'create',visitId:legacyCreate,clientId:client,workerId:worker,service:'Home support',start:'2027-01-02T20:00:00.000Z',end:'2027-01-02T21:00:00.000Z',source});
 const draft=(action,payload)=>`${context(owner,ownerSession)} select public.ech_operations_creation_draft('${action}','owner',1,'${JSON.stringify(payload)}'::jsonb);`;
 sql(draft('reserve',createEnvelope));
 rejected(legacy(owner,ownerSession,createEnvelope),/PT409.*New staffing requires an offer/s);
 sql(draft('cancel',createEnvelope));
 assert.equal(sql(`select count(*) from public.ech_schedule_visits where id='${legacyCreate}'`),'0');
 rejected(legacy(owner,ownerSession,envelope(owner,randomUUID(),1,{type:'assign',visitId:visit,workerId:worker,reason:'Fictional assignment'})),/PT409.*New staffing requires an offer/s);
 assert.equal(state(),'Open:1:none');
 const legacyConfirm=envelope(staff2,randomUUID(),1,{type:'confirm',visitId:grandfathered});
 assert.equal(JSON.parse(sql(legacy(staff2,staffSession2,legacyConfirm))).visit.status,'Confirmed');
 const audited=op=>JSON.parse(sql(`select json_build_object('previous',previous_visit,'next',next_visit) from public.ech_schedule_events where operation_id='${op}'`));
 assert.equal(audited(legacyConfirm.operationId).previous.status,'Assigned');
 assert.equal(audited(legacyConfirm.operationId).next.status,'Confirmed');
 assert.equal(sql(`select has_table_privilege('authenticated','public.ech_schedule_visit_offers','select')`),'f');
 assert.equal(sql(`select has_function_privilege('authenticated','public.ech_operations_visit_offer(jsonb)','execute')`),'t');
 const deadline='2027-01-01T00:00:00Z';
 const first=envelope(owner,randomUUID(),1,{type:'offer',visitId:visit,workerId:worker,deadline});
 const firstResult=sql(offer(owner,ownerSession,first));assert.equal(JSON.parse(firstResult).visit.status,'Assigned');
 assert.deepEqual(audited(first.operationId),{previous:{id:visit,clientId:client,workerId:null,service:'Home support',start:'2027-01-02T18:00:00.000Z',end:'2027-01-02T19:00:00.000Z',status:'Open',revision:1},next:JSON.parse(firstResult).visit});
 assert.equal(sql(`select count(*) from public.ech_schedule_offer_permits`),'0');
 assert.equal(sql(offer(owner,ownerSession,first)),firstResult);
 assert.equal(state(),`Assigned:2:${worker}`);
 const scopedRead=(actor,session)=>JSON.parse(sql(`${context(actor,session)} select public.ech_operations_visit_offer_read('${visit}',1)`));
 assert.deepEqual(Object.keys(scopedRead(owner,ownerSession)).sort(),['offer','visitId']);
 assert.equal(scopedRead(staff,staffSession).offer.id,first.operationId);
 assert.equal(scopedRead(staff,staffSession).offer.workerId,worker);
 rejected(`${context(staff2,staffSession2)} select public.ech_operations_visit_offer_read('${visit}',1)`,/PT403/);
 rejected(`${context(staff,staffSession)} select public.ech_operations_visit_offer_read('${visit}',2)`,/PT403/);
 rejected(offer(staff2,staffSession2,envelope(staff2,randomUUID(),2,{type:'accept_offer',visitId:visit,offerId:first.operationId})),/PT403/);
 rejected(`${context(staff,staffSession)} select public.ech_operations_visit_commit('${JSON.stringify(envelope(staff,randomUUID(),2,{type:'confirm',visitId:visit}))}'::jsonb);`,/PT409/);
 assert.equal(state(),`Assigned:2:${worker}`);
 rejected(offer(owner,ownerSession,envelope(owner,randomUUID(),2,{type:'offer',visitId:visit,workerId:worker2,deadline:'2020-01-01T00:00:00Z'})),/PT409/);
 const second=envelope(owner,randomUUID(),2,{type:'offer',visitId:visit,workerId:worker2,deadline});
 sql(offer(owner,ownerSession,second));assert.equal(state(),`Assigned:3:${worker2}`);
 assert.deepEqual([audited(second.operationId).previous.workerId,audited(second.operationId).previous.revision,audited(second.operationId).next.workerId,audited(second.operationId).next.revision],[worker,2,worker2,3]);
 assert.equal(sql(`select count(*) from public.ech_schedule_offer_permits`),'0');
 rejected(legacy(owner,ownerSession,envelope(owner,randomUUID(),2,{type:'assign',visitId:grandfathered,workerId:worker,reason:'Fictional reassignment'})),/PT409.*New staffing requires an offer/s);
 assert.equal(sql(`select status from public.ech_schedule_visit_offers where id='${first.operationId}'`),'replaced');
 // Same-worker re-offer still needs dispatch validation despite unchanged
 // worker/status (the visit UPDATE trigger deliberately skips that case).
 sql(`delete from public.ech_schedule_worker_qualifications where worker_id='${worker2}'`);
 rejected(offer(owner,ownerSession,envelope(owner,randomUUID(),3,{type:'offer',visitId:visit,workerId:worker2,deadline})),/PT409.*Reviewed worker qualification/s);
 assert.equal(state(),`Assigned:3:${worker2}`);
 assert.equal(sql(`select count(*) from public.ech_schedule_visit_offers where visit_id='${visit}' and status='pending'`),'1');
 sql(`insert into public.ech_schedule_worker_qualifications(worker_id,service,review_ref) values('${worker2}','Home support','fictional review')`);
 rejected(offer(staff,staffSession,envelope(staff,randomUUID(),3,{type:'accept_offer',visitId:visit,offerId:first.operationId})),/PT403|PT409/);
 const decline=envelope(staff2,randomUUID(),3,{type:'decline_offer',visitId:visit,offerId:second.operationId});
 sql(offer(staff2,staffSession2,decline));assert.equal(state(),'Open:4:none');
 assert.equal(sql(offer(staff2,staffSession2,decline)),sql(offer(staff2,staffSession2,decline)));
 rejected(offer(staff2,staffSession2,envelope(staff2,randomUUID(),4,{type:'accept_offer',visitId:visit,offerId:second.operationId})),/PT403|PT409/);
 const third=envelope(owner,randomUUID(),4,{type:'offer',visitId:visit,workerId:worker,deadline});sql(offer(owner,ownerSession,third));
 rejected(offer(owner,ownerSession,envelope(owner,randomUUID(),5,{type:'expire_offer',visitId:visit,offerId:third.operationId})),/PT409/);
 // Move the fictional deadline backwards to exercise the clock-based expiry path.
 sql(`update public.ech_schedule_visit_offers set deadline=clock_timestamp()-interval '1 second' where id='${third.operationId}'`);
 rejected(offer(staff,staffSession,envelope(staff,randomUUID(),5,{type:'accept_offer',visitId:visit,offerId:third.operationId})),/PT409/);
 sql(offer(owner,ownerSession,envelope(owner,randomUUID(),5,{type:'expire_offer',visitId:visit,offerId:third.operationId})));
 assert.equal(state(),'Open:6:none');
 const fourth=envelope(owner,randomUUID(),6,{type:'offer',visitId:visit,workerId:worker,deadline});sql(offer(owner,ownerSession,fourth));
 const accepted=envelope(staff,randomUUID(),7,{type:'accept_offer',visitId:visit,offerId:fourth.operationId});sql(offer(staff,staffSession,accepted));
 assert.equal(state(),`Confirmed:8:${worker}`);
 rejected(offer(owner,ownerSession,envelope(owner,randomUUID(),8,{type:'offer',visitId:visit,workerId:worker2,deadline})),/PT409/);
 assert.equal(sql(`select status||':'||worker_id from public.ech_schedule_visits where id='${committed}'`),`Confirmed:${worker}`);
 assert.equal(scopedRead(owner,ownerSession).offer,null);
 // Withdrawal reopens a pending assignment; urgent cancellation closes it.
 // Neither path can edit an already committed visit, and both retain history.
 sql(`insert into public.ech_schedule_visits(id,client_id,service,starts_at,ends_at,status)
 values('${managerVisit}','${client}','Home support','2027-01-04 18:00+00','2027-01-04 19:00+00','Open')`);
 const managerState=()=>sql(`select status||':'||revision||':'||coalesce(worker_id::text,'none') from public.ech_schedule_visits where id='${managerVisit}'`);
 const pending=envelope(owner,randomUUID(),1,{type:'offer',visitId:managerVisit,workerId:worker2,deadline});
 sql(offer(owner,ownerSession,pending));
 const withdrawn=envelope(owner,randomUUID(),2,{type:'withdraw_offer',visitId:managerVisit,offerId:pending.operationId});
 rejected(offer(staff2,staffSession2,envelope(staff2,randomUUID(),2,withdrawn.command)),/PT403/);
 rejected(`${context(owner,ownerSession)} select public.ech_operations_visit_commit('${JSON.stringify(envelope(owner,randomUUID(),2,{type:'cancel',visitId:managerVisit,reason:'Urgent cancellation'}))}'::jsonb);`,/PT409/);
 assert.equal(managerState(),`Assigned:2:${worker2}`);
 const withdrawResult=sql(offer(owner,ownerSession,withdrawn));
 assert.equal(JSON.parse(withdrawResult).visit.status,'Open');
 assert.equal(sql(offer(owner,ownerSession,withdrawn)),withdrawResult);
 rejected(offer(owner,ownerSession,{...withdrawn,command:{...withdrawn.command,offerId:randomUUID()}}),/PT409/);
 rejected(offer(owner,ownerSession,envelope(owner,randomUUID(),2,withdrawn.command)),/PT409/);
 assert.equal(managerState(),'Open:3:none');
 assert.equal(sql(`select status||':'||(resolved_at is not null) from public.ech_schedule_visit_offers where id='${pending.operationId}'`),'withdrawn:true');
 assert.equal(sql(`select action from public.ech_schedule_events where operation_id='${withdrawn.operationId}'`),'withdraw_offer');
 const again=envelope(owner,randomUUID(),3,{type:'offer',visitId:managerVisit,workerId:worker2,deadline});
 sql(offer(owner,ownerSession,again));
 // A manager can cancel even after the offer deadline, rather than being
 // blocked by the staff acceptance/decline clock rule.
 sql(`update public.ech_schedule_visit_offers set deadline=clock_timestamp()-interval '1 second' where id='${again.operationId}'`);
 const cancelled=envelope(owner,randomUUID(),4,{type:'cancel_offer',visitId:managerVisit,offerId:again.operationId});
 rejected(offer(staff2,staffSession2,envelope(staff2,randomUUID(),4,cancelled.command)),/PT403/);
 const cancelResult=sql(offer(owner,ownerSession,cancelled));
 assert.equal(JSON.parse(cancelResult).visit.status,'Cancelled');
 assert.equal(sql(offer(owner,ownerSession,cancelled)),cancelResult);
 assert.equal(managerState(),'Cancelled:5:none');
 assert.equal(sql(`select status||':'||(resolved_at is not null) from public.ech_schedule_visit_offers where id='${again.operationId}'`),'cancelled:true');
 assert.equal(sql(`select action from public.ech_schedule_events where operation_id='${cancelled.operationId}'`),'cancel_offer');
 rejected(offer(owner,ownerSession,envelope(owner,randomUUID(),5,cancelled.command)),/PT409/);
 rejected(offer(owner,ownerSession,envelope(owner,randomUUID(),5,{type:'offer',visitId:managerVisit,workerId:worker2,deadline})),/PT409/);
 assert.equal(sql(`select status||':'||worker_id from public.ech_schedule_visits where id='${committed}'`),`Confirmed:${worker}`);
 console.log('PASS legacy staffing boundary, grandfathered confirmation, exact offer audit, permit isolation, offer lifecycle and replay');
}finally{if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});}
