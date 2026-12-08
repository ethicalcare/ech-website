# Fictional local PostgreSQL contract probe. Never connects to a hosted service.
import os, pathlib, subprocess, tempfile, shutil
B=pathlib.Path('/opt/homebrew/opt/postgresql@18/bin')
root=pathlib.Path(os.environ['TMPDIR']); d=pathlib.Path(tempfile.mkdtemp(prefix='ech-simple-',dir=root)); data=d/'data'; sock=d/'s';sock.mkdir()
env={**os.environ,'LC_ALL':'C'}
def run(args,**kw): return subprocess.run([str(x) for x in args],env=env,check=True,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,**kw)
def sql(s,check=True):
 p=subprocess.run([str(B/'psql'),'-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-h',str(sock),'-p','56432','-U','postgres','-d','postgres'],input=s,text=True,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 if check and p.returncode: raise RuntimeError(p.stderr)
 return p
try:
 run([B/'initdb','-D',data,'-U','postgres','--auth=trust','--no-locale'])
 run([B/'pg_ctl','-D',data,'-l',d/'server.log','-o',f"-k {sock} -h '' -p 56432",'-w','start'])
 sql('''create role anon;create role authenticated;create role service_role;create schema auth;
 create table public.ech_memberships(user_id uuid primary key,display_name text,active boolean,operational_role text,revision bigint);
 create table auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
 create table auth.users(id uuid primary key,deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
 create table public.ech_sessions(user_id uuid,session_id uuid,revoked_at timestamptz,expires_at timestamptz,created_at timestamptz);
 create table public.ech_access_requests(user_id uuid);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.actor',true),'')::uuid$$;
 create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('sub',current_setting('test.actor',true),'session_id',current_setting('test.sid',true),'exp',extract(epoch from now()+interval '1 hour')::bigint)$$;
 create function public.ech_session_active() returns boolean language sql stable security definer as $$select true$$;
 insert into public.ech_memberships values ('10000000-0000-4000-8000-000000000001','Manager',true,'manager',1),('20000000-0000-4000-8000-000000000002','Staff A',true,'staff',1),('30000000-0000-4000-8000-000000000003','Staff B',true,'staff',1);
 insert into auth.sessions values ('40000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001',null),('50000000-0000-4000-8000-000000000005','20000000-0000-4000-8000-000000000002',null),('60000000-0000-4000-8000-000000000006','30000000-0000-4000-8000-000000000003',null);
 insert into auth.users select user_id,null,false,null from public.ech_memberships;
 insert into public.ech_sessions select user_id,id,null,now()+interval '1 day',now() from auth.sessions;''')
 migration=pathlib.Path('migrations/20261208000200_simple_schedule.sql').read_text();sql(migration)
 base="set role authenticated; select set_config('test.actor','%s',false);select set_config('test.sid','%s',false);"
 manager=base%('10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000004')
 a=base%('20000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000005')
 b=base%('30000000-0000-4000-8000-000000000003','60000000-0000-4000-8000-000000000006')
 payload='{"operationId":"70000000-0000-4000-8000-000000000007","id":"80000000-0000-4000-8000-000000000008","revision":0,"workerId":"20000000-0000-4000-8000-000000000002","client":"Fictional","service":"Support","start":"2026-12-09T17:00:00.000Z","end":"2026-12-09T18:00:00.000Z"}'
 call="select public.ech_simple_schedule('create','manager',1,'"+payload+"'::jsonb);"
 assert '"revision": 1' in sql(manager+call).stdout
 assert '"revision": 1' in sql(manager+call).stdout
 window="'{\"from\":\"2026-12-09T00:00:00.000Z\",\"to\":\"2026-12-10T00:00:00.000Z\"}'::jsonb"
 assert 'Fictional' in sql(a+"select public.ech_simple_schedule('list','staff',1,"+window+");").stdout
 assert 'Fictional' not in sql(b+"select public.ech_simple_schedule('list','staff',1,"+window+");").stdout
 assert sql(a+"select public.ech_simple_schedule('create','staff',1,'"+payload+"'::jsonb);",False).returncode!=0
 edit=payload.replace('70000000-0000-4000-8000-000000000007','90000000-0000-4000-8000-000000000009').replace('"revision":0','"revision":1').replace('Fictional','Fictional edited')
 assert '"revision": 2' in sql(manager+"select public.ech_simple_schedule('edit','manager',1,'"+edit+"'::jsonb);").stdout
 cancel='{"operationId":"a0000000-0000-4000-8000-000000000010","id":"80000000-0000-4000-8000-000000000008","revision":2}'
 assert '"cancelled": true' in sql(manager+"select public.ech_simple_schedule('cancel','manager',1,'"+cancel+"'::jsonb);").stdout
 assert 'Fictional' not in sql(a+"select public.ech_simple_schedule('list','staff',1,"+window+");").stdout
 assert sql("select count(*) from public.ech_simple_schedule_events;").stdout.strip()=='3'
 print('PASS: exact migration installed; manager create/replay/edit/cancel, own staff read, other staff isolation, staff write denial, history retained. Fictional auth/session stub, PostgreSQL 18.')
finally:
 if (data/'postmaster.pid').exists():
  subprocess.run([str(B/'pg_ctl'),'-D',str(data),'-m','immediate','-w','stop'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 shutil.rmtree(d,ignore_errors=True)
