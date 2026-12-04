import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

// Entire app and API are served from a reserved, non-routable fixture origin.
// No real account is created, and the generated password never enters logs or files.
test('fictional Jamie Park signs in with password and sees only their own schedule and offer', {timeout:90000}, async()=>{
  const origin='https://ech-jamie-fixture.invalid';
  const jamie='10000000-0000-4000-8000-000000000024';
  const unrelated='10000000-0000-4000-8000-000000000025';
  const visitId='30000000-0000-4000-8000-000000000024';
  const clientId='20000000-0000-4000-8000-000000000024';
  const email='jamie.park@ech-jamie-fixture.invalid';
  const password=randomBytes(32).toString('base64url');
  const challengeToken=randomBytes(24).toString('base64url');
  const visit={id:visitId,clientId,workerId:jamie,service:'Home support',start:'2026-01-15T18:00:00.000Z',end:'2026-01-15T19:00:00.000Z',status:'Assigned',revision:2};
  const offer={id:'40000000-0000-4000-8000-000000000024',workerId:jamie,deadline:'2026-01-15T17:30:00.000Z',status:'pending'};
  const assets=new Map(await Promise.all([['/admin/','index.html','text/html'],['/admin/admin.js','admin.js','text/javascript'],['/admin/admin.css','admin.css','text/css']].map(async([path,file,contentType])=>[path,{contentType,body:await readFile(new URL('../../dist/admin/'+file,import.meta.url))}])));
  let signedIn=false,posts=0,sessionReads=0,ownReads=0,denials=0;
  const unexpected=[],errors=[];
  const browser=await chromium.launch({headless:true});
  try{
    const context=await browser.newContext({viewport:{width:390,height:660},hasTouch:true,serviceWorkers:'block'});
    await context.addInitScript(()=>{window.fixtureCheck=null;window.turnstile={render(_element,options){window.fixtureCheck=options;return 'fixture-widget';},remove(){window.fixtureCheck=null;}};});
    await context.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),q=url.searchParams,method=request.method();
      const json=(value,status=200)=>route.fulfill({status,json:value});
      if(url.origin!==origin){unexpected.push('off-origin request');return route.abort();}
      if(method==='GET'&&assets.has(url.pathname))return route.fulfill(assets.get(url.pathname));
      if(method==='GET'&&url.pathname==='/favicon.ico')return route.fulfill({status:204});
      if(method==='GET'&&url.pathname==='/api/admin/session'){
        sessionReads++;
        return json(signedIn?{authenticated:true,principal:{id:jamie,email,technicalAdmin:false,applicationAdmin:false,operationalRole:'staff'},capabilities:['leads.read_assigned'],operationsFeatures:{reads:true,scheduleCommands:true,scheduleRecurrence:false,visitActions:true}}:{authenticated:false,principal:null,capabilities:[],login:{method:'email_password',siteKey:'fictional-local-check'}});
      }
      if(method==='POST'&&url.pathname==='/api/admin/password'){
        posts++;
        const body=request.postDataJSON();
        // Never include the submitted body, password, or a request object in assertions.
        assert.equal(body.email,email);
        assert.equal(body.password===password,true,'generated fictional password was submitted');
        assert.equal(body.challengeToken===challengeToken,true,'local fictional security check was submitted');
        signedIn=true;
        return json({ok:true});
      }
      if(url.pathname==='/api/admin/operations'){
        const h=request.headers();
        if(h['x-ech-schedule-actor']!==jamie||h['x-ech-schedule-role']!=='staff'){
          denials++;return json({error:{code:'forbidden'}},403);
        }
        if(method==='GET'&&(q.has('scheduling')||q.has('commands')))return json({schema:1,enabled:true,membershipRevision:7});
        if(method==='GET'&&q.has('from')&&q.has('to')){
          ownReads++;
          return json({schema:1,mode:'shared',visits:[visit],clients:[{id:clientId,name:'Fictional Ada'}],staff:[{id:jamie,name:'Jamie Park'}]});
        }
        if(method==='GET'&&q.has('visitOffer')){
          if(q.get('visitId')!==visitId)return json({error:{code:'forbidden'}},403);
          return json({schema:1,visitId,offer:{...offer,visitId}});
        }
        if(method==='GET'&&q.has('scheduleVisit'))return q.get('scheduleVisit')===visitId?json({schema:1,visit}):json({error:{code:'forbidden'}},403);
        if(method==='GET'&&q.has('visit'))return q.get('visit')===visitId?json({visitId,revision:visit.revision,fields:{address:'Fictional address'},contactAuthority:'unknown',allergyStatus:'unknown'}):json({error:{code:'forbidden'}},403);
        if(method==='GET'&&q.has('report'))return q.get('report')===visitId?json({schema:1,visitId,visitRevision:visit.revision,reportRevision:0,versions:[],reviews:[]}):json({error:{code:'forbidden'}},403);
      }
      unexpected.push(method+' '+url.pathname+url.search);return route.abort();
    });
    const page=await context.newPage();page.setDefaultTimeout(10000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.clock.setFixedTime(new Date('2026-01-15T17:05:00.000Z'));
    await page.goto(origin+'/admin/?view=operations',{waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'Staff sign-in'}).waitFor();
    assert.equal(await page.getByRole('region',{name:'My day'}).count(),0);
    assert.equal(await page.getByText('Fictional Ada',{exact:true}).count(),0);
    assert.equal(posts,0);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.waitForFunction(()=>Boolean(window.fixtureCheck));
    await page.evaluate(token=>window.fixtureCheck.callback(token),challengeToken);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    const myDay=page.getByRole('region',{name:'My day',exact:true});
    await myDay.waitFor({state:'visible'});
    assert.equal(await page.getByRole('heading',{name:'Staff sign-in'}).count(),0);
    assert.equal(posts,1);
    assert.ok(sessionReads>=2,'session was checked before and after password sign-in');
    assert.ok(ownReads>0,'the staff schedule was fetched after sign-in');
    assert.equal(await page.getByText('Unrelated worker',{exact:true}).count(),0);
    await myDay.getByRole('button',{name:'Open current visit',exact:true}).tap();
    const panel=page.getByRole('region',{name:'Selected visit details',exact:true});
    await panel.getByRole('button',{name:'Accept offer',exact:true}).waitFor();
    await panel.getByText('Fictional Ada',{exact:true}).first().waitFor();
    for(const name of ['Send offer','Approve report','Return report'])assert.equal(await panel.getByRole('button',{name,exact:true}).count(),0);
    // A forged actor header cannot read another worker's schedule via the fixture API.
    const denied=await page.evaluate(async actor=>{
      const response=await fetch('/api/admin/operations?from=2026-01-15&to=2026-01-16',{headers:{'X-ECH-Schedule-Actor':actor,'X-ECH-Schedule-Role':'staff'}});
      return response.status;
    },unrelated);
    assert.equal(denied,403);
    assert.equal(denials,1);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});