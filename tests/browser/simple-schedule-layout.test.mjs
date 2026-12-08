import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {readFile, mkdir} from 'node:fs/promises';

const root=new URL('../../',import.meta.url);
const entry=`import React from 'react';import {createRoot} from 'react-dom/client';import {SimpleSchedule} from './admin-src/app/shared/SimpleSchedule';import './admin-src/app/shared/shared-schedule-calendar.css';const items=location.search.includes('populated')?[{id:'1',workerId:'1',client:'Fictional client',service:'Home support',start:'2026-12-09T17:00:00.000Z',end:'2026-12-09T18:00:00.000Z',revision:1}]:[];createRoot(document.getElementById('root')).render(<SimpleSchedule actor="fictional" role="manager" active={true} onHold={()=>{}} fetcher={async()=>Response.json({schema:1,items,workers:[{id:'1',name:'Fictional staff'}],canWrite:true})}/>);`;
const result=await build({stdin:{contents:entry,resolveDir:root.pathname,sourcefile:'fixture.tsx',loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic',outdir:'fixture'});
const script=result.outputFiles.find(x=>x.path.endsWith('.js')).text,css=result.outputFiles.find(x=>x.path.endsWith('.css')).text,base=await readFile(new URL('admin-src/app/base.css',root),'utf8');
test('simple schedule keeps seven aligned days and controls within the viewport',async()=>{
 const browser=await chromium.launch({headless:true});try{for(const width of [390,1440])for(const state of ['empty','populated']){
 const context=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'});try{const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!=='https://fixture.invalid')return r.abort();if(u.pathname==='/fixture.js')return r.fulfill({contentType:'text/javascript',body:script});return r.fulfill({contentType:'text/html',body:`<html><head><style>${base}\n${css}</style></head><body><main class="app-shell" style="display:block;padding:16px"><div id="root"></div></main><script src="/fixture.js"></script></body></html>`});});await page.goto('https://fixture.invalid/?'+state);await page.locator('input[type=date]').fill('2026-12-09');const calendar=page.getByRole('region',{name:'Simple schedule seven-day calendar'});await calendar.waitFor();const days=calendar.locator('section');assert.equal(await days.count(),7);if(state==='populated')await calendar.getByText('Fictional client').waitFor();else assert.equal(await calendar.getByText('No appointments').count(),7);const geometry=await days.evaluateAll(es=>es.map(e=>{let r=e.getBoundingClientRect();return {y:r.y,height:r.height};}));assert.ok(geometry.every(x=>Math.abs(x.y-geometry[0].y)<1&&Math.abs(x.height-geometry[0].height)<1),JSON.stringify({width,state,geometry}));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);if(process.env.SCHEDULE_EVIDENCE){await mkdir(process.env.SCHEDULE_EVIDENCE,{recursive:true});await page.screenshot({path:`${process.env.SCHEDULE_EVIDENCE}/${width}-${state}.png`,fullPage:true});}
 }finally{await context.close();}
 }}finally{await browser.close();}
});

// This fixture invokes the actual component and intercepts all network requests.
// Its in-memory provider models successful writes; it is not production persistence.
const interactiveEntry=`import React from 'react';import {createRoot} from 'react-dom/client';import {SimpleSchedule} from './admin-src/app/shared/SimpleSchedule';createRoot(document.getElementById('root')).render(<SimpleSchedule actor="fictional" role="manager" active={true} onHold={()=>{}} fetcher={fetch}/>);`;
const interactiveBuild=await build({stdin:{contents:interactiveEntry,resolveDir:root.pathname,sourcefile:'interactive.tsx',loader:'tsx'},bundle:true,write:false,format:'iife',jsx:'automatic'});
const interactiveScript=interactiveBuild.outputFiles[0].text;
async function interactiveFixture(browser,width){
 const context=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block'});
 const page=await context.newPage(),errors=[],commands=[],unexpected=[];
 const original={id:'10000000-0000-4000-8000-000000000001',workerId:'worker',client:'Fictional client',service:'Home support',start:'2026-12-09T17:00:00.000Z',end:'2026-12-09T18:00:00.000Z',revision:1};
 let rows=[original];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!=='https://fixture.invalid'){unexpected.push(request.url());return route.abort();}
  if(url.pathname==='/fixture.js')return route.fulfill({contentType:'text/javascript',body:interactiveScript});
  if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:`<html><head><style>${base}\n${css}</style></head><body><main class="app-shell" style="display:block;padding:16px"><div id="root"></div></main><script src="/fixture.js"></script></body></html>`});
  if(url.pathname==='/api/admin/operations'&&url.searchParams.get('simpleSchedule')==='1'){
   if(request.method()==='GET')return route.fulfill({json:{schema:1,items:rows,workers:[{id:'worker',name:'Fictional staff'}],canWrite:true}});
   if(request.method()==='POST'){
    const command=request.postDataJSON();commands.push(command);
    if(command.action==='create'){assert.equal(command.revision,0);rows=[...rows,{...command,revision:1}];}
    else {const current=rows.find(row=>row.id===command.id);assert.ok(current);assert.equal(command.revision,current.revision);rows=command.action==='cancel'?rows.filter(row=>row.id!==command.id):rows.map(row=>row.id===command.id?{...row,...command,revision:row.revision+1}:row);}
    return route.fulfill({json:{schema:1,id:command.id,revision:command.revision+1,cancelled:command.action==='cancel'}});
   }
  }
  unexpected.push(`${request.method()} ${url.pathname}${url.search}`);return route.abort();
 });
 await page.goto('https://fixture.invalid/');await page.getByLabel('First day (Vancouver)').fill('2026-12-09');
 await page.getByRole('region',{name:'Simple schedule seven-day calendar'}).getByText('Fictional client').waitFor();
 return {context,page,commands,errors,unexpected};
}

test('keyboard reaches and scrolls the seven-day calendar on a narrow viewport',async()=>{
 const browser=await chromium.launch({headless:true});try{const f=await interactiveFixture(browser,390);try{
  const {page}=f,calendar=page.getByRole('region',{name:'Simple schedule seven-day calendar'});
  await page.getByLabel('First day (Vancouver)').focus();
  for(let i=0;i<8&&!await calendar.evaluate(e=>e===document.activeElement);i++)await page.keyboard.press('Tab');
  assert.equal(await calendar.evaluate(e=>e===document.activeElement),true,'calendar must be reachable via Tab');
  assert.ok(await calendar.evaluate(e=>e.scrollWidth>e.clientWidth));
  for(let i=0;i<40;i++)await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(250);
  assert.ok(await calendar.evaluate(e=>e.scrollLeft>0),'ArrowRight must scroll the focused calendar');
  const bounds=await calendar.evaluate(e=>({left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right,day:e.querySelector('section:last-child').getBoundingClientRect().right}));
  assert.ok(bounds.day<=bounds.right+1,JSON.stringify(bounds));
  assert.deepEqual(f.commands,[]);assert.deepEqual(f.errors,[]);assert.deepEqual(f.unexpected,[]);
 }finally{await f.context.close();}}finally{await browser.close();}
});

test('populated schedule supports usable edit, create, and cancel forms at phone and desktop widths',async()=>{
 const browser=await chromium.launch({headless:true});try{for(const width of [390,1440]){const f=await interactiveFixture(browser,width);try{
  const {page,commands}=f,calendar=page.getByRole('region',{name:'Simple schedule seven-day calendar'});
  const card=calendar.locator('li').filter({hasText:'Fictional client'});
  await card.getByRole('button',{name:'Edit'}).click();
  const form=page.locator('form.simple-schedule__form');await form.getByText('Edit appointment').waitFor();
  assert.equal(await form.getByLabel('Staff').inputValue(),'worker');
  assert.equal(await form.getByLabel('Client label').inputValue(),'Fictional client');
  for(const field of await form.locator('input, select, button').all()){
   await field.scrollIntoViewIfNeeded();const box=await field.boundingBox();assert.ok(box&&box.x>=0&&box.x+box.width<=width+1,JSON.stringify({width,box}));
  }
  await form.getByLabel('Service label').fill('Fictional edited service');
  await form.getByRole('button',{name:'Save appointment'}).click();
  await calendar.getByText('Fictional edited service').waitFor();
  assert.equal(commands.length,1);assert.equal(commands[0].action,'edit');assert.equal(commands[0].id,'10000000-0000-4000-8000-000000000001');assert.equal(commands[0].revision,1);assert.equal(commands[0].service,'Fictional edited service');
  await page.getByRole('button',{name:'Add appointment'}).click();
  await form.getByLabel('Staff').selectOption('worker');await form.getByLabel('Client label').fill('Fictional new client');await form.getByLabel('Service label').fill('Fictional new service');
  await form.getByLabel('Start · Vancouver').fill('2026-12-09T11:00');await form.getByLabel('End · Vancouver').fill('2026-12-09T12:00');
  await form.getByRole('button',{name:'Save appointment'}).click();await calendar.getByText('Fictional new client').waitFor();
  assert.equal(commands.length,2);assert.equal(commands[1].action,'create');assert.equal(commands[1].workerId,'worker');assert.equal(commands[1].client,'Fictional new client');assert.equal(commands[1].start,'2026-12-09T18:00:00.000Z');assert.equal(commands[1].end,'2026-12-09T19:00:00.000Z');
  page.once('dialog',dialog=>dialog.accept());await calendar.locator('li').filter({hasText:'Fictional new client'}).getByRole('button',{name:'Cancel'}).click();
  await calendar.getByText('Fictional new client').waitFor({state:'detached'});assert.equal(commands.length,3);assert.equal(commands[2].action,'cancel');assert.equal(commands[2].id,commands[1].id);assert.equal(commands[2].revision,1);
  await page.getByRole('button',{name:'Reload'}).click();await calendar.getByText('Fictional edited service').waitFor();assert.equal(await calendar.getByText('Fictional new client').count(),0);
  assert.deepEqual(f.errors,[]);assert.deepEqual(f.unexpected,[]);
 }finally{await f.context.close();}}}finally{await browser.close();}
});