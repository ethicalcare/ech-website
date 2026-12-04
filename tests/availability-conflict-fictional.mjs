// Private, disposable PostgreSQL fixture only; no hosted database accepted.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs';

import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fictionalSources} from './operations-final-schema-plan.js';
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));env.LC_ALL='C';
const bin=cmd=>`/opt/homebrew/opt/postgresql@18/bin/${cmd}`;
function run(cmd,args,input){const p=spawnSync(bin(cmd),args,{input,encoding:'utf8',env,timeout:120000});assert.ifError(p.error);assert.equal(p.status,0,p.stderr+(cmd==='pg_ctl'&&p.status!==0&&existsSync(args[args.indexOf('-l')+1])?readFileSync(args[args.indexOf('-l')+1],'utf8'):''));return p.stdout.trim();}
for(const cmd of ['initdb','pg_ctl','psql'])run(cmd,['--version']);
const root=mkdtempSync(join(process.env.TMPDIR||'/tmp','ea-')),data=join(root,'data');let started=false,stopped=false;
const sql=q=>run('psql',['-XqAt','-h',root,'-p','5432','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],q);
const owner=randomUUID(),worker=randomUUID(),client=randomUUID(),visit=randomUUID();
try{
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
 run('pg_ctl',['-D',data,'-l',join(root,'server.log'),'-o',`-k '${root}' -p 5432 -c listen_addresses=''`,'-w','start']);started=true;
 sql(`create role anon;create role authenticated;create role supabase_auth_admin;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb,banned_until timestamptz,deleted_at timestamptz,is_anonymous boolean default false);
 create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id),not_after timestamptz,created_at timestamptz not null default now());create table auth.identities(user_id uuid,provider text,identity_data jsonb);
 grant usage on schema auth,public to anon,authenticated,service_role;create function auth.jwt() returns jsonb language sql stable as $$select current_setting('request.jwt.claims',true)::jsonb$$;create function auth.uid() returns uuid language sql stable as $$select (auth.jwt()->>'sub')::uuid$$;
 insert into auth.users(id,email,email_confirmed_at) values('${owner}','owner@example.invalid',now());`);
 for(const source of fictionalSources(owner))sql(source.sql);
 const migration='migrations/20261203000100_availability_conflicts.sql';assert.ok(existsSync(migration),'Reviewed migration is required');
 if(!fictionalSources(owner).some(s=>s.file===migration))sql(readFileSync(migration,'utf8'));
 // Seed an already-committed fictional visit. Replica mode is used only during
 // setup to model legacy committed data, never during the operation under test.
 sql(`insert into public.ech_schedule_workers(id,name) values('${worker}','Fictional worker');insert into public.ech_schedule_clients(id,name) values('${client}','Fictional client');
 insert into public.ech_schedule_worker_availability values('${worker}','2027-01-01 09:00+00','2027-01-01 17:00+00');
 set session_replication_role=replica;insert into public.ech_schedule_visits(id,client_id,worker_id,service,starts_at,ends_at,status) values('${visit}','${client}','${worker}','Home support','2027-01-01 10:00+00','2027-01-01 11:00+00','Confirmed');set session_replication_role=origin;`);
 sql(`update public.ech_schedule_worker_availability set starts_at='2027-01-01 12:00+00' where worker_id='${worker}';`);
 assert.equal(sql(`select worker_id||':'||status from public.ech_schedule_visits where id='${visit}'`),`${worker}:Confirmed`);
 assert.equal(sql(`select count(*) from public.ech_schedule_availability_conflicts where visit_id='${visit}'`),'1');
 assert.equal(sql(`select has_table_privilege('authenticated','public.ech_schedule_availability_conflicts','select')`),'f');
 assert.equal(sql(`select count(*) from public.ech_schedule_availability_conflicts where visit_id='${visit}' and status='Confirmed'`),'1');
 sql(`do $$ begin begin insert into public.ech_schedule_worker_availability values('${worker}','2027-01-01 13:00+00','2027-01-01 14:00+00'); set constraints all immediate; raise exception 'Overlapping windows were accepted'; exception when sqlstate 'PT409' then null; end; end $$;`);
 sql(`update public.ech_schedule_worker_availability set starts_at='2027-01-01 09:00+00' where worker_id='${worker}';`);
 assert.equal(sql(`select count(*) from public.ech_schedule_availability_conflicts where visit_id='${visit}'`),'0');
 assert.equal(sql(`select worker_id||':'||status from public.ech_schedule_visits where id='${visit}'`),`${worker}:Confirmed`);
 console.log('PASS changed availability retains assignment, exposes and resolves conflict; overlap and ACL checks pass');
}finally{if(started){run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);stopped=true;}if(!started||stopped)rmSync(root,{recursive:true,force:true});}
