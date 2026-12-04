// Socket-only disposable fictional PostgreSQL; no external database access.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fictionalSources} from './operations-final-schema-plan.js';
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')));
env.LC_ALL='C';
const bin=cmd=>`/opt/homebrew/opt/postgresql@18/bin/${cmd}`;
function run(cmd,args,input){const p=spawnSync(bin(cmd),args,{input,encoding:'utf8',env,timeout:120000,maxBuffer:8*1024*1024});assert.ifError(p.error);assert.equal(p.status,0,p.stderr);return p.stdout.trim();}
for(const command of ['initdb','pg_ctl','psql'])run(command,['--version']);
const root=mkdtempSync(join(tmpdir(),'ech-future-')),data=join(root,'data');
const args=['-XqAt','-h',root,'-p','5432','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'];
const sql=q=>run('psql',args,`set statement_timeout='15s';\n${q}`);
function rejected(q,pattern){const p=spawnSync(bin('psql'),args,{input:q,encoding:'utf8',env,timeout:30000});assert.notEqual(p.status,0,'unexpected success');assert.match(p.stderr,pattern);}
const owner=randomUUID(),staff=randomUUID(),stranger=randomUUID(),worker=randomUUID(),client=randomUUID(),visit=randomUUID(),session=randomUUID(),staffSession=randomUUID(),strangerSession=randomUUID();
const jwt=(actor,s)=>`set request.jwt.claims='{"sub":"${actor}","session_id":"${s}","exp":4102444800}';`;
const context=(actor,s)=>`set role authenticated;${jwt(actor,s)}`;
const ownerCtx=context(owner,session),staffCtx=context(staff,staffSession),strangerCtx=context(stranger,strangerSession);
const read=ctx=>JSON.parse(sql(`${ctx} select public.ech_staff_future_availability_read('${staff}')`));
const save=(ctx,version,type,windows)=>`${ctx} select public.ech_staff_future_availability_save('${staff}',${version},'${type}','${JSON.stringify(windows)}'::jsonb)`;
const unavailable={start:'2027-01-02T18:00:00.000Z',end:'2027-01-02T20:00:00.000Z',kind:'unavailable'};
function sessionProcess(){
 const child=spawn(bin('psql'),args,{env,stdio:['pipe','pipe','pipe']});
 let output='',errors='';child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{errors+=chunk;});
 const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',(code,signal)=>resolve({code,signal,output,errors}));});
 return {child,done,send:q=>child.stdin.write(`${q}\n`),output:()=>output};
}
async function until(predicate,label){
 for(let attempt=0;attempt<100;attempt++){
   if(predicate())return;
   await new Promise(resolve=>setTimeout(resolve,30));
 }
 assert.fail(`Timed out waiting for ${label}`);
}
async function waitForAdvisoryWaiter(){
 await until(()=>Number(sql("select count(*) from pg_locks where locktype='advisory' and not granted"))>0,'advisory waiter');
}
// A superuser-only fictional permit models the offer RPC's dispatch transition;
// ordinary SQL callers have no INSERT grant on the private permit table.
const visitInsert=(id,start,end)=>`do $fixture$ begin
 insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${id}','${client}',null,'Home support','${start}','${end}','Open');
 insert into public.ech_schedule_offer_permits(transaction_id,visit_id,worker_id,revision) values(txid_current(),'${id}','${worker}',2);
 update public.ech_schedule_visits set worker_id='${worker}',status='Assigned',revision=2 where id='${id}';
 end $fixture$;`;
let started=false,stopped=false;
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
 run('pg_ctl',['-D',data,'-l',join(root,'server.log'),'-o',`-k '${root}' -p 5432 -c listen_addresses=''`,'-w','start']);started=true;
 assert.equal(sql('show listen_addresses'),'');assert.equal(sql('show data_directory'),data);
 sql(`create role anon;create role authenticated;create role supabase_auth_admin;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean default false);
 create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz,created_at timestamptz not null default now());create table auth.identities(user_id uuid,provider text,identity_data jsonb);
 grant usage on schema auth,public to anon,authenticated,service_role;
 create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
 create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 insert into auth.users(id,email,email_confirmed_at) values('${owner}','owner@example.invalid',now());`);
 const sources=fictionalSources(owner);
 for(const source of sources)sql(source.sql);
 if(!sources.some(s=>s.file.endsWith('20261203000200_staff_profile_schedule_vacation.sql')))
   sql(readFileSync('migrations/20261203000200_staff_profile_schedule_vacation.sql','utf8'));
 if(!sources.some(s=>s.file.endsWith('20261203000400_staff_future_availability.sql')))
   sql(readFileSync('migrations/20261203000400_staff_future_availability.sql','utf8'));
 sql(`insert into auth.users(id,email,email_confirmed_at) values('${staff}','worker@example.invalid',now()),('${stranger}','stranger@example.invalid',now());
 insert into public.ech_memberships(user_id,display_name,operational_role,active) values('${staff}','Fictional staff','staff',true),('${stranger}','Unrelated staff','staff',true);
 insert into auth.sessions(id,user_id,not_after) values('${session}','${owner}',now()+interval '2 days'),('${staffSession}','${staff}',now()+interval '2 days'),('${strangerSession}','${stranger}',now()+interval '2 days');
 insert into public.ech_sessions(session_id,user_id,expires_at) values('${session}','${owner}',now()+interval '2 days'),('${staffSession}','${staff}',now()+interval '2 days'),('${strangerSession}','${stranger}',now()+interval '2 days');
 insert into public.ech_schedule_workers(id,name,user_id) values('${worker}','Fictional worker','${staff}');
 insert into public.ech_operations_grants(user_id,membership_revision,access_level,worker_id,active)
 select '${staff}',revision,'staff','${worker}',true from public.ech_memberships where user_id='${staff}';
 insert into public.ech_schedule_clients(id,name) values('${client}','Fictional client');
 insert into public.ech_schedule_service_instructions(client_id,version,saved_at,saved_by,evidence_ref) values('${client}',1,now(),'${owner}','fictional plan');
 insert into public.ech_schedule_client_readiness(client_id,service,area,confirmed_by,confirmed_at,instructions_version) values('${client}','Home support','Fictional area','${owner}',now(),1);
 insert into public.ech_schedule_service_rules(service,min_minutes,max_minutes,travel_buffer_minutes,required_credentials,review_ref) values('Home support',15,1440,0,array[]::text[],'fictional rules');
 insert into public.ech_schedule_worker_qualifications(worker_id,service,review_ref) values('${worker}','Home support','fictional review');
 insert into public.ech_schedule_worker_availability(worker_id,starts_at,ends_at) values('${worker}','2027-01-01 00:00+00','2027-01-05 00:00+00');`);
 sql(`${ownerCtx} select public.ech_staff_profile_store_write('${staff}',0,'initialized',null)`);
 assert.deepEqual(read(ownerCtx),{version:0,employmentType:'unclassified',windows:[],conflicts:[]});
 assert.deepEqual(read(staffCtx),{version:0,employmentType:'unclassified',windows:[],conflicts:null});
 rejected(save(staffCtx,0,'full_time',[unavailable]),/PT403/);
 sql(save(staffCtx,0,'unclassified',[unavailable]));
 assert.equal(read(staffCtx).version,1);
 assert.equal(read(staffCtx).windows.length,1);
 rejected(save(staffCtx,1,'casual',[]),/PT403/);
 sql(save(staffCtx,1,'unclassified',[]));
 assert.equal(read(staffCtx).version,2);
 rejected(`${strangerCtx} select public.ech_staff_future_availability_read('${staff}')`,/PT403/);
 assert.equal(sql(`select has_table_privilege('authenticated','public.ech_staff_future_availability','select')`),'f');
 console.log('PASS unclassified default, scoped read/write and closed table ACL');
 sql(`set session_replication_role=replica;insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${visit}','${client}','${worker}','Home support','2027-01-02 18:30+00','2027-01-02 19:30+00','Confirmed');set session_replication_role=origin`);
 const committed=sql(`select status||':'||revision||':'||worker_id from public.ech_schedule_visits where id='${visit}'`);
 sql(save(ownerCtx,2,'unclassified',[unavailable]));
 let view=read(ownerCtx);
 assert.equal(view.version,3);assert.equal(view.employmentType,'unclassified');assert.equal(view.windows.length,1);
 assert.equal(view.conflicts.length,1);assert.equal(view.conflicts[0].visitId,visit);
 assert.equal(view.conflicts[0].reason,'unavailable_overlap');
 assert.equal(read(staffCtx).conflicts,null);
 assert.equal(sql(`select status||':'||revision||':'||worker_id from public.ech_schedule_visits where id='${visit}'`),committed);
 const deniedVisit=randomUUID();
 rejected(visitInsert(deniedVisit,'2027-01-02 19:45+00','2027-01-02 20:00+00'),/Visit conflicts with future unavailability/);
 assert.equal(sql(`select count(*) from public.ech_schedule_visits where id='${deniedVisit}'`),'0');
 console.log('PASS future unavailability reveals manager conflict without changing committed visit');
 rejected(save(ownerCtx,2,'casual',[]),/PT409/);
 rejected(save(ownerCtx,3,'full_time',[unavailable,{...unavailable,start:'2027-01-02T19:00:00.000Z'}]),/PT400/);
 rejected(save(ownerCtx,3,'full_time',[{...unavailable,start:'2027-01-02T18:00:00Z'}]),/PT400/);
 rejected(save(ownerCtx,3,'full_time',[{...unavailable,kind:'holiday'}]),/PT400/);
 assert.equal(read(ownerCtx).version,3);assert.equal(read(ownerCtx).employmentType,'unclassified');
 const available={...unavailable,start:'2027-01-02T20:00:00.000Z',end:'2027-01-02T21:00:00.000Z',kind:'available'};
 sql(save(ownerCtx,3,'part_time',[available,{...unavailable,start:'2027-01-03T18:00:00.000Z',end:'2027-01-03T20:00:00.000Z'}]));
 view=read(ownerCtx);assert.equal(view.employmentType,'part_time');assert.equal(view.version,4);assert.deepEqual(view.conflicts,[]);
 rejected(save(staffCtx,4,'casual',[]),/PT403/);
 sql(save(ownerCtx,4,'casual',[available]));
 assert.deepEqual(read(ownerCtx).conflicts.map(c=>({id:c.visitId,reason:c.reason})),[{id:visit,reason:'missing_available_coverage'}]);
 assert.equal(sql(`select status||':'||revision||':'||worker_id from public.ech_schedule_visits where id='${visit}'`),committed);
 rejected(visitInsert(deniedVisit,'2027-01-04 18:00+00','2027-01-04 19:00+00'),/Casual staff needs an available future window/);
 assert.equal(sql(`select status||':'||revision||':'||worker_id from public.ech_schedule_visits where id='${visit}'`),committed);
 console.log('PASS optimistic replacement, strict intervals and conflict resolution retain visit');
 const contested={...unavailable,start:'2027-01-02T20:00:00.000Z',end:'2027-01-02T21:00:00.000Z'};
 // Dispatch owns the lock first: save must wait, then retain the committed visit as a conflict.
 const firstVisit=randomUUID(),first=sessionProcess();
 first.send(`begin;${visitInsert(firstVisit,'2027-01-02 20:10+00','2027-01-02 20:40+00')} select 'DISPATCH_READY';`);
 await until(()=>first.output().includes('DISPATCH_READY'),'uncommitted dispatch');
 const waitingSave=sessionProcess();waitingSave.send(`${save(ownerCtx,5,'part_time',[contested])};`);waitingSave.child.stdin.end();
 await waitForAdvisoryWaiter();
 assert.equal(read(ownerCtx).version,5);
 first.send('commit;');first.child.stdin.end();
 assert.equal((await first.done).code,0);
 assert.equal((await waitingSave.done).code,0);
 assert.equal(read(ownerCtx).version,6);
 assert.ok(read(ownerCtx).conflicts.some(conflict=>conflict.visitId===firstVisit));
 assert.equal(sql(`select status from public.ech_schedule_visits where id='${firstVisit}'`),'Assigned');
 // Ordinary historical edits to an Assigned visit are not a new offer.
 sql(`update public.ech_schedule_visits set revision=revision+1 where id='${firstVisit}'`);
 assert.equal(sql(`select revision from public.ech_schedule_visits where id='${firstVisit}'`),'3');
 // Reoffer resolves a pending row before a same-worker, revision-only visit update.
 const priorOffer=randomUUID();
 rejected(`begin;
   insert into public.ech_schedule_visit_offers(id,visit_id,worker_id,offered_by,deadline,status)
     values('${priorOffer}','${firstVisit}','${worker}','${owner}','2027-01-02 19:00+00','pending');
   update public.ech_schedule_visit_offers set status='replaced',resolved_at=clock_timestamp() where id='${priorOffer}';
   update public.ech_schedule_visits set revision=revision+1 where id='${firstVisit}';commit;`,/Visit conflicts with future unavailability/);
 assert.equal(sql(`select revision from public.ech_schedule_visits where id='${firstVisit}'`),'3');
 assert.equal(sql(`select count(*) from public.ech_schedule_visit_offers where id='${priorOffer}'`),'0');
 // A previously committed Confirmed visit can still receive unrelated historical edits.
 sql(`update public.ech_schedule_visits set revision=revision+1 where id='${visit}'`);
 assert.equal(sql(`select status from public.ech_schedule_visits where id='${visit}'`),'Confirmed');
 // Save owns the lock first: dispatch must wait and validate against the new windows.
 sql(save(ownerCtx,6,'part_time',[]));
 const second=sessionProcess();second.send(`begin;${save(ownerCtx,7,'part_time',[contested])};select 'SAVE_READY';`);
 await until(()=>second.output().includes('SAVE_READY'),'uncommitted save');
 const secondVisit=randomUUID(),waitingDispatch=sessionProcess();
 waitingDispatch.send(visitInsert(secondVisit,'2027-01-02 20:15+00','2027-01-02 20:45+00'));
 waitingDispatch.child.stdin.end();
 await waitForAdvisoryWaiter();
 assert.equal(sql(`select count(*) from public.ech_schedule_visits where id='${secondVisit}'`),'0');
 second.send('commit;');second.child.stdin.end();
 assert.equal((await second.done).code,0);
 const blocked=await waitingDispatch.done;
 assert.notEqual(blocked.code,0);assert.match(blocked.errors,/Visit conflicts with future unavailability/);
 assert.equal(sql(`select count(*) from public.ech_schedule_visits where id='${secondVisit}'`),'0');
 assert.equal(read(ownerCtx).version,8);
 // Acceptance of a not-yet-committed offer must recheck intervening availability.
 rejected(`update public.ech_schedule_visits set status='Confirmed',revision=revision+1 where id='${firstVisit}'`,/Visit conflicts with future unavailability/);
 assert.equal(sql(`select status||':'||worker_id from public.ech_schedule_visits where id='${firstVisit}'`),`Assigned:${worker}`);
 assert.equal(sql(`select status from public.ech_schedule_visits where id='${visit}'`),'Confirmed');
 sql(save(ownerCtx,8,'part_time',[unavailable]));
 assert.equal(read(ownerCtx).conflicts.find(c=>c.visitId===visit).reason,'unavailable_overlap');
 rejected(`update public.ech_schedule_visits set status='Assigned',revision=revision+1 where id='${visit}'`,/Visit conflicts with future unavailability/);
 assert.equal(sql(`select status from public.ech_schedule_visits where id='${visit}'`),'Confirmed');
 // Starting an accepted visit is a status progression, not a new dispatch.
 sql(`update public.ech_schedule_visits set status='In progress',revision=revision+1 where id='${visit}'`);
 assert.equal(sql(`select status||':'||worker_id||':'||extract(epoch from starts_at)::bigint||':'||extract(epoch from ends_at)::bigint from public.ech_schedule_visits where id='${visit}'`),
   `In progress:${worker}:${Date.parse('2027-01-02T18:30:00Z')/1000}:${Date.parse('2027-01-02T19:30:00Z')/1000}`);
 assert.equal(read(ownerCtx).conflicts.find(c=>c.visitId===visit).reason,'unavailable_overlap');
 console.log('PASS accepted visit starts after availability change without moving assignee/time');
 console.log('PASS both advisory-lock interleavings, same-worker reoffer and committed visits');
}finally{
 if(started){run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);stopped=true;}
 if(!started||stopped)rmSync(root,{recursive:true,force:true});
}
