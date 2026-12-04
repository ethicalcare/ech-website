// Socket-only disposable fictional PostgreSQL. Never connects to supplied data.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {schemaManifest} from './operations-final-schema-plan.js';
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')));env.LC_ALL='C';
const bin=cmd=>`/opt/homebrew/opt/postgresql@18/bin/${cmd}`;
function run(cmd,args,input){const p=spawnSync(bin(cmd),args,{input,encoding:'utf8',env,timeout:120000,maxBuffer:8*1024*1024});assert.ifError(p.error);assert.equal(p.status,0,p.stderr);return p.stdout.trim();}
for(const cmd of ['initdb','pg_ctl','psql'])run(cmd,['--version']);
const root=mkdtempSync(join(process.env.TMPDIR||'/tmp','ech-family-fictional-')),data=join(root,'data');
const args=['-XqAt','-h',root,'-p','5432','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'];
const sql=text=>run('psql',args,`set statement_timeout='15s';\n${text}`);
function rejected(text,pattern){const p=spawnSync(bin('psql'),args,{input:text,encoding:'utf8',env,timeout:20000});assert.notEqual(p.status,0,'unexpected success');assert.match(p.stderr,pattern);}
const owner=randomUUID(),family=randomUUID(),outsider=randomUUID(),staff=randomUUID(),worker=randomUUID(),client=randomUUID(),other=randomUUID(),ownerSession=randomUUID(),familySession=randomUUID(),outsiderSession=randomUUID(),staffSession=randomUUID(),future=randomUUID(),open=randomUUID(),past=randomUUID(),completed=randomUUID(),otherVisit=randomUUID(),requestId=randomUUID(),summaryId=randomUUID();
const context=(actor,session)=>`set role authenticated;set request.jwt.claims='{"sub":"${actor}","session_id":"${session}","exp":4102444800}';`;
const call=(actor,session,fn,action,payload,manager=false)=>`${context(actor,session)} select public.${fn}('${action}','${JSON.stringify(payload).replaceAll("'","''")}'::jsonb${manager?",'owner',1":''});`;
const familyCall=(actor,session,action,payload)=>call(actor,session,'ech_family_command',action,payload);
const managerCall=(action,payload)=>call(owner,ownerSession,'ech_family_manager_command',action,payload,true);
let started=false;
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
 run('pg_ctl',['-D',data,'-l',join(root,'server.log'),'-o',`-k '${root}' -p 5432 -c listen_addresses=''`,'-w','start']);started=true;
 assert.equal(sql('show listen_addresses'),'');
 sql(`create role anon;create role authenticated;create role supabase_auth_admin;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean default false);
 create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz,created_at timestamptz not null default now());create table auth.identities(user_id uuid,provider text,identity_data jsonb);
 grant usage on schema auth,public to anon,authenticated,service_role;
 create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;
 create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 insert into auth.users(id,email,email_confirmed_at) values('${owner}','owner@example.invalid',now());`);
 const entries=schemaManifest.migrations.map(entry=>readFileSync(entry.file,'utf8'));
 const admin=entries.find(s=>s.includes("lower(email)='erick@bloxlabs.tech'"));
 assert.ok(admin);const match=admin.match(/where id='([0-9a-f-]{36})'::uuid and lower\(email\)='([^']+)'/u);assert.ok(match);
 for(const source of entries)sql(source.replaceAll(match[1],owner).replaceAll(match[2],'owner@example.invalid'));
 sql(`insert into auth.users(id,email,email_confirmed_at) values('${family}','family@example.invalid',now()),('${outsider}','outsider@example.invalid',now()),('${staff}','staff@example.invalid',now());
 insert into public.ech_memberships(user_id,display_name,operational_role,active) values('${staff}','Fictional staff','staff',true);
 insert into auth.sessions(id,user_id,not_after) values('${ownerSession}','${owner}',now()+interval '2 days'),('${familySession}','${family}',now()+interval '2 days'),('${outsiderSession}','${outsider}',now()+interval '2 days'),('${staffSession}','${staff}',now()+interval '2 days');
 insert into public.ech_sessions(session_id,user_id,expires_at) values('${ownerSession}','${owner}',now()+interval '2 days'),('${staffSession}','${staff}',now()+interval '2 days');
 insert into public.ech_operations_grants(user_id,membership_revision,access_level,active) select user_id,revision,'manager',true from public.ech_memberships where user_id='${owner}';
 insert into public.ech_schedule_workers(id,name,user_id) values('${worker}','Fictional worker','${staff}');
 insert into public.ech_schedule_clients(id,name) values('${client}','Fictional client'),('${other}','Private client');
 insert into public.ech_family_client_links(id,user_id,client_id,authorized_at) values('${randomUUID()}','${family}','${client}',now());
 set session_replication_role=replica;
 insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values
 ('${future}','${client}','${worker}','Home support',now()+interval '5 days',now()+interval '5 days 1 hour','Confirmed'),
 ('${open}','${client}',null,'Home support',now()+interval '6 days',now()+interval '6 days 1 hour','Open'),
 ('${past}','${client}','${worker}','Home support',now()-interval '5 days',now()-interval '5 days'+interval '1 hour','Confirmed'),
 ('${completed}','${client}','${worker}','Nursing',now()-interval '4 days',now()-interval '4 days'+interval '1 hour','Completed'),
 ('${otherVisit}','${other}','${worker}','Nursing',now()+interval '5 days',now()+interval '5 days 1 hour','Confirmed');
 set session_replication_role=origin;`);
 assert.equal(sql(`select enabled from public.ech_family_activation`),'f');
 rejected(familyCall(family,familySession,'read',{}),/PT403/);
 assert.equal(sql(`select active from public.ech_family_client_links where user_id='${family}'`),'f');
 sql(`update public.ech_family_activation set enabled=true where singleton`);
 rejected(familyCall(family,familySession,'read',{}),/PT403/);
 sql(`update public.ech_family_client_links set active=true where user_id='${family}'`);
 const read=()=>JSON.parse(sql(familyCall(family,familySession,'read',{})));
 assert.equal(read().clients.length,1);assert.equal(read().clients[0].displayName,'Fictional client');
 assert.deepEqual(read().clients[0].visits.map(v=>v.id),[future]);
 assert.deepEqual(Object.keys(read().clients[0]).sort(),['displayName','hasMoreRequests','hasMoreSummaries','hasMoreVisits','id','requests','summaries','visits']);
assert.equal(read().clients[0].hasMoreVisits,false);
for(const bad of [{offset:-1},{offset:100001},{offset:1.5},{offset:'1'},{offset:null},{offset:0,extra:true}]){
 rejected(familyCall(family,familySession,'read',bad),/PT400/);
 rejected(managerCall('inbox',bad),/PT400/);
}
 rejected(familyCall(family,familySession,'read',{clientId:other}),/PT400/);
 rejected(familyCall(outsider,outsiderSession,'request',{clientId:client,requestId:randomUUID(),kind:'change',message:'Please change'}),/PT403/);
 for(const table of ['ech_family_client_links','ech_family_requests','ech_family_summaries','ech_family_activation']){
  assert.equal(sql(`select has_table_privilege('authenticated','public.${table}','select')`),'f');
  assert.equal(sql(`select has_table_privilege('authenticated','public.${table}','insert')`),'f');
 }
 const payload={clientId:client,requestId,kind:'extra_visit',message:'Fictional request'};
 assert.equal(JSON.parse(sql(familyCall(family,familySession,'request',payload))).status,'received');
 assert.equal(JSON.parse(sql(familyCall(family,familySession,'request',payload))).id,requestId);
 assert.equal(sql(`select count(*) from public.ech_family_requests`),'1');
 rejected(familyCall(family,familySession,'request',{...payload,message:'Different'}),/PT409/);
 rejected(familyCall(family,familySession,'request',{...payload,requestId:randomUUID(),message:'raw\nnotes'}),/PT400/);
 assert.equal(read().clients[0].requests[0].status,'received');
 sql(`insert into public.ech_family_client_links(id,user_id,client_id,active,authorized_at) values('${randomUUID()}','${outsider}','${client}',true,now())`);
 const secondFamily=JSON.parse(sql(familyCall(outsider,outsiderSession,'read',{})));
 assert.equal(secondFamily.clients.length,1);
 assert.deepEqual(secondFamily.clients[0].requests,[],'linked individuals do not see another person’s request text');
 sql(`update public.ech_family_client_links set active=false,revoked_at=now() where user_id='${outsider}'`);
 assert.equal(JSON.parse(sql(managerCall('inbox',{}))).items[0].id,requestId);
 rejected(call(staff,staffSession,'ech_family_manager_command','inbox',{},true),/PT403/);
 const claim={id:requestId,expectedVersion:1,operationId:randomUUID()};
 assert.equal(JSON.parse(sql(managerCall('claim',claim))).status,'being_handled');
 assert.equal(JSON.parse(sql(managerCall('claim',claim))).version,2);
 rejected(managerCall('claim',{...claim,operationId:randomUUID()}),/PT409/);
 const resolve={id:requestId,expectedVersion:2,operationId:randomUUID(),resolution:'Fictional reply'};
 assert.equal(JSON.parse(sql(managerCall('resolve',resolve))).status,'resolved');
 assert.equal(JSON.parse(sql(managerCall('resolve',resolve))).version,3);
 assert.equal(read().clients[0].requests[0].resolution,'Fictional reply');
 rejected(managerCall('approve_summary',{visitId:future,summaryId:randomUUID(),text:'Too early',operationId:randomUUID()}),/PT409/);
 const summary={visitId:completed,summaryId,text:'Approved fictional summary',operationId:randomUUID()};
 sql(managerCall('approve_summary',summary));sql(managerCall('approve_summary',summary));
 rejected(managerCall('approve_summary',{...summary,text:'Changed'}),/PT409/);
 assert.deepEqual(read().clients[0].summaries.map(s=>({visitId:s.visitId,text:s.text})),[{visitId:completed,text:summary.text}]);
 assert.equal(sql(`select count(*) from public.ech_family_summaries`),'1');
 assert.equal(sql(`select jsonb_array_length(events) from public.ech_family_requests where id='${requestId}'`),'3');
 // Bulk fictional rows exercise every independent 50-item projection and cross-client inbox paging.
 const secondClient=randomUUID();
 sql(`insert into public.ech_schedule_clients(id,name) values('${secondClient}','Second fictional client');
 insert into public.ech_family_client_links(id,user_id,client_id,active,authorized_at) values('${randomUUID()}','${family}','${secondClient}',true,now());
 insert into public.ech_family_requests(id,client_id,user_id,kind,message,created_at,events)
 select md5('fictional-request-'||g)::uuid,case when g<=55 then '${client}'::uuid else '${secondClient}'::uuid end,
 '${family}'::uuid,'other','Synthetic request '||g,now()-g*interval '1 minute','[]'::jsonb from generate_series(1,59) g;
 set session_replication_role=replica;
 insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status)
 select md5('fictional-future-'||g)::uuid,'${client}'::uuid,'${worker}'::uuid,'Home support',now()+g*interval '1 day',now()+g*interval '1 day'+interval '1 hour','Confirmed' from generate_series(1,51) g;
 insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status)
 select md5('fictional-done-'||g)::uuid,'${client}'::uuid,'${worker}'::uuid,'Home support',now()-g*interval '1 day',now()-g*interval '1 day'+interval '1 hour','Completed' from generate_series(1,51) g;
 set session_replication_role=origin;
 insert into public.ech_family_summaries(id,visit_id,text,approved_by,approved_at,operation_id)
 select md5('fictional-summary-'||g)::uuid,md5('fictional-done-'||g)::uuid,'Synthetic summary '||g,
 '${owner}'::uuid,now()-g*interval '1 minute',md5('fictional-operation-'||g)::uuid from generate_series(1,51) g;`);
 const familyPage=offset=>JSON.parse(sql(familyCall(family,familySession,'read',{offset}))).clients;
 const managerPage=offset=>JSON.parse(sql(managerCall('inbox',{offset})));
 const first=familyPage(0),next=familyPage(50);
 assert.deepEqual(first.map(c=>c.id),[client,secondClient]);
 assert.deepEqual(next.map(c=>c.id),[client,secondClient]);
 assert.deepEqual(first.map(c=>c.requests.length),[50,4]);
 assert.deepEqual(next.map(c=>c.requests.length),[6,0]);
 assert.deepEqual(first.map(c=>c.hasMoreRequests),[true,false]);
 assert.deepEqual(next.map(c=>c.hasMoreRequests),[false,false]);
 assert.equal(first[0].requests[0].id,requestId);
 assert.equal(first[0].requests[1].message,'Synthetic request 1');
 assert.equal(next[0].requests.at(-1).message,'Synthetic request 55');
 assert.equal(first[1].requests[0].message,'Synthetic request 56');
 assert.equal(new Set([...first[0].requests,...next[0].requests].map(r=>r.id)).size,56);
 assert.deepEqual(first.map(c=>c.visits.length),[50,0]);
 assert.deepEqual(next.map(c=>c.visits.length),[2,0]);
 assert.deepEqual(first.map(c=>c.hasMoreVisits),[true,false]);
 assert.deepEqual(next.map(c=>c.hasMoreVisits),[false,false]);
 assert.deepEqual(first.map(c=>c.summaries.length),[50,0]);
 assert.deepEqual(next.map(c=>c.summaries.length),[2,0]);
 assert.deepEqual(first.map(c=>c.hasMoreSummaries),[true,false]);
 assert.deepEqual(next.map(c=>c.hasMoreSummaries),[false,false]);
 assert.deepEqual(familyPage(100000).map(c=>[c.requests.length,c.visits.length,c.summaries.length]),[[0,0,0],[0,0,0]]);
 const inbox0=managerPage(0),inbox50=managerPage(50);
 assert.equal(inbox0.items.length,50);assert.equal(inbox0.hasMore,true);
 assert.equal(inbox50.items.length,10);assert.equal(inbox50.hasMore,false);
 assert.equal(inbox0.items[0].message,'Synthetic request 1');
 assert.equal(inbox50.items.at(-1).id,requestId);
 assert.equal(new Set([...inbox0.items,...inbox50.items].map(r=>r.id)).size,60);
 assert.deepEqual(managerPage(100000),{schema:1,items:[],hasMore:false});
 // The linked-client guard rejects rather than silently truncating a broad grant.
 sql(`insert into public.ech_schedule_clients(id,name) select md5('fictional-linked-'||g)::uuid,'Linked '||g from generate_series(1,99) g;
 insert into public.ech_family_client_links(id,user_id,client_id,active,authorized_at)
 select md5('fictional-link-'||g)::uuid,'${family}'::uuid,md5('fictional-linked-'||g)::uuid,true,now() from generate_series(1,99) g;`);
 rejected(familyCall(family,familySession,'read',{}),/PT413/);
 sql(`update public.ech_family_client_links set active=false,revoked_at=now() where user_id='${family}'`);
 rejected(familyCall(family,familySession,'read',{}),/PT403/);
 rejected(familyCall(family,familySession,'request',{...payload,requestId:randomUUID()}),/PT403/);
 sql(`update public.ech_operations_grants set active=false where user_id='${owner}'`);
 rejected(managerCall('inbox',{}),/PT403/);
 console.log('PASS family default-off, scoped projection, session/link boundary, request lifecycle, manager grant, audit and summary approval');
}finally{if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(root,{recursive:true,force:true});}
