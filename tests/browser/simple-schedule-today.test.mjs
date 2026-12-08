import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const origin='https://ech-fixture.invalid';
const actor='10000000-0000-4000-8000-000000000001';
const draftId='70000000-0000-4000-8000-000000000001';
const assets=new Map(await Promise.all([['/admin/','index.html','text/html'],['/admin/admin.js','admin.js','text/javascript'],['/admin/admin.css','admin.css','text/css']].map(async([url,file,contentType])=>[url,{contentType,body:await readFile(new URL('../../dist/admin/'+file,import.meta.url))}])));
async function fixture(browser,{fixedNow=null,reads=true,simpleSchedule=false,scheduleStatus=200,holdSchedule=false,scheduleVisits=[],scheduleClients=[],role='manager',create=true,entry='daily',applicationAdmin=false,technicalAdmin=false,scheduleCommands=false,profile=false,partners=[],inquiries=[],scheduleStaff=[],inquirySave='reject',accountFixture=false}={}) {
 const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,serviceWorkers:'block'});
 let authorized=true,sessionMode='normal',holdSession=false,releaseSession;const sessionGate=new Promise(resolve=>{releaseSession=resolve;});const requests=[],unexpected=[],errors=[];let releaseSave,releaseSchedule;const saveGate=new Promise(resolve=>{releaseSave=resolve;});const scheduleGate=new Promise(resolve=>{releaseSchedule=resolve;});
 if(fixedNow!==null) await context.addInitScript(now=>{const RealDate=Date;globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}};},fixedNow);
 await context.addInitScript(id=>{Object.defineProperty(crypto,'randomUUID',{value:()=>id});},draftId);
 await context.route('**/*',async route=>{const r=route.request(),u=new URL(r.url());requests.push({method:r.method(),path:u.pathname,body:r.postData(),role:r.headers()['x-ech-schedule-role']});
  if(u.origin!==origin){unexpected.push(r.url());return route.abort();}
  if(assets.has(u.pathname)&&r.method()==='GET')return route.fulfill(assets.get(u.pathname));
  if(u.pathname==='/favicon.ico')return route.fulfill({status:204});
  if(u.pathname==='/api/admin/session'&&r.method()==='GET'&&holdSession)await sessionGate;
  if(u.pathname==='/api/admin/session'&&r.method()==='GET'&&sessionMode==='failed')return route.fulfill({status:503,json:{error:'fictional unavailable'}});
  if(u.pathname==='/api/admin/session'&&r.method()==='GET')return authorized?route.fulfill({json:{authenticated:true,principal:{id:actor,email:'fictional@ech-fixture.invalid',technicalAdmin,applicationAdmin,operationalRole:role},capabilities:[role==='staff'?'leads.read_assigned':'leads.read_all',...(create?['leads.create']:[]),...(applicationAdmin?['users.manage','backup.export']:[]),...(technicalAdmin?['admin.status']:[])],operationsFeatures:{reads,...(simpleSchedule?{simpleSchedule:true}:{}),scheduleCommands,scheduleRecurrence:false,visitActions:false}}}):route.fulfill({status:403,json:{error:'fixture denied'}});
  if(accountFixture&&u.pathname==='/api/admin/memberships'&&r.method()==='GET')return route.fulfill({json:{schema:1,items:[{userId:'10000000-0000-4000-8000-000000000002',email:'fictional-account@ech-fixture.invalid',displayName:'Fictional account',active:true,operationalRole:'staff',technicalAdmin:false,applicationAdmin:false,revision:1}]}});
  if(profile&&applicationAdmin&&u.pathname==='/api/admin/memberships'&&r.method()==='GET')return route.fulfill({json:{items:[{userId:actor,displayName:'Fictional staff member',active:true,operationalRole:'staff'}]}});
  if(profile&&u.pathname==='/api/admin/fictional-badge'&&!u.search&&r.method()==='GET')return route.fulfill({status:404,json:{error:{code:'not_found'}}});
  if(profile&&u.pathname==='/api/admin/staff-profile'&&u.searchParams.get('view')==='pending')return route.fulfill({json:{schema:1,pending:false}});
  if(['/api/admin/memberships','/api/admin/access-requests'].includes(u.pathname)&&r.method()==='GET')return route.fulfill({status:503,json:{error:{code:'unavailable',message:'Fictional unavailable'}}});
  if(profile&&u.pathname==='/api/admin/staff-profile'&&r.method()==='GET')return route.fulfill({json:{schema:1,profile:{id:actor,revision:1,name:'Fictional worker',workerType:'care_aide',availability:'Fictional original',vacationStart:'',vacationEnd:'',credentials:[]},pending:null}});
  if(profile&&u.pathname==='/api/admin/staff-profile'&&r.method()==='POST'){await saveGate;return route.fulfill({json:{status:'pending_review',submissionId:'80000000-0000-4000-8000-000000000001'}});}
  if(u.pathname==='/api/admin/staff-profile'&&r.method()==='GET')return route.fulfill({status:404,json:{error:{code:'not_found',message:'Fictional profile unavailable'}}});
  if(['/api/admin/inquiries','/api/admin/partners'].includes(u.pathname)&&r.method()==='GET')return route.fulfill({json:{schema:1,mode:'shared',items:u.pathname.endsWith('/partners')?partners:inquiries,nextCursor:null}});
  if(u.pathname==='/api/admin/operations'&&r.method()==='GET'&&u.searchParams.get('simpleSchedule')==='1')return route.fulfill({json:{schema:1,items:[],workers:[{id:'20000000-0000-4000-8000-000000000002',name:'Fictional staff'}],canWrite:role!=='staff'}});
  if(u.pathname==='/api/admin/operations'&&r.method()==='POST'&&u.searchParams.get('simpleSchedule')==='1'){await saveGate;return route.fulfill({status:502,json:{error:{code:'write_unconfirmed'}}});}
 if(u.pathname==='/api/admin/operations'&&r.method()==='GET'&&u.searchParams.has('from')){if(holdSchedule)await scheduleGate;if(scheduleStatus!==200)return route.fulfill({status:scheduleStatus,json:{error:'fictional unavailable'}});return route.fulfill({json:{schema:1,mode:'shared',visits:scheduleVisits,clients:scheduleClients,staff:role==='staff'?[{id:actor,name:'Fictional worker'}]:scheduleStaff}});}
  if(u.pathname==='/api/admin/logout'&&r.method()==='POST'){authorized=false;return route.fulfill({json:{ok:true}});}
  if(u.pathname==='/api/admin/inquiries'&&r.method()==='POST'){if(inquirySave==='pending')await saveGate;if(inquirySave!=='reject')return route.abort('failed');return route.fulfill({status:422,json:{error:'fictional no write'}});}
  unexpected.push(r.method()+' '+u.pathname+u.search);return route.abort();
 });
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message)); await page.goto(origin+'/admin/?view='+entry);await page.getByRole('heading',{name:entry==='daily'?'Today':'Operations',exact:true}).waitFor();
 return {context,page,requests,unexpected,errors,releaseSave,releaseSchedule,holdNextSession:()=>{holdSession=true;},releaseSession,setSessionMode:value=>{sessionMode=value;if(value==='changed')role='owner';},deny:()=>{authorized=false;}};
}
test('simple-only Today shortcut opens the simple schedule without claiming clinical visits',async()=>{
 const browser=await chromium.launch({headless:true});try{for(const width of [390,1200]){const f=await fixture(browser,{reads:false,simpleSchedule:true});try{
  const p=f.page;await p.setViewportSize({width,height:844});
  const today=p.getByRole('region',{name:'Today schedule'});await today.waitFor();
  assert.match(await today.innerText(),/clinical visits.*unavailable/i);
  assert.ok(await today.getByRole('button',{name:'Open simple schedule'}).isEnabled());
  if(width===390){const shortcut=p.getByRole('region',{name:'Today actions'}).getByRole('button',{name:/Simple schedule/});assert.ok(await shortcut.isEnabled());await shortcut.click();}
  else await today.getByRole('button',{name:'Open simple schedule'}).click();
  await p.getByRole('region',{name:'Simple schedule seven-day calendar'}).waitFor();
  assert.ok(f.requests.some(r=>r.path==='/api/admin/operations'&&r.method==='GET'));
  assert.equal(f.requests.filter(r=>r.method==='POST').length,0);assert.deepEqual(f.unexpected,[]);assert.deepEqual(f.errors,[]);
 }finally{await f.context.close();}}}finally{await browser.close();}
});

test('Today keeps schedule unavailable without either capability',async()=>{
 const browser=await chromium.launch({headless:true});try{const f=await fixture(browser,{reads:false,simpleSchedule:false});try{const p=f.page;const shortcut=p.getByRole('region',{name:'Today actions'}).getByRole('button',{name:/Visits Today/});assert.equal(await shortcut.isDisabled(),true);assert.match(await p.getByRole('region',{name:'Today schedule'}).innerText(),/Schedule is unavailable/);assert.equal(f.requests.filter(r=>r.path==='/api/admin/operations').length,0);assert.deepEqual(f.unexpected,[]);assert.deepEqual(f.errors,[]);}finally{await f.context.close();}}finally{await browser.close();}
});

test('desktop navigation cannot hide a retained simple appointment draft',async()=>{
 const browser=await chromium.launch({headless:true});try{const f=await fixture(browser,{reads:false,simpleSchedule:true});try{const p=f.page;await p.setViewportSize({width:1200,height:844});await p.getByRole('region',{name:'Today schedule'}).getByRole('button',{name:'Open simple schedule'}).click();await p.getByRole('button',{name:'Add appointment'}).click();const draft=p.getByLabel('Client label');await draft.fill('Fictional retained draft');await p.getByRole('navigation',{name:'Care Intake Hub navigation'}).getByRole('button',{name:'Today',exact:true}).click();assert.equal(await draft.isVisible(),true);assert.equal(await draft.inputValue(),'Fictional retained draft');assert.match(await p.getByRole('alert').innerText(),/resolve|finish/i);await p.locator('.quick-intake-button').click();assert.equal(await draft.isVisible(),true);await p.locator('.desktop-add-button').click();assert.equal(await draft.isVisible(),true);assert.equal(await draft.inputValue(),'Fictional retained draft');await p.locator('summary[aria-label="My account"]').click();await p.locator('.account-menu').getByRole('button',{name:'Sign out',exact:true}).click();assert.equal(await draft.isVisible(),true);assert.equal(await draft.inputValue(),'Fictional retained draft');assert.equal(f.requests.filter(r=>r.method==='POST').length,0);assert.deepEqual(f.unexpected,[]);assert.deepEqual(f.errors,[]);}finally{await f.context.close();}}finally{await browser.close();}
});

test('desktop navigation leaves an in-flight appointment request in place',async()=>{
 const browser=await chromium.launch({headless:true});try{const f=await fixture(browser,{reads:false,simpleSchedule:true});try{const p=f.page;await p.setViewportSize({width:1200,height:844});await p.getByRole('region',{name:'Today schedule'}).getByRole('button',{name:'Open simple schedule'}).click();await p.getByRole('button',{name:'Add appointment'}).click();await p.locator('form.simple-schedule__form select').selectOption('20000000-0000-4000-8000-000000000002');await p.getByLabel('Client label').fill('Fictional pending draft');await p.getByLabel('Service label').fill('Fictional support');await p.getByLabel('Start · Vancouver').fill('2026-12-09T09:00');await p.getByLabel('End · Vancouver').fill('2026-12-09T10:00');const request=p.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).searchParams.get('simpleSchedule')==='1');await p.getByRole('button',{name:'Save appointment'}).click();const first=await request;assert.equal(first.isNavigationRequest(),false);assert.equal(await p.getByRole('button',{name:'Retry exact schedule request'}).isDisabled(),true);await p.getByRole('navigation',{name:'Care Intake Hub navigation'}).getByRole('button',{name:'Today',exact:true}).click();assert.equal(await p.getByLabel('Client label').inputValue(),'Fictional pending draft');assert.equal(await p.getByLabel('Client label').isVisible(),true);assert.match(await p.getByRole('alert').innerText(),/resolve|finish/i);assert.equal(f.requests.filter(r=>r.method==='POST').length,1);const response=p.waitForResponse(r=>r.request()===first);f.releaseSave();assert.equal((await response).status(),502);await p.getByText(/result is unconfirmed/i).waitFor();assert.equal(await p.getByLabel('Client label').inputValue(),'Fictional pending draft');assert.equal(f.requests.filter(r=>r.method==='POST').length,1);assert.deepEqual(f.unexpected,[]);assert.deepEqual(f.errors,[]);}finally{f.releaseSave();await f.context.close();}}finally{await browser.close();}
});
