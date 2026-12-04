// Disposable socket-only fictional PostgreSQL; never connects to a supplied DB.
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
function run(cmd,args,input){const result=spawnSync(bin(cmd),args,{input,encoding:'utf8',env,timeout:120000,maxBuffer:8*1024*1024});assert.ifError(result.error);assert.equal(result.status,0,result.stderr);return result.stdout.trim();}
for(const command of ['initdb','pg_ctl','psql'])run(command,['--version']);
const root=mkdtempSync(join(tmpdir(),'ech-profile-vacation-')),data=join(root,'data'),socket=tmpdir();
const args=['-XqAt','-h',socket,'-p','5432','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const sql=text=>run('psql',args,`set statement_timeout='15s';\n${text}`);
function asyncSql(text){return new Promise((resolve,reject)=>{const p=spawn(bin('psql'),args,{env,stdio:['pipe','pipe','pipe']});let output='',error='';p.stdout.on('data',x=>output+=x);p.stderr.on('data',x=>error+=x);p.on('error',reject);p.on('close',code=>code===0?resolve(output.trim()):reject(Error(error)));p.stdin.end(`set statement_timeout='15s';\n${text}`);});}
const owner=randomUUID(),staff=randomUUID(),worker=randomUUID(),client=randomUUID(),visit=randomUUID(),second=randomUUID(),third=randomUUID(),historical=randomUUID(),ownerSession=randomUUID(),staffSession=randomUUID(),submission=randomUUID(),later=randomUUID();
const jwt=(actor,session)=>`set request.jwt.claims='{"sub":"${actor}","session_id":"${session}","exp":4102444800}';`;
const ownerContext=`set role authenticated;${jwt(owner,ownerSession)}`;
const staffContext=`set role authenticated;${jwt(staff,staffSession)}`;
const ownerWrite=(version,action,changes='null',id='null')=>`${ownerContext} select public.ech_staff_profile_store_write('${staff}',${version},'${action}',${changes},${id});`;
const staffWrite=(version,changes,id)=>`${staffContext} select public.ech_staff_profile_store_write('${staff}',${version},'submitted',${changes},'${id}');`;
const vacation=`'{"vacationStart":"2027-01-02","vacationEnd":"2027-01-02"}'::jsonb`;
// A superuser-only fictional permit models the offer RPC's Open -> Assigned transition.
// Ordinary callers cannot insert into the private permit table.
const visitInsert=(id,start,end)=>`do $fixture$ begin
 insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${id}','${client}',null,'Home support','${start}','${end}','Open');
 insert into public.ech_schedule_offer_permits(transaction_id,visit_id,worker_id,revision) values(txid_current(),'${id}','${worker}',2);
 update public.ech_schedule_visits set worker_id='${worker}',status='Assigned',revision=2 where id='${id}';
 end $fixture$;`;
const visitState=()=>sql(`select status||':'||revision||':'||worker_id from public.ech_schedule_visits where id='${visit}'`);
const profileState=()=>sql(`select revision||':'||storage_version||':'||public_fields::text from public.ech_staff_profiles where staff_id='${staff}'`);
const pendingState=()=>sql(`select count(*) from public.ech_staff_profile_pending where staff_id='${staff}'`);
function rejected(text,pattern){const result=spawnSync(bin('psql'),args,{input:text,encoding:'utf8',env,timeout:20000});assert.notEqual(result.status,0,'unexpected success');assert.match(result.stderr,pattern);}
let started=false,stopped=false;
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
 run('pg_ctl',['-D',data,'-l',join(root,'server.log'),'-o',`-k '${socket}' -p 5432 -c listen_addresses=''`,'-w','start']);started=true;
 assert.equal(sql('show data_directory'),data);assert.equal(sql('show listen_addresses'),'');
 sql(`create role anon;create role authenticated;create role supabase_auth_admin;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean default false);
 create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz,created_at timestamptz not null default now());create table auth.identities(user_id uuid,provider text,identity_data jsonb);
 grant usage on schema auth,public to anon,authenticated,service_role;
 create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
 create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 insert into auth.users(id,email,email_confirmed_at) values('${owner}','owner@example.invalid',now());`);
 for(const source of fictionalSources(owner))sql(source.sql);
 if(!fictionalSources(owner).some(s=>s.file.endsWith('20261203000200_staff_profile_schedule_vacation.sql')))
   sql(readFileSync('migrations/20261203000200_staff_profile_schedule_vacation.sql','utf8'));
 sql(`insert into auth.users(id,email,email_confirmed_at) values('${staff}','worker@example.invalid',now());
 insert into public.ech_memberships(user_id,display_name,operational_role,active) values('${staff}','Fictional worker','staff',true);
 insert into auth.sessions(id,user_id,not_after) values('${ownerSession}','${owner}',now()+interval '2 days'),('${staffSession}','${staff}',now()+interval '2 days');
 insert into public.ech_sessions(session_id,user_id,expires_at) values('${ownerSession}','${owner}',now()+interval '2 days'),('${staffSession}','${staff}',now()+interval '2 days');
 insert into public.ech_schedule_workers(id,name,user_id) values('${worker}','Fictional worker','${staff}');
 insert into public.ech_operations_grants(user_id,membership_revision,access_level,worker_id,active)
 select '${staff}',revision,'staff','${worker}',true from public.ech_memberships where user_id='${staff}';
 insert into public.ech_schedule_clients(id,name) values('${client}','Fictional client');
 insert into public.ech_schedule_service_instructions(client_id,version,saved_at,saved_by,evidence_ref) values('${client}',1,now(),'${owner}','fictional plan');
 insert into public.ech_schedule_client_readiness(client_id,service,area,confirmed_by,confirmed_at,instructions_version) values('${client}','Home support','Fictional area','${owner}',now(),1);
 insert into public.ech_schedule_service_rules(service,min_minutes,max_minutes,travel_buffer_minutes,required_credentials,review_ref) values('Home support',15,1440,0,array[]::text[],'fictional rules');
 insert into public.ech_schedule_worker_qualifications(worker_id,service,review_ref) values('${worker}','Home support','fictional review');
 insert into public.ech_schedule_worker_availability(worker_id,starts_at,ends_at) values('${worker}','2027-01-01 00:00+00','2027-01-05 00:00+00');`);
 assert.equal(sql(`${ownerContext} select public.ech_session_active()`),'t');
 assert.equal(sql(`${ownerContext} select application_admin from public.ech_memberships where user_id=auth.uid()`),'t');
 assert.equal(sql(`select active||':'||operational_role||':'||application_admin||':'||technical_admin||':'||delegated_user_admin from public.ech_memberships where user_id='${staff}'`),'true:staff:false:false:false');
 sql(ownerWrite(0,'initialized'));
 sql(`set session_replication_role=replica;insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${visit}','${client}','${worker}','Home support','2027-01-02 18:00+00','2027-01-02 19:00+00','Confirmed');set session_replication_role=origin;`);
 const committed=visitState(),approved=profileState();
 sql(staffWrite(1,vacation,submission));
 assert.equal(approved,'1:1:{}');assert.equal(profileState(),'1:2:{}');assert.equal(visitState(),committed);assert.equal(pendingState(),'1');
 console.log('PASS pending request leaves canonical profile and committed visit unchanged');
 rejected(ownerWrite(2,'approved','null',`'${submission}'`),new RegExp(`Vacation conflicts with committed visit ${visit}`));
 assert.equal(profileState(),'1:2:{}');assert.equal(visitState(),committed);assert.equal(pendingState(),'1');
 console.log('PASS conflicting approval rolls back canonical profile and preserves committed visit and pending request');
 // Remove the conflict through the existing dispatch operation, then approve.
 sql(`update public.ech_schedule_visits set starts_at='2027-01-01 18:00+00',ends_at='2027-01-01 19:00+00',revision=revision+1 where id='${visit}';`);
 sql(ownerWrite(2,'approved','null',`'${submission}'`));
 assert.equal(pendingState(),'0');assert.equal(sql(`select public_fields->>'vacationStart' from public.ech_staff_profiles where staff_id='${staff}'`),'2027-01-02');
 rejected(visitInsert(second,'2027-01-02 18:00+00','2027-01-02 19:00+00'),/Visit overlaps approved staff vacation/);
 assert.equal(sql(`select count(*) from public.ech_schedule_visits where id='${second}'`),'0');
 sql(`update public.ech_schedule_visits set revision=revision+1 where id='${visit}';`);
 assert.equal(sql(`select revision from public.ech_schedule_visits where id='${visit}'`),'3');
 console.log('PASS approved non-conflicting vacation rejects overlapping assignment; unrelated visit update works');
 // Order A: visit writer holds the canonical lock while approval waits. The
 // newly committed visit must make approval fail after the wait.
 sql(staffWrite(3,`'{"vacationStart":"2027-01-03","vacationEnd":"2027-01-03"}'::jsonb`,later));
 const a=asyncSql(`begin; ${visitInsert(third,'2027-01-03 18:00+00','2027-01-03 19:00+00')} select pg_sleep(1); commit;`);
 await new Promise(resolve=>setTimeout(resolve,250));
 const b=asyncSql(ownerWrite(4,'approved','null',`'${later}'`)).then(()=>{throw Error('concurrent approval unexpectedly succeeded');},error=>{assert.match(error.message,new RegExp(`Vacation conflicts with committed visit ${third}`));});
 await Promise.all([a,b]);
 assert.equal(sql(`select status||':'||revision from public.ech_schedule_visits where id='${third}'`),'Assigned:2');
 assert.equal(sql(`select public_fields->>'vacationStart' from public.ech_staff_profiles where staff_id='${staff}'`),'2027-01-02');
 console.log('PASS visit-lock-first serializes approval and leaves committed visit intact');
 // Order B: profile writer holds the lock. Its approved vacation rejects the
 // waiting visit writer. Use a fresh day with no assigned visits.
 sql(`update public.ech_schedule_visits set status='Cancelled',revision=revision+1 where id='${third}';`);
 // A completed record predating the offer boundary remains editable as history.
 sql(`set session_replication_role=replica;
 insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status,revision) values('${historical}','${client}','${worker}','Home support','2027-01-03 20:00+00','2027-01-03 21:00+00','Completed',2);
 set session_replication_role=origin;`);
 const c=asyncSql(`begin; ${ownerContext} select public.ech_staff_profile_store_write('${staff}',4,'approved',null,'${later}'); select pg_sleep(1); commit;`);
 await new Promise(resolve=>setTimeout(resolve,250));
 const blockedVisit=randomUUID();
 const d=asyncSql(visitInsert(blockedVisit,'2027-01-03 18:00+00','2027-01-03 19:00+00')).then(()=>{throw Error('concurrent assignment unexpectedly succeeded');},error=>{assert.match(error.message,/Visit overlaps approved staff vacation/);});
 await Promise.all([c,d]);
 assert.equal(sql(`select count(*) from public.ech_schedule_visits where id='${blockedVisit}'`),'0');
 assert.equal(sql(`select public_fields->>'vacationStart' from public.ech_staff_profiles where staff_id='${staff}'`),'2027-01-03');
 console.log('PASS profile-lock-first serializes assignment and preserves approved profile');
 sql(`update public.ech_schedule_visits set revision=revision+1 where id='${historical}';`);
 assert.equal(sql(`select status||':'||revision from public.ech_schedule_visits where id='${historical}'`),'Completed:3');
 console.log('PASS unrelated historical visit update remains possible');
 const declined=randomUUID(),beforeDecline=profileState(),beforeVisit=visitState();
 sql(staffWrite(5,`'{"vacationStart":"2027-01-01","vacationEnd":"2027-01-01"}'::jsonb`,declined));
 const managerView=JSON.parse(sql(`${ownerContext} select public.ech_staff_profile_store_read('${staff}');`));
 assert.equal(managerView.pending.conflicts[0].visitId,visit);
 const staffView=JSON.parse(sql(`${staffContext} select public.ech_staff_profile_store_read('${staff}');`));
 assert.equal(staffView.pending.conflicts,undefined);
 assert.equal(sql(`${ownerContext} select public.ech_staff_profile_decline('${staff}',6,'${declined}')`),`{"status": "declined", "submissionId": "${declined}", "storageVersion": 7}`);
 assert.equal(pendingState(),'0');assert.equal(visitState(),beforeVisit);
 assert.equal(profileState(),beforeDecline.replace('3:5:', '3:7:'));
 assert.equal(sql(`select action from public.ech_staff_profile_events where staff_id='${staff}' and storage_version=7`),'declined');
 rejected(`${ownerContext} select public.ech_staff_profile_decline('${staff}',6,'${declined}');`,/PT409/);
 rejected(`${staffContext} select public.ech_staff_profile_decline('${staff}',7,'${declined}');`,/PT403/);
 console.log('PASS manager sees committed conflict; staff cannot; decline preserves canonical profile and visit, audits decision, rejects retry and staff caller');
}catch(error){
 if(!started)console.error(readFileSync(join(root,'server.log'),'utf8'));
 throw error;
}finally{
 if(started){run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);stopped=true;}
 if(!started||stopped)rmSync(root,{recursive:true,force:true});
}
