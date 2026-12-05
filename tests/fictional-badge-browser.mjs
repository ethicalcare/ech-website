// Disposable local PostgreSQL only; all identities are fictional.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {verifyFictionalBadge} from '../functions/api/fictional-badge-status.js';
const root=mkdtempSync(join(tmpdir(),'ech-badge-')),data=join(root,'db'),socket=root,port='56439';
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));env.LC_ALL='C';
const bin=n=>'/opt/homebrew/opt/postgresql@18/bin/'+n;
function run(n,args,input,ok=true){const r=spawnSync(bin(n),args,{input,encoding:'utf8',env,timeout:60000});assert.ifError(r.error);if(ok)assert.equal(r.status,0,r.stderr);else assert.notEqual(r.status,0);return r.stdout.trim();}
const sql=(s,ok=true)=>run('psql',['-XqAt','-h',socket,'-p',port,'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1'],s,ok);
let started=false;
try {
 run('initdb',['-D',data,'-U','postgres','-A','trust','--no-locale','--encoding=UTF8']);
 run('pg_ctl',['-D',data,'-l',join(root,'log'),'-o',`-k '${socket}' -p ${port} -c listen_addresses=''`,'-w','start']);started=true;
 sql(readFileSync('tests/staff-profile-storage-fixture.sql','utf8').split('\n').slice(0,9).join('\n'));
 const admin=`set role authenticated; set fixture.actor='22222222-2222-4222-8222-222222222222'; set fixture.session_active='on';`;
 const staff=`set role authenticated; set fixture.actor='11111111-1111-4111-8111-111111111111'; set fixture.session_active='on';`;
 const subject='11111111-1111-4111-8111-111111111111';
 sql(`${admin} select public.ech_staff_profile_store_write('${subject}',0,'initialized',null);`);
 sql(readFileSync('migrations/20261204000100_fictional_badge.sql','utf8'));
 const status=t=>JSON.parse(sql(`set role anon; select public.ech_badge_demo_status('${t}');`));
 sql(`${admin} select public.ech_badge_demo_write('${subject}','issue',0,'${randomUUID()}');`,false);
 assert.deepEqual(status('0'.repeat(64)),{status:'invalid'});
 sql('update public.ech_badge_demo_config set enabled=true;');
 sql(`${staff} select public.ech_badge_demo_write('${subject}','issue',0,'${randomUUID()}');`,false);
 sql(`${admin} set fixture.session_active='off'; select public.ech_badge_demo_write('${subject}','issue',0,'${randomUUID()}');`,false);
 let version=0;const command=action=>{const operation=JSON.parse(sql(`${admin} select public.ech_badge_demo_write('${subject}','prepare-${action}',${version},null);`)).operationId;return JSON.parse(sql(`${admin} select public.ech_badge_demo_write('${subject}','${action}',${version++},'${operation}');`));};const issue=()=>command('issue').token;
 let unavailable=false;
 const server=createServer(async (req,res)=>{
  try {
   if(req.url==='/api/fictional-badge-status'){
    const chunks=[];for await(const c of req)chunks.push(c);
    const request=new Request('http://127.0.0.1/api/fictional-badge-status',{method:req.method,headers:req.headers,body:Buffer.concat(chunks)});
    const response=await verifyFictionalBadge(request,{ECH_FICTIONAL_BADGE_ENABLED:'true',ADMIN_ORIGIN:'https://example.com',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'fixture'},async (_url,options)=>{
     if(unavailable)throw new Error('fixture backend down');
     const token=JSON.parse(options.body).p_token;assert.match(token,/^[0-9a-f]{64}$/);
     return new Response(JSON.stringify(status(token)),{headers:{'content-type':'application/json'}});
    });
    const body=await response.text();const projection=JSON.parse(body);
    assert.deepEqual(Object.keys(projection),['status']);
    assert.ok(['active','invalid','unavailable'].includes(projection.status));
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(body);return;
   }
   const file=req.url==='/fictional-badge/'?'site/fictional-badge/index.html':req.url==='/fictional-badge/scan.js'?'site/fictional-badge/scan.js':null;
   if(!file){res.writeHead(404).end();return;}
   res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':'text/html','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end(readFileSync(file));
  }catch(e){console.error(e);res.writeHead(500).end();}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let browser;
 try {
  browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
  const page=await browser.newPage();const base=`http://127.0.0.1:${server.address().port}/fictional-badge/`;
  const observed=[];
  page.on('response', response=>{if(response.url().endsWith('/api/fictional-badge-status')) observed.push(response);});
  const expectStatus=async text=>{await page.waitForFunction(t=>document.querySelector('#status')?.textContent===t,text,{timeout:10000});};
  const first=issue();const url=base+'#'+first;
  const response=await page.goto(url);assert.equal(response.headers()['cache-control'],'no-store');await expectStatus('Active badge.');
  assert.match(await page.locator('main').innerText(),/Status alone does not establish personal identity/);
  assert.match(await page.locator('main').innerText(),/778-903-5683/);
  const visible=await page.locator('main').innerText();
  assert.doesNotMatch(visible,/Fictional staff|11111111-1111-4111-8111-111111111111|fictional demonstration/i);
  assert.equal(await page.locator('main a').count(),1);
  assert.equal(await page.locator('main a').getAttribute('href'),'tel:7789035683');
  command('revoke');
  const apiResponse=page.waitForResponse(r=>r.url().endsWith('/api/fictional-badge-status'));
  await page.reload();const api=await apiResponse;assert.equal(api.headers()['cache-control'],'no-store');await expectStatus('Invalid badge link.');
  await page.goto(base+'#'+'0'.repeat(64));await expectStatus('Invalid badge link.');
  const second=issue();assert.notEqual(first,second);
  await page.goto(base+'#'+second);await expectStatus('Active badge.');
  unavailable=true;await page.locator('#recheck').click();await expectStatus('Status unavailable.');unavailable=false;
  await page.goto(url);await expectStatus('Invalid badge link.');
  assert.ok(observed.length>=6, 'each lifecycle check reaches the status endpoint');
  for(const response of observed){
   assert.equal(response.request().method(),'POST');
   assert.equal(response.headers()['cache-control'],'no-store');
  }
  console.log('PASS same browser: issue, active, revoke, reload same link invalid, invalid token, reissue active, old link invalid; every observed API response no-store and status-only');
 } finally {if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
} finally {if(started)run('pg_ctl',['-D',data,'-m','immediate','-w','stop']);else {try{console.error(readFileSync(join(root,'log'),'utf8'));}catch{}} rmSync(root,{recursive:true,force:true});}
