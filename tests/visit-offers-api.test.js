import test from 'node:test';
import assert from 'node:assert/strict';
import {readOperations} from '../lib/admin/operations-read-dispatch.js';
import {writeOperations,operationsCommandLimit} from '../lib/admin/operations-write-dispatch.js';
import {handleAdmin} from '../lib/admin/handler.js';

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const actor=id(1),visitId=id(2),worker=id(3),operation=id(4),offerId=id(5);
const deadline='2026-12-31T12:00:00.000Z';
const env={ECH_HOSTED_OPERATIONS_READS:'true',ECH_HOSTED_OPERATIONS_WRITES:'true',ECH_HOSTED_SCHEDULE_COMMANDS:'true'};
const current=role=>({principal:{id:actor,operationalRole:role},member:{active:true,operational_role:role,revision:5},
  config:{base:'https://fixture.invalid',key:'fictional-key'},token:'fictional-token'});
const request=(query,role='manager',method='GET',headers={})=>new Request('https://fixture.invalid/api/admin/operations?'+query,
  {method,headers:{'x-ech-schedule-actor':actor,'x-ech-schedule-role':role,...headers}});
const query='visitOffer=1&visitId='+visitId+'&membershipRevision=5';
const body=(type='offer')=>({schema:1,operationId:operation,visitId,visitRevision:7,membershipRevision:5,
  command:type==='offer'?{type,workerId:worker,deadline}:{type,offerId}});
const visit=(type)=>({id:visitId,clientId:id(6),workerId:['decline_offer','expire_offer','withdraw_offer','cancel_offer'].includes(type)?null:worker,
  service:'Home support',start:'2027-01-01T17:00:00.000Z',end:'2027-01-01T18:00:00.000Z',
  status:type==='accept_offer'?'Confirmed':type==='cancel_offer'?'Cancelled':['decline_offer','expire_offer','withdraw_offer'].includes(type)?'Open':'Assigned',revision:8});
const result=type=>({visit:visit(type),offerId:type==='offer'?operation:offerId,
  receipt:{operationId:operation,expectedRevision:7,revision:8}});
const readResult={visitId,offer:{id:offerId,visitId,workerId:worker,deadline,status:'pending'}};
const noFetch=()=>assert.fail('Unexpected offer RPC');
const provider=(value,check)=>async(url,options)=>{
  assert.equal(new URL(url).pathname,check.path);
  assert.equal(options.method,'POST');assert.equal(options.redirect,'manual');assert.equal(options.cache,'no-store');
  assert.equal(options.headers.apikey,'fictional-key');assert.equal(options.headers.Authorization,'Bearer fictional-token');
  check.body(JSON.parse(options.body));return Response.json(value);
};

test('read requires schedule write admission, exact selector, header pins and live membership revision',async()=>{
  assert.match(visitId,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(new URL(request(query).url).searchParams.size,3);
  const p=new URL(request(query).url).searchParams;
  assert.deepEqual([...p.entries()],[['visitOffer','1'],['visitId',visitId],['membershipRevision','5']]);
  assert.equal([...p.keys()].some(key=>!['visitOffer','membershipRevision','visitId'].includes(key)||p.getAll(key).length!==1),false);
  for(const switches of [{},{ECH_HOSTED_SCHEDULE_COMMANDS:true},{ECH_HOSTED_SCHEDULE_COMMANDS:'true'},
    {ECH_HOSTED_SCHEDULE_COMMANDS:'true',ECH_HOSTED_OPERATIONS_WRITES:'true'}]){
    const enabled=switches.ECH_HOSTED_SCHEDULE_COMMANDS==='true' && switches.ECH_HOSTED_OPERATIONS_WRITES==='true';
    const e={ECH_HOSTED_OPERATIONS_READS:'true',...switches};
    if(!enabled)await assert.rejects(readOperations(current('staff'),request(query,'staff'),noFetch,e),x=>x.status===405);
  }
  for(const q of [query+'&extra=1',query+'&visitId='+visitId,'visitOffer=0&visitId='+visitId+'&membershipRevision=5',
    'visitOffer=1&visitId='+visitId.replace('8000','A000')+'&membershipRevision=5'])
    await assert.rejects(readOperations(current('staff'),request(q,'staff'),noFetch,env),x=>x.status===400);
  await assert.rejects(readOperations(current('staff'),request(query.replace('Revision=5','Revision=4'),'staff'),noFetch,env),x=>x.status===409);
  await assert.rejects(readOperations(current('staff'),request(query,'manager'),noFetch,env),x=>x.status===409);
  await assert.rejects(readOperations(current('staff'),request(query,'staff','GET',{'x-ech-schedule-actor':id(99)}),noFetch,env),x=>x.status===409);
  const r=await handleAdmin('operations',request(query),{...env,ADMIN_ORIGIN:'https://fixture.invalid',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'fictional-key'},noFetch);
  assert.equal(r.status,401); // Dispatch cannot stand in for canonical session authentication.
});

test('canonical HTTP session permits scoped offer read only after authentication',async()=>{
  const full={...env,ADMIN_ORIGIN:'https://fixture.invalid',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'fictional-key'};
  const calls=[];
  const fetcher=async(url,options)=>{
    const path=new URL(url).pathname;calls.push(path);
    if(path==='/auth/v1/user')return Response.json({id:actor,email:'fictional@example.invalid'});
    if(path==='/rest/v1/ech_memberships')return Response.json([{user_id:actor,active:true,operational_role:'staff',revision:5}]);
    if(path==='/rest/v1/rpc/ech_session_active')return Response.json(true);
    assert.equal(path,'/rest/v1/rpc/ech_operations_visit_offer_read');
    assert.deepEqual(JSON.parse(options.body),{p_visit_id:visitId,p_membership_revision:5});
    return Response.json(readResult);
  };
  const r=await handleAdmin('operations',request(query,'staff','GET',{cookie:'__Host-ech-access=fictional-token'}),full,fetcher);
  assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'no-store');
  assert.deepEqual(await r.json(),{schema:1,...readResult});
  assert.deepEqual(calls,['/auth/v1/user','/rest/v1/ech_memberships','/rest/v1/rpc/ech_session_active','/rest/v1/rpc/ech_operations_visit_offer_read']);
});


test('read scopes RPC to exact visit and membership, rejects unscoped or malformed data',async()=>{
  const check={path:'/rest/v1/rpc/ech_operations_visit_offer_read',body:v=>assert.deepEqual(v,{p_visit_id:visitId,p_membership_revision:5})};
  assert.deepEqual(await readOperations(current('staff'),request(query,'staff'),provider(readResult,check),env),{schema:1,...readResult});
  assert.deepEqual(await readOperations(current('manager'),request(query),provider({visitId,offer:null},check),env),{schema:1,visitId,offer:null});
  for(const value of [null,{}, {...readResult,visitId:id(99)},
    {...readResult,offer:{...readResult.offer,visitId:id(99)}},
    {...readResult,offer:{...readResult.offer,status:'accepted'}},
    {...readResult,offer:{...readResult.offer,offeredBy:id(99)}},
    {...readResult,offer:{...readResult.offer,workerId:null}}])
    await assert.rejects(readOperations(current('staff'),request(query,'staff'),provider(value,check),env),x=>x.status===503);
});

test('all offer actions send exact SQL envelope and validate receipt without inventing readback',async()=>{
  assert.equal(operationsCommandLimit(request('visitOffer=1','manager','POST')),8192);
  for(const type of ['offer','accept_offer','decline_offer','expire_offer','withdraw_offer','cancel_offer']){
    const role=['offer','expire_offer','withdraw_offer','cancel_offer'].includes(type)?'manager':'staff';
    const check={path:'/rest/v1/rpc/ech_operations_visit_offer',body:v=>assert.deepEqual(v,{p_envelope:{schema:2,
      operationId:operation,expectedRevision:7,expectedRole:role,membershipRevision:5,
      command:{type,visitId,...(type==='offer'?{workerId:worker,deadline}:{offerId})}}})};
    assert.deepEqual(await writeOperations(current(role),request('visitOffer=1',role,'POST'),body(type),env,provider(result(type),check)),result(type));
  }
});

test('write denies wrong roles, malformed payloads, stale membership and disabled gates before RPC',async()=>{
  const req=request('visitOffer=1','manager','POST');
  await assert.rejects(writeOperations(current('manager'),req,body(),{...env,ECH_HOSTED_SCHEDULE_COMMANDS:true},noFetch),x=>x.status===405);
  await assert.rejects(writeOperations(current('manager'),req,body(),{...env,ECH_HOSTED_OPERATIONS_WRITES:false},noFetch),x=>x.status===405);
  await assert.rejects(writeOperations(current('staff'),request('visitOffer=1','staff','POST'),body(),env,noFetch),x=>x.status===403);
  await assert.rejects(writeOperations(current('staff'),request('visitOffer=1','staff','POST'),body('cancel_offer'),env,noFetch),x=>x.status===403);
  await assert.rejects(writeOperations(current('manager'),req,body('accept_offer'),env,noFetch),x=>x.status===403);
  await assert.rejects(writeOperations(current('manager'),req,{...body(),membershipRevision:4},env,noFetch),x=>x.status===409);
  for(const malformed of [{...body(),extra:1},{...body(),command:{...body().command,visitId}},
    {...body(),command:{...body().command,deadline:'not-a-date'}},
    {...body(),operationId:operation.replace('8000','A000')},
    {...body(),visitRevision:Number.MAX_SAFE_INTEGER},
    {...body(),command:{type:'decline_offer',offerId,workerId:worker}}]){
    const role=malformed.command.type==='decline_offer'?'staff':'manager';
    await assert.rejects(writeOperations(current(role),request('visitOffer=1',role,'POST'),malformed,env,noFetch),x=>x.status===400);
  }
  for(const q of ['visitOffer=1&extra=1','visitOffer=0','visitOffer=1&visitOffer=1'])
    assert.throws(()=>operationsCommandLimit(request(q,'manager','POST')),x=>x.status===400);
});

test('unknown write result stays unconfirmed; upstream denials do not disclose private payloads',async()=>{
  const req=request('visitOffer=1','manager','POST');
  for(const bad of [{...result('offer'),offerId:id(99)},
    {...result('offer'),receipt:{...result('offer').receipt,revision:9}},
    {...result('offer'),visit:{...visit('offer'),workerId:id(99)}}])
    await assert.rejects(writeOperations(current('manager'),req,body(),env,provider(bad,{path:'/rest/v1/rpc/ech_operations_visit_offer',body:()=>{}})),x=>x.status===502&&x.code==='write_unconfirmed');
  for(const status of [400,401,403,409,412]){
    const fetcher=async()=>Response.json({secret:'private-marker'},{status});
    await assert.rejects(writeOperations(current('manager'),req,body(),env,fetcher),x=>x.status===status&&!x.message.includes('private-marker'));
  }
  await assert.rejects(writeOperations(current('manager'),req,body(),env,async()=>{throw Error('network');}),x=>x.status===502&&x.code==='write_unconfirmed');
  await assert.rejects(readOperations(current('manager'),request(query),async()=>{throw Error('network');},env),x=>x.status===503);
});
