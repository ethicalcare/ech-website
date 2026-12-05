import test from 'node:test';
import assert from 'node:assert/strict';
import {handleAdmin} from '../lib/admin/handler.js';
const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222',visit='33333333-3333-4333-8333-333333333333';
const env={ADMIN_ORIGIN:'https://example.invalid',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'fictional-key'};
const win={start:'2090-01-02T18:00:00.000Z',end:'2090-01-02T20:00:00.000Z',kind:'unavailable'};
const conflict={visitId:visit,status:'Confirmed',start:'2090-01-02T18:30:00.000Z',end:'2090-01-02T19:30:00.000Z',reason:'unavailable_overlap'};
const body=(extra={})=>({action:'futureAvailability',id,expectedVersion:0,employmentType:'unclassified',windows:[win],...extra});
const req=(method='GET',path=`?id=${id}&view=futureAvailability`,payload)=>new Request(env.ADMIN_ORIGIN+'/api/admin/staff-profile'+path,{method,headers:{cookie:'__Host-ech-access=fictional',...(method==='POST'?{origin:env.ADMIN_ORIGIN,'content-type':'application/json'}:{})},...(method==='POST'?{body:JSON.stringify(payload)}:{})});
function fixture(role='staff',options={}){
 const calls=[];let snapshot={version:0,employmentType:'unclassified',windows:[],conflicts:[],secret:'never expose'};
 const fetcher=async(url,init={})=>{
  calls.push({url,body:init.body?JSON.parse(init.body):undefined,redirect:init.redirect});
  if(url.endsWith('/auth/v1/user'))return Response.json({id:role==='manager'?other:id,email:'fictional@example.invalid'});
  if(url.includes('/ech_memberships?'))return Response.json([{user_id:role==='manager'?other:id,active:true,operational_role:role==='manager'?'manager':'staff',application_admin:role==='manager',technical_admin:false,delegated_user_admin:false,...options.member}]);
  if(url.endsWith('/ech_session_active'))return Response.json(options.active!==false);
  if(url.endsWith('/ech_staff_future_availability_read_v2')){
    const value=options.read?options.read(snapshot):{...snapshot,conflicts:role==='manager'?snapshot.conflicts:null};
    return Response.json(value===null?null:{...value,cutoff:'2026-01-01T00:00:00+00:00',history:[],nextAfter:null});
  }
  if(url.endsWith('/ech_staff_future_availability_save_v2')){
    if(options.saveStatus)return Response.json({code:'PT409'}, {status:options.saveStatus});
    const request=JSON.parse(init.body);snapshot={version:snapshot.version+1,employmentType:request.p_employment_type,windows:request.p_windows,conflicts:[conflict]};
    return Response.json(options.receipt??{status:'saved',version:snapshot.version,employmentType:snapshot.employmentType,windows:snapshot.windows});
  }
  if(url.endsWith('/ech_staff_profile_store_read'))return Response.json({storageVersion:1,profile:{id,revision:1,name:'Fictional',workerType:'staff'},pending:null});
  throw new Error('Unexpected network call '+url);
 };
 return {calls,fetcher,run:(method,path,payload)=>handleAdmin('staff-profile',req(method,path,payload),env,fetcher)};
}
const rpcCalls=f=>f.calls.filter(c=>c.url.includes('/rpc/ech_staff_future_availability_'));
test('staff default read excludes manager-only conflicts and unknown database fields',async()=>{
 const f=fixture(),response=await f.run('GET');
 assert.equal(response.status,200);assert.deepEqual(await response.json(),{schema:1,id,version:0,employmentType:'unclassified',windows:[]});
 assert.deepEqual(rpcCalls(f).map(c=>c.body),[{p_staff:id,p_cutoff:null,p_after:null,p_version:null}]);assert(f.calls.every(c=>c.redirect==='manual'));
});
test('manager sees conflicting preserved visit only after scoped RPC, canonicalized timestamps',async()=>{
 const f=fixture('manager',{read:()=>({version:1,employmentType:'part_time',windows:[{start:'2090-01-02T18:00:00+00:00',end:'2090-01-02T20:00:00+00:00',kind:'unavailable'}],conflicts:[{...conflict,start:'2090-01-02T18:30:00+00:00'}],secret:'private'})});
 const result=await(await f.run()).json();assert.deepEqual(result,{schema:1,id,version:1,employmentType:'part_time',windows:[win],conflicts:[conflict]});
});
test('manager sees missing casual coverage reason and rejects unknown reasons without leaking them to staff',async()=>{
 const missing={...conflict,reason:'missing_available_coverage'};
 const manager=fixture('manager',{read:()=>({version:1,employmentType:'casual',windows:[],conflicts:[missing]})});
 assert.deepEqual((await(await manager.run()).json()).conflicts,[missing]);
 const invalid=fixture('manager',{read:()=>({version:1,employmentType:'casual',windows:[],conflicts:[{...missing,reason:'private'}]})});
 assert.equal((await invalid.run()).status,502);
 const staff=fixture('staff',{read:()=>({version:1,employmentType:'casual',windows:[],conflicts:[missing]})});
 assert.equal((await staff.run()).status,200);assert.equal('conflicts' in await(await staff.run()).json(),false);
});
test('staff save pins classification, verifies receipt and reads back the exact replacement',async()=>{
 const f=fixture(),response=await f.run('POST','',body());assert.equal(response.status,200);
 const result=await response.json();assert.deepEqual(result,{status:'saved',schema:1,id,version:1,employmentType:'unclassified',windows:[win]});
 assert.deepEqual(rpcCalls(f).map(c=>c.url.split('/').at(-1)),['ech_staff_future_availability_read_v2','ech_staff_future_availability_save_v2','ech_staff_future_availability_read_v2']);
 assert.deepEqual(rpcCalls(f)[1].body,{p_staff:id,p_expected_version:0,p_employment_type:'unclassified',p_windows:[win]});
});
test('manager classification and conflict readback do not mutate visit records',async()=>{
 const f=fixture('manager');const response=await f.run('POST','',body({employmentType:'part_time'}));
 assert.equal(response.status,200);const value=await response.json();assert.equal(value.employmentType,'part_time');assert.deepEqual(value.conflicts,[conflict]);
 assert.equal(f.calls.some(c=>c.url.includes('schedule_visits')),false);
});
test('invalid scope, revoked session and GET query tampering block future RPC',async()=>{
 for(const request of [req('GET',`?id=${other}&view=futureAvailability`),req('GET',`?id=${id}&view=futureAvailability&view=futureAvailability`),req('GET',`?id=${id}&view=futureAvailability&extra=1`)]){
  const f=fixture(),r=await handleAdmin('staff-profile',request,env,f.fetcher);assert.equal(r.status,request.url.includes(other)?403:400);assert.equal(rpcCalls(f).length,0);
 }
 const f=fixture('staff',{active:false});assert.equal((await f.run()).status,401);assert.equal(rpcCalls(f).length,0);
});
test('invalid commands are rejected before database RPC, including stale and malformed windows',async()=>{
 const wrong=[body({id:other}),body({employmentType:'contractor'}),body({expectedVersion:-1}),body({expectedVersion:1.5}),body({windows:[{...win,start:'2090-01-02T18:00:00Z'}]}),body({windows:[{...win,end:win.start}]}),body({windows:[win,win]}),body({windows:[{...win,actor:'forged'}]}),body({windows:Array(101).fill(win)}),body({actorId:other})];
 for(const payload of wrong){const f=fixture(),response=await f.run('POST','',payload);assert.equal(response.status,payload.id===other?403:400);assert.equal(rpcCalls(f).length,0);}
});
test('staff cannot classify employment and optimistic pin blocks stale writes',async()=>{
 const classified=fixture('staff',{read:s=>({...s,employmentType:'part_time',conflicts:null})});
 assert.equal((await classified.run('POST','',body({employmentType:'full_time'}))).status,403);assert.equal(rpcCalls(classified).length,1);
 const stale=fixture('staff',{read:s=>({...s,version:2,conflicts:null})});
 assert.equal((await stale.run('POST','',body())).status,409);assert.equal(rpcCalls(stale).length,1);
 const denial=fixture('manager',{saveStatus:403});assert.equal((await denial.run('POST','',body())).status,403);
 const conflictFixture=fixture('manager',{saveStatus:409});assert.equal((await conflictFixture.run('POST','',body())).status,409);
});
test('bad database read or unconfirmed write fails closed',async()=>{
 const missing=fixture('manager',{read:()=>null});assert.equal((await missing.run()).status,404);
 const malformed=fixture('manager',{read:()=>({version:0,employmentType:'unclassified',windows:[{...win,kind:'PRIVATE'}],conflicts:[]})});assert.equal((await malformed.run()).status,502);
 const receipt=fixture('manager',{receipt:{status:'saved',version:7}});const r=await receipt.run('POST','',body());assert.equal(r.status,502);assert.equal((await r.json()).error.code,'write_unconfirmed');
});
test('existing profile GET, pending view and normal save still route to original RPC',async()=>{
 const f=fixture('manager');for(const path of [`?id=${id}`,`?id=${id}&view=pending`])assert.equal((await f.run('GET',path)).status,200);
 assert.equal((await f.run('POST','',{action:'save',id,expectedRevision:0,changes:{availability:'Monday'}})).status,409);
 assert.equal(rpcCalls(f).length,0);assert.equal(f.calls.filter(c=>c.url.endsWith('ech_staff_profile_store_read')).length,3);
});
