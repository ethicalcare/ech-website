// Native PostgreSQL ONLY, private disposable socket, never a supplied database.
// Default validates source and prints plan; --run-fictional explicitly creates
// a temporary fictional cluster. No hosted connection or production activation.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fictionalSources} from './operations-final-schema-plan.js';
import {payrollHours} from '../lib/admin/payroll-hours-service.js';
const args=process.argv.slice(2);
assert.ok(args.length===0 || (args.length===1 && args[0]==='--run-fictional'),'Only --run-fictional supported; no connection/URL arguments');
const owner=randomUUID();
const sources=fictionalSources(owner);
console.log('PREPARATION: 31 source hashes verified. Applying migrations grants some authenticated reads; this harness uses only a private disposable cluster.');
if(!args.length){console.log(sources.map(s=>s.file).join('\n'));console.log('NOT EXECUTED. Use --run-fictional with preinstalled native PostgreSQL for schema/ACL verification. This is not hosted-provider or behavioral verification.');process.exit(0);}
const bin=n=>process.env.PG_BIN?join(resolve(process.env.PG_BIN),n):n;
// Do not inherit a default server, database, service file or credentials.
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));
function run(name,args,input){const p=spawnSync(bin(name),args,{input,encoding:'utf8',env,timeout:120000,maxBuffer:8*1024*1024});assert.ifError(p.error);assert.equal(p.status,0,p.stderr);return p.stdout.trim();}
// Check binaries BEFORE creating any filesystem or database state.
for(const n of ['initdb','pg_ctl','psql'])run(n,['--version']);
const root=mkdtempSync(join(tmpdir(),'ech-final-fictional-'));
const data=join(root,'data');let started=false;let stopped=false;
const psql=['-XqAt','-h',tmpdir(),'-p','5432','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'];
const sql=q=>run('psql',psql,`set statement_timeout='20s';set lock_timeout='2s';\n${q}`);
const quote=s=>"'"+s.replaceAll("'","''")+"'";
let passed=0;
function check(label,fn){fn();passed++;console.log('PASS '+label);}
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
 try {run('pg_ctl',['-D',data,'-l',join(root,'server.log'),'-o',`-k '${tmpdir()}' -p 5432 -c listen_addresses='' -c shared_buffers=16MB`,'-w','start']);started=true;}
 catch(e){console.error(readFileSync(join(root,'server.log'),'utf8'));throw e;}
 check('private fixture server identity',()=>{assert.equal(sql('show data_directory'),data);assert.equal(sql('show listen_addresses'),'');});
 sql(`create role anon;create role authenticated;create role supabase_auth_admin;create role service_role bypassrls;
 create schema auth;
 create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean default false);
 create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz,created_at timestamptz not null default now());
 create table auth.identities(user_id uuid,provider text,identity_data jsonb);
 grant usage on schema auth,public to anon,authenticated,service_role;
 create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
 create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 insert into auth.users(id,email,email_confirmed_at) values('${owner}','owner@example.invalid',now());`);
 for(const source of sources){sql(source.sql);console.log('APPLIED-FICTIONAL '+source.file+' sha256='+source.sha256);}
 check('Operations migration did not seed records or permissions',()=>{
  for(const table of ['ech_operations_grants','ech_schedule_clients','ech_schedule_workers','ech_schedule_visits','ech_schedule_events','ech_schedule_operation_receipts','ech_visit_report_events'])assert.equal(sql('select count(*) from public.'+table),'0',table);
 });
 let payrollRpc;
 check('payroll fictional staff submission, independent manager approval and scoped read',()=>{
  assert.equal(sql('select enabled from public.ech_payroll_hours_activation where singleton'),'f');
  assert.equal(sql("select has_table_privilege('authenticated','public.ech_payroll_hours_activation','UPDATE')"),'f');
  sql(`do $$ begin
    begin perform public.ech_payroll_hours_command('list','{"from":"2026-12-03T00:00:00Z","to":"2026-12-04T00:00:00Z"}'::jsonb,'owner',1);
      raise exception 'Unactivated payroll RPC was available';
    exception when sqlstate 'PT403' then null; end;
  end $$;`);
  sql('update public.ech_payroll_hours_activation set enabled=true where singleton');
  const worker='10000000-0000-4000-8000-000000000301';
  const workerRow='10000000-0000-4000-8000-000000000302';
  const visit='10000000-0000-4000-8000-000000000303';
  sql(`insert into auth.users(id,email,email_confirmed_at) values ('${worker}','staff@example.invalid',now());
    insert into public.ech_memberships(user_id,display_name,operational_role,active,revision)
      values ('${worker}','Fictional worker','staff',true,1);
    insert into auth.sessions(id,user_id) values ('${owner}','${owner}'),('${worker}','${worker}');
    insert into public.ech_sessions(session_id,user_id,expires_at) values
      ('${owner}','${owner}',now()+interval '1 hour'),('${worker}','${worker}',now()+interval '1 hour');
    set session_replication_role=replica;
    insert into public.ech_schedule_workers(id,name,user_id) values ('${workerRow}','Fictional worker','${worker}');
    insert into public.ech_schedule_clients(id,name) values ('10000000-0000-4000-8000-000000000304','Fictional client');
    insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status)
      values ('${visit}','10000000-0000-4000-8000-000000000304','${workerRow}','Home support',now()-interval '3 hours',now()-interval '1 hour','Completed');
    set session_replication_role=origin;
    insert into public.ech_operations_grants(user_id,membership_revision,access_level,worker_id,active)
      values ('${owner}',1,'manager',null,true),('${worker}',1,'staff','${workerRow}',true);`);
  const claims=id=>`select set_config('request.jwt.claims','{"sub":"${id}","session_id":"${id}"}',false);`;
  const payload=`'{"visitId":"${visit}","operationId":"10000000-0000-4000-8000-000000000305","expectedVersion":0,"actualStart":"2026-12-03T17:00:00.000Z","actualEnd":"2026-12-03T18:00:00.000Z","unpaidBreakMinutes":10}'::jsonb`;
  const submit=JSON.parse(sql(`${claims(worker)}select public.ech_payroll_hours_command('submit',${payload},'staff',1)`).split('\n').at(-1));
  assert.equal(submit.status,'submitted');
  const approve=JSON.parse(sql(`${claims(owner)}select public.ech_payroll_hours_command('approve','{"visitId":"${visit}","operationId":"10000000-0000-4000-8000-000000000306","expectedVersion":1,"approvedPayableMinutes":50}'::jsonb,'owner',1)`).split('\n').at(-1));
  assert.equal(approve.status,'approved');
  const list=JSON.parse(sql(`${claims(owner)}select public.ech_payroll_hours_command('list','{"from":"2026-12-03T00:00:00.000Z","to":"2026-12-04T00:00:00.000Z"}'::jsonb,'owner',1)`).split('\n').at(-1));
  assert.equal(list.entries[0].approvedPayableMinutes,50);
  payrollRpc={submit,approve,list,worker,visit};
  assert.equal(sql("select has_function_privilege('anon','public.ech_payroll_hours_command(text,jsonb,text,bigint)','EXECUTE')"),'f');
 });
 // Feed the actual disposable PostgreSQL RPC JSON through the HTTP service contract.
 {
  const {submit,approve,list,worker,visit}=payrollRpc;
  const active={ECH_PAYROLL_HOURS_ENABLED:'true',ECH_HOSTED_OPERATIONS_READS:'true',ECH_HOSTED_OPERATIONS_WRITES:'true'};
  const context=(id,role)=>({member:{active:true,operational_role:role,revision:1,user_id:id},principal:{id,operationalRole:role},config:{base:'https://fictional.invalid',key:'fictional-public'},token:'fictional-token'});
  const request=(id,role,method,query='')=>new Request('https://example.invalid/api/admin/operations?'+query,{method,headers:{'x-ech-schedule-actor':id,'x-ech-schedule-role':role}});
  const fetcher=value=>async()=>Response.json(value);
  const body={action:'submit',visitId:visit,operationId:'10000000-0000-4000-8000-000000000305',expectedVersion:0,actualStart:'2026-12-03T17:00:00.000Z',actualEnd:'2026-12-03T18:00:00.000Z',unpaidBreakMinutes:10};
  assert.deepEqual(await payrollHours(context(worker,'staff'),request(worker,'staff','POST'),body,active,fetcher(submit)),submit);
  const decision={action:'approve',visitId:visit,operationId:'10000000-0000-4000-8000-000000000306',expectedVersion:1,approvedPayableMinutes:50};
  assert.deepEqual(await payrollHours(context(owner,'owner'),request(owner,'owner','POST'),decision,active,fetcher(approve)),approve);
  const query='payrollHours=1&from=2026-12-03T00%3A00%3A00.000Z&to=2026-12-04T00%3A00%3A00.000Z';
  assert.deepEqual(await payrollHours(context(owner,'owner'),request(owner,'owner','GET',query),null,active,fetcher(list)),list);
  assert.equal(list.entries.length,1);
  console.log('PASS PostgreSQL clock response → service submit, manager decision, and list');
 }
 check('fictional protected owner bootstrapped',()=>assert.equal(sql(`select count(*) from public.ech_memberships where user_id='${owner}' and active and application_admin and operational_role='owner'`),'1'));
 check('partner schema present',()=>assert.equal(sql("select count(*) from information_schema.columns where table_schema='public' and table_name='ech_memberships' and column_name in ('delegated_user_admin','sessions_valid_after')"),'2'));
 check('latest report event time schema and writer installed',()=>{
 assert.equal(sql("select count(*) from information_schema.columns where table_schema='public' and table_name='ech_visit_report_events' and column_name='note_event_at'"),'1');
 assert.equal(sql("select position('note_event_at' in pg_get_functiondef('public.ech_operations_visit_report_commit(jsonb)'::regprocedure))>0"),'t');
 });
 check('writers and account-history RPC remain unactivated',()=>{
 for(const sig of ['public.ech_operations_visit_commit(jsonb)','public.ech_operations_visit_report_commit(jsonb)','public.ech_account_decision_history(uuid,bigint,integer)']){
 for(const role of ['anon','authenticated'])assert.equal(sql(`select has_function_privilege(${quote(role)},${quote(sig)},'execute')`),'f',role+' '+sig);
 }
 });
 check('migration-installed read grants are explicitly accounted for',()=>{
 for(const sig of ['public.ech_operations_schedule(timestamptz,timestamptz,text)','public.ech_operations_visit_detail(uuid,bigint,text,bigint)','public.ech_operations_visit_report(uuid,bigint,text,bigint,bigint)','public.ech_operations_schedule_visit(uuid,text,bigint)','public.ech_operations_schedule_sources(text,bigint)']){
 assert.equal(sql(`select has_function_privilege('authenticated',${quote(sig)},'execute')`),'t',sig);
 assert.equal(sql(`select has_function_privilege('anon',${quote(sig)},'execute')`),'f',sig);
 }
 });

 check('core Operations tables have RLS and deny direct app mutations',()=>{
 for(const table of ['ech_operations_grants','ech_schedule_visits','ech_schedule_events','ech_visit_report_events']){
 assert.equal(sql(`select relrowsecurity from pg_class where oid=${quote('public.'+table)}::regclass`),'t',table);
 for(const role of ['anon','authenticated'])for(const privilege of ['INSERT','UPDATE','DELETE','TRUNCATE'])assert.equal(sql(`select has_table_privilege(${quote(role)},${quote('public.'+table)},${quote(privilege)})`),'f',role+' '+table+' '+privilege);
 }
 });
 check('exact-day scheduling follows the owner-reviewed service limit only',()=>{
  const statements = `do $fixture$
declare v public.ech_schedule_visits; endpoint timestamptz;
begin
 v.id := '10000000-0000-4000-8000-000000000911';
 v.client_id := '10000000-0000-4000-8000-000000000912';
 v.service := 'Home support';
 v.status := 'Open';
 v.starts_at := '2026-11-01 05:00:00+00';
 v.ends_at := v.starts_at + interval '24 hours';
 insert into public.ech_schedule_clients (id,name) values (v.client_id,'Fictional client');
 insert into public.ech_schedule_service_instructions (client_id,version,saved_at,saved_by,evidence_ref)
   values(v.client_id,1,now(),'${owner}','fictional plan');
 insert into public.ech_schedule_client_readiness (client_id,service,area,confirmed_by,confirmed_at,instructions_version)
   values(v.client_id,v.service,'Fictional area','${owner}',now(),1);
 insert into public.ech_schedule_service_rules (service,min_minutes,max_minutes,travel_buffer_minutes,required_credentials,review_ref)
   values(v.service,180,1440,0,array[]::text[],'fictional reviewed max');
 perform public.ech_schedule_validate_dispatch(v,false);
 v.ends_at := v.ends_at + interval '0.001 seconds';
 begin
   perform public.ech_schedule_validate_dispatch(v,false);
   raise exception 'More than 24 hours accepted';
 exception when sqlstate 'PT409' then null;
 end;
 update public.ech_schedule_service_rules set max_minutes=720 where service=v.service;
 v.ends_at := v.starts_at + interval '12 hours' - interval '0.001 seconds';
 perform public.ech_schedule_validate_dispatch(v,false);
 foreach endpoint in array array[v.starts_at + interval '12 hours', v.starts_at + interval '24 hours'] loop
  v.ends_at := endpoint;
  begin
   perform public.ech_schedule_validate_dispatch(v,false);
   raise exception 'Existing lower max broadened';
  exception when sqlstate 'PT409' then null;
  end;
 end loop;
end;
$fixture$;`;
  sql(statements);
 });
 console.log(`${passed} final-schema installation/catalog/ACL checks passed. No writer activation; no behavioral or real-provider sign-in claim.`);
}finally{
 if(started){run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);stopped=true;}
 // Never remove a running cluster if stop failed. Path created by this process only.
 if(!started||stopped){rmSync(root,{recursive:true,force:true});console.log('CLEANUP: only owned disposable fictional cluster removed.');}
}
