import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'badge-name-')), data=join(dir,'db'), bin='/opt/homebrew/opt/postgresql@18/bin/';
const env={...process.env,LC_ALL:'C'}; for(const k of Object.keys(env))if(k.startsWith('PG'))delete env[k];
function run(cmd,args,input){const r=spawnSync(bin+cmd,args,{env,input,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();}
let started=false;
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale']);
 run('pg_ctl',['-D',data,'-l',join(dir,'log'),'-o',`-k '${dir}' -p 56440 -c listen_addresses=''`,'-w','start']);started=true;
 const sql=s=>run('psql',['-XqAt','-h',dir,'-p','56440','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],s);
 sql(`create role anon; create table public.ech_memberships(user_id int,display_name text,active boolean,operational_role text,application_admin boolean,technical_admin boolean); create table public.ech_staff_profiles(staff_id int); create table public.ech_badge_demo_config(singleton boolean,enabled boolean); create table public.ech_badge_demo_tokens(subject_id int,token text,active boolean); insert into public.ech_badge_demo_config values(true,true); insert into public.ech_memberships values(1,'Fictional Staff',true,'staff',false,false),(2,'Fictional Manager',true,'manager',false,false),(3,'private@example.invalid',true,'manager',false,false); insert into public.ech_staff_profiles values(1); insert into public.ech_badge_demo_tokens values(1,repeat('a',64),true),(2,repeat('b',64),true),(3,repeat('c',64),true),(1,repeat('d',64),false); create function public.ech_badge_demo_status(p_token text) returns jsonb language sql as $$select '{}'::jsonb$$; revoke all on function public.ech_badge_demo_status(text) from public; grant execute on function public.ech_badge_demo_status(text) to anon;`);
 const before=sql('select md5(string_agg(subject_id::text||token||active::text,\',\' order by token)) from public.ech_badge_demo_tokens');
 sql(readFileSync('migrations/20261208000100_badge_verified_name.sql','utf8'));
 const result=sql(`set role anon; select public.ech_badge_demo_status(repeat('a',64)); select public.ech_badge_demo_status(repeat('b',64)); select public.ech_badge_demo_status(repeat('c',64)); select public.ech_badge_demo_status(repeat('d',64)); select public.ech_badge_demo_status('bad');`).split('\n').map(JSON.parse);
 assert.deepEqual(result,[{status:'active',name:'Fictional Staff'},{status:'active',name:'Fictional Manager'},{status:'invalid'},{status:'invalid'},{status:'invalid'}]);
 assert.equal(sql('select md5(string_agg(subject_id::text||token||active::text,\',\' order by token)) from public.ech_badge_demo_tokens'),before);
 assert.equal(sql("select has_function_privilege('anon','public.ech_badge_demo_status(text)','execute')"),'t');
 console.log('PASS synthetic PostgreSQL staff/manager, invalid, email fallback, token preservation and anon ACL');
} finally {if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);rmSync(dir,{recursive:true,force:true});}
