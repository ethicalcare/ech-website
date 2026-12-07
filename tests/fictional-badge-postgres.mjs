// Disposable local PostgreSQL; all staff and managers below are fictional.
import assert from 'node:assert/strict';
import {spawnSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const root=mkdtempSync(join(tmpdir(),'ech-badge-')),data=join(root,'db'),socket=root,port='56439';
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));env.LC_ALL='C';
const bin=n=>'/opt/homebrew/opt/postgresql@18/bin/'+n;
function run(n,args,input,ok=true){const r=spawnSync(bin(n),args,{input,encoding:'utf8',env,timeout:60000});assert.ifError(r.error);if(ok===true)assert.equal(r.status,0,r.stderr);else {assert.notEqual(r.status,0);if(ok instanceof RegExp)assert.match(r.stderr,ok);}return r.stdout.trim();}
const sql=(s,ok=true)=>run('psql',['-XqAt','-h',socket,'-p',port,'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],s,ok);
const staff='11111111-1111-4111-8111-111111111111',admin='22222222-2222-4222-8222-222222222222',delegated='33333333-3333-4333-8333-333333333333',plain='44444444-4444-4444-8444-444444444444',outside='77777777-7777-4777-8777-777777777777',missing='55555555-5555-4555-8555-555555555555';
const as=id=>`set role authenticated; set fixture.actor='${id}'; set fixture.session_active='on';`;
let started=false;
try {
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
 run('pg_ctl',['-D',data,'-l',join(root,'log'),'-o',`-k '${socket}' -p ${port} -c listen_addresses=''`,'-w','start']);started=true;
 sql(readFileSync('tests/staff-profile-storage-fixture.sql','utf8').split('\n').slice(0,9).join('\n'));
 sql(`insert into public.ech_memberships values ('${delegated}','Delegate',true,'manager',false,false,true),('${plain}','Manager',true,'manager',false,false,false),('${outside}','Outside',true,'staff',false,false,false),('${missing}','No profile',true,'staff',false,false,false);`);
 sql(`${as(admin)} select public.ech_staff_profile_store_write('${staff}',0,'initialized',null); select public.ech_staff_profile_store_write('${outside}',0,'initialized',null);`);
 const migration=readFileSync('migrations/20261204000100_fictional_badge.sql','utf8');
 // Hosted-like defaults grant privileges to an API role and an inherited group.
 sql(`create role badge_hosted_group; grant badge_hosted_group to anon, authenticated, service_role;
 alter default privileges in schema public grant all on tables to anon, badge_hosted_group;
 alter default privileges in schema public grant execute on functions to badge_hosted_group;`);
 // An incompatible inherited RPC grant must abort the entire migration, not widen access.
 sql('grant authenticated to anon;');
 sql(migration,/Unexpected badge function privilege/);
 assert.equal(sql("select to_regclass('public.ech_badge_demo_tokens') is null;"),'t');
 sql('revoke authenticated from anon;');
 // Simulate pre-existing column ACLs, including PUBLIC and an inherited group.
 const marker='-- Remove every non-owner table and column grant';
 assert.ok(migration.includes(marker));
 const withColumns=migration.replace(marker,`grant select(token), update(active), references(subject_id) on public.ech_badge_demo_tokens to badge_hosted_group;
 grant select(enabled) on public.ech_badge_demo_config to public;
 grant insert(operation_id) on public.ech_badge_demo_receipts to authenticated;
 ${marker}`);
 // Verify the postcondition detects a column grant inserted after ACL cleanup.
 const checkMarker='do $$ declare r text; t text; begin';
 assert.ok(withColumns.includes(checkMarker));
 sql(withColumns.replace(checkMarker,()=>`grant select(token) on public.ech_badge_demo_tokens to badge_hosted_group;\n${checkMarker}`),/Unexpected badge table or column privilege/);
 assert.equal(sql("select to_regclass('public.ech_badge_demo_tokens') is null;"),'t');
 sql(withColumns);
 assert.equal(sql(`select count(*) from pg_catalog.pg_class c join pg_catalog.pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped cross join lateral pg_catalog.aclexplode(a.attacl) acl where c.oid in ('public.ech_badge_demo_tokens'::regclass,'public.ech_badge_demo_config'::regclass,'public.ech_badge_demo_receipts'::regclass) and acl.grantee<>c.relowner;`),'0');
 for(const role of ['anon','authenticated','service_role','badge_hosted_group']) for(const table of ['config','tokens','receipts','preparations']) {
  assert.equal(sql(`select has_table_privilege('${role}','public.ech_badge_demo_${table}','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege('${role}','public.ech_badge_demo_${table}','SELECT,INSERT,UPDATE,REFERENCES');`),'f');
 }
 for(const role of ['anon','authenticated','service_role','badge_hosted_group']) for(const [routine,allowed] of [['ech_badge_demo_write(uuid,text,bigint,uuid)',role==='authenticated'],['ech_badge_demo_status(text)',role==='anon'||role==='authenticated'],['ech_badge_demo_membership_invalidate()',false]]) {
  assert.equal(sql(`select has_function_privilege('${role}','public.${routine}','EXECUTE');`),allowed?'t':'f');
 }
 sql('set role anon; select token from public.ech_badge_demo_tokens;',false);
 sql('set role authenticated; update public.ech_badge_demo_tokens set active=false;',false);
 const read=(actor,target)=>JSON.parse(sql(`${as(actor)} select public.ech_badge_demo_write('${target}','read',null,null);`));
 const prepare=(actor,target,action,version)=>JSON.parse(sql(`${as(actor)} select public.ech_badge_demo_write('${target}','prepare-${action}',${version},null);`)).operationId;
 const write=(actor,target,action='issue',ok=true,version=null,op=null)=>{version??=0;if(!op&&ok===true)op=prepare(actor,target,action,version);op??=randomUUID();return sql(`${as(actor)} select public.ech_badge_demo_write('${target}','${action}',${version},'${op}');`,ok);};
 const status=t=>JSON.parse(sql(`set role anon; select public.ech_badge_demo_status('${t}');`));
 assert.equal(sql('select enabled from public.ech_badge_demo_config where singleton;'),'f');
 write(admin,staff,'issue',false);assert.deepEqual(status('0'.repeat(64)),{status:'invalid'});
 sql('update public.ech_badge_demo_config set enabled=true;');
 sql(`\\set VERBOSITY verbose\nbegin isolation level repeatable read; ${as(admin)} select public.ech_badge_demo_write('${staff}','prepare-issue',0,null);`,/PT503/);
 write(staff,staff,'issue',false);write(plain,staff,'issue',false);write(delegated,outside,'issue',false);write(admin,missing,'issue',false);
 // A manager subject must not require a staff profile or create one.
 assert.equal(read(admin,delegated).version,0);
 assert.equal(sql(`select count(*) from public.ech_staff_profiles where staff_id='${delegated}';`),'0');
 sql(`${as(admin)} set fixture.session_active='off'; select public.ech_badge_demo_write('${staff}','issue',0,'${randomUUID()}');`,false);
 const first=JSON.parse(write(delegated,staff)).token;assert.match(first,/^[0-9a-f]{64}$/);assert.deepEqual(status(first),{status:'active'});
 // The live membership role is nullable: loss and restoration must not revive a token.
 for (const [column,lost,restored] of [['operational_role','null',"'staff'"],['operational_role',"'manager'","'staff'"],['active','false','true'],['application_admin','true','false'],['technical_admin','true','false'],['delegated_user_admin','true','false']]) {
  const version=read(admin,outside).version;
  const token=JSON.parse(write(admin,outside,'issue',true,version)).token;
  assert.deepEqual(status(token),{status:'active'});
  sql(`update public.ech_memberships set ${column}=${lost} where user_id='${outside}';`);
  assert.equal(sql(`select ${column} is not distinct from ${lost} from public.ech_memberships where user_id='${outside}';`),'t');
  assert.deepEqual(status(token),{status:'invalid'});
  sql(`update public.ech_memberships set ${column}=${restored} where user_id='${outside}';`);
  assert.deepEqual(status(token),{status:'invalid'},`${column} restoration revived a revoked token`);
 }
 console.log('PASS eligibility loss and restoration permanently invalidate tokens');
 if(process.env.ECH_TEST_QR==='1') {
  const link='https://example.invalid/fictional-badge/#'+first;
  const qr=spawnSync('/usr/bin/swift',['tests/fictional-badge-qr.swift',link],{encoding:'utf8',env,timeout:120000});
  assert.ifError(qr.error);assert.equal(qr.status,0,qr.stderr);
  const decoded=new URL(qr.stdout.trim());assert.equal(decoded.href,link);
  assert.deepEqual(status(decoded.hash.slice(1)),{status:'active'});
  assert.deepEqual(status('0'.repeat(64)),{status:'invalid'});
  console.log('PASS fictional issued QR generated, decoded and checked against local database');
 }
 assert.deepEqual(status('0'.repeat(64)),{status:'invalid'});
 // A gate disable is temporary, unlike token revocation or loss of eligibility.
 sql('update public.ech_badge_demo_config set enabled=false;');
 assert.deepEqual(status(first),{status:'invalid'});write(admin,staff,'revoke',false,1);
 sql('update public.ech_badge_demo_config set enabled=true;');
 assert.deepEqual(status(first),{status:'active'});
 const second=JSON.parse(write(admin,staff,'issue',true,1)).token;assert.notEqual(first,second);assert.deepEqual(status(first),{status:'invalid'});assert.deepEqual(status(second),{status:'active'});
 // Neither the staff member nor an unprivileged manager or out-of-scope delegate can revoke.
 for(const [actor,target,version] of [[staff,staff,2],[plain,staff,2],[delegated,outside,0]]) for(const action of ['issue','revoke']) {
  sql(`\\set VERBOSITY verbose\n${as(actor)} select public.ech_badge_demo_write('${target}','prepare-${action}',${version},null);`,/PT403/);
 }
 assert.deepEqual(status(second),{status:'active'});
 sql(`update public.ech_memberships set active=false where user_id='${staff}';`);assert.deepEqual(status(second),{status:'invalid'});write(admin,staff,'issue',false);
 sql(`update public.ech_memberships set active=true where user_id='${staff}';`);assert.deepEqual(status(second),{status:'invalid'});write(delegated,staff,'revoke',true,3);assert.deepEqual(status(second),{status:'invalid'});
 const third=JSON.parse(write(admin,staff,'issue',true,4)).token;
 // A committed write whose response is lost returns the same receipt and token on retry.
 const v=read(admin,staff).version,op=prepare(admin,staff,'issue',v);
 // A different authorized actor cannot claim an uncommitted preparation, nor alter its fields.
 write(delegated,staff,'issue',false,v,op);
 write(admin,staff,'revoke',false,v,op);
 write(admin,staff,'issue',false,v+1,op);
 write(admin,outside,'issue',false,v,op);
 write(admin,staff,'issue',false,v,randomUUID());
 const lost=JSON.parse(write(admin,staff,'issue',true,v,op));
 assert.deepEqual(JSON.parse(write(admin,staff,'issue',true,v,op)),lost);
 assert.deepEqual(JSON.parse(write(admin,staff,'revoke',true,v)),{outcome:'conflict',version:v+1});
 const revoke=JSON.parse(write(admin,staff,'revoke',true,v+1));assert.equal(revoke.outcome,'applied');
 assert.deepEqual(status(lost.token),{status:'invalid'});
 sql('update public.ech_badge_demo_config set enabled=false; update public.ech_badge_demo_config set enabled=true;');
 assert.deepEqual(status(lost.token),{status:'invalid'});
 assert.deepEqual(JSON.parse(write(admin,staff,'issue',true,v,op)),{outcome:'superseded',version:v+2});
 assert.deepEqual(JSON.parse(write(admin,staff,'issue',true,v+1)),{outcome:'conflict',version:v+2});
 write(admin,staff,'revoke',false,v,op);
 assert.equal(status(lost.token).status,'invalid');
 // Concurrent transactions contend on the same profile; exactly one CAS succeeds.
 const concurrent=(action)=>{const prepared=prepare(admin,staff,action,v+2);return new Promise((resolve,reject)=>{const p=spawn(bin('psql'),['-XqAt','-h',socket,'-p',port,'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],{env});let out='',err='';p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);p.on('error',reject);p.on('close',code=>code?reject(Error(err)):resolve(JSON.parse(out.trim())));p.stdin.end(`${as(admin)} select public.ech_badge_demo_write('${staff}','${action}',${v+2},'${prepared}');`);});};
 const raced=await Promise.all([concurrent('issue'),concurrent('revoke')]);
 assert.deepEqual(raced.map(x=>x.outcome).sort(),['applied','conflict']);
 const activeToken=JSON.parse(write(admin,staff,'issue',true,v+3)).token;
 sql(`update public.ech_memberships set operational_role='manager' where user_id='${staff}'; update public.ech_memberships set operational_role='staff' where user_id='${staff}';`);
 assert.equal(status(activeToken).status,'invalid');
 const deleteToken=JSON.parse(write(admin,staff,'issue',true,v+5)).token;
 sql(`delete from public.ech_memberships where user_id='${staff}'; insert into public.ech_memberships values ('${staff}','Staff',true,'staff',false,false,false);`);
 assert.equal(status(deleteToken).status,'invalid');
 // A preparation survives a temporary gate cycle but cannot execute while off.
 const cycleVersion=read(admin,staff).version,cycleOp=prepare(admin,staff,'revoke',cycleVersion);
 sql('update public.ech_badge_demo_config set enabled=false;');
 write(admin,staff,'revoke',false,cycleVersion,cycleOp);
 sql('update public.ech_badge_demo_config set enabled=true;');
 assert.equal(JSON.parse(write(admin,staff,'revoke',true,cycleVersion,cycleOp)).outcome,'applied');
 // Fill only issuance preparation history to one below the fixed cap. Existing
 // preparations and receipts stay intact; race different subjects at the boundary.
 const boundaryVersion=read(admin,staff).version;
 const inFlight=prepare(admin,staff,'issue',boundaryVersion);
 const beforeCount=Number(sql("select count(*) from public.ech_badge_demo_preparations where action='issue';"));
 sql(`insert into public.ech_badge_demo_preparations select gen_random_uuid(),'${admin}','${staff}','issue',0 from generate_series(1,${9999-beforeCount});`);
 const racePrepare=target=>new Promise((resolve,reject)=>{const p=spawn(bin('psql'),['-XqAt','-h',socket,'-p',port,'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],{env});let out='',err='';p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>err+=d);p.on('error',reject);p.on('close',code=>resolve({code,out,err}));p.stdin.end(`\\set VERBOSITY verbose\n${as(admin)} select public.ech_badge_demo_write('${target}','prepare-issue',0,null);`);});
 const boundary=await Promise.all([racePrepare(staff),racePrepare(outside)]);
 assert.deepEqual(boundary.map(x=>x.code).sort(),[0,3]);
 assert.match(boundary.find(x=>x.code!==0).err,/PT503/);
 assert.equal(sql("select count(*) from public.ech_badge_demo_preparations where action='issue';"),'10000');
 assert.equal(sql(`select count(*) from public.ech_badge_demo_preparations where operation_id='${inFlight}';`),'1');
 const recovered=JSON.parse(write(admin,staff,'issue',true,boundaryVersion,inFlight));
 assert.equal(recovered.outcome,'applied');assert.deepEqual(JSON.parse(write(admin,staff,'issue',true,boundaryVersion,inFlight)),recovered);
 assert.deepEqual(status(recovered.token),{status:'active'});
 const fullRevoke=prepare(admin,staff,'revoke',boundaryVersion+1);
 assert.equal(JSON.parse(write(admin,staff,'revoke',true,boundaryVersion+1,fullRevoke)).outcome,'applied');
 assert.deepEqual(status(recovered.token),{status:'invalid'});
 assert.deepEqual(JSON.parse(write(admin,staff,'revoke',true,boundaryVersion+1,fullRevoke)),{outcome:'applied',version:boundaryVersion+2});
 sql('update public.ech_badge_demo_config set enabled=false;');assert.deepEqual(status(third),{status:'invalid'});write(admin,staff,'revoke',false);
 sql('set role anon; select * from public.ech_badge_demo_tokens;',false);sql('set role authenticated; update public.ech_badge_demo_config set enabled=true;',false);
 console.log('PASS real profile/membership, manager scope, default-off, status-only, rotation, revocation and ACLs (fictional local PostgreSQL)');
} finally {if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);else {try{console.error(readFileSync(join(root,'log'),'utf8'));}catch{}} rmSync(root,{recursive:true,force:true});}
