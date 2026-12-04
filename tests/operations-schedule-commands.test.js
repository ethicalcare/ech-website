import test from 'node:test';
import assert from 'node:assert/strict';
import {commitScheduleCommand} from '../lib/admin/operations-schedule-commands.js';
import {productionOperationsEnvironment} from '../lib/admin/production-capabilities.js';

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const env=productionOperationsEnvironment({ECH_HOSTED_SCHEDULE_COMMANDS:'true',ECH_HOSTED_SCHEDULE_TASK_PLANS:'true'});
const current={member:{active:true,operational_role:'staff',revision:5},config:{base:'https://example.invalid',key:'fictional'},token:'fictional'};
const base={schema:1,operationId:id(1),visitId:id(2),visitRevision:3,membershipRevision:5};
const source={clientId:id(3),clientName:'Fictional client',service:'Home support',area:'Fictional area',instructionsVersion:1,instructionsSavedAt:'2026-11-01T00:00:00.000001Z',confirmedAt:'2026-11-01T00:01:00.000001Z',inquiryId:null,inquiryRevision:null,sourceToken:'a'.repeat(64)};
const create=(workerId,planned=false)=>({...base,visitRevision:0,command:{type:'create',clientId:id(3),workerId,service:'Home support',start:'2026-11-20T18:00:00.000Z',end:'2026-11-20T19:00:00.000Z',source,...(planned?{taskPlanToken:'b'.repeat(64)}:{})}});
const visit=(status='Assigned',revision=3)=>({id:id(2),clientId:id(3),workerId:status==='Open'?null:id(4),service:'Home support',start:'2026-11-20T18:00:00.000Z',end:'2026-11-20T19:00:00.000Z',status,revision});
const confirm={...base,command:{type:'confirm'}};
const manager={...current,member:{...current.member,operational_role:'manager'}};

test('manager cannot directly assign an Open visit or create staffed visits, planned or unplanned',async()=>{
 let calls=0;const fetcher=()=>{calls++;throw Error('unexpected provider dispatch');};
 for(const command of [{...base,command:{type:'assign',workerId:id(4),reason:'Direct staffing'}},create(id(4)),create(id(4),true)])
  await assert.rejects(commitScheduleCommand(manager,command,env,fetcher),{status:409,code:'schedule_conflict'});
 assert.equal(calls,0);
});

test('grandfathered assigned visit can confirm only when exact revision has no pending offer',async()=>{
 const paths=[];
 const fetcher=async(url,options)=>{
  const name=url.split('/').at(-1);paths.push(name);
  if(name==='ech_operations_schedule_visit'){
   assert.deepEqual(JSON.parse(options.body),{p_visit_id:id(2),p_expected_role:'staff',p_membership_revision:5});
   return Response.json(visit());
  }
  if(name==='ech_operations_visit_offer_read'){
   assert.deepEqual(JSON.parse(options.body),{p_visit_id:id(2),p_membership_revision:5});
   return Response.json({visitId:id(2),offer:null});
  }
  assert.equal(name,'ech_operations_visit_commit');
  assert.deepEqual(JSON.parse(options.body).p_envelope.command,{type:'confirm',visitId:id(2)});
  return Response.json({visit:visit('Confirmed',4),receipt:{operationId:id(1),expectedRevision:3,revision:4}});
 };
 assert.equal((await commitScheduleCommand(current,confirm,env,fetcher)).visit.status,'Confirmed');
 assert.deepEqual(paths,['ech_operations_schedule_visit','ech_operations_visit_offer_read','ech_operations_visit_commit']);
});

test('confirm fails closed for stale, Open, pending, unavailable or malformed reads',async()=>{
 const pending={id:id(5),visitId:id(2),workerId:id(4),deadline:'2026-11-19T18:00:00.000Z',status:'pending'};
 for(const [name,schedule,offer,expected] of [
  ['stale',visit('Assigned',4),null,'schedule_conflict'],
  ['open',visit('Open'),null,'unavailable'],
  ['pending',visit(),pending,'schedule_conflict'],
  ['malformed schedule',{...visit(),extra:true},null,'unavailable'],
  ['wrong schedule visit',{...visit(),id:id(6)},null,'unavailable'],
  ['malformed offer',visit(),{...pending,extra:true},'unavailable'],
  ['wrong offer visit',visit(),{...pending,visitId:id(6)},'unavailable'],
  ['offer read down',visit(),'down','unavailable'],
 ]){
  let writes=0;
  const fetcher=async url=>{
   if(url.endsWith('/ech_operations_schedule_visit'))return Response.json(schedule);
   if(url.endsWith('/ech_operations_visit_offer_read'))return offer==='down'?new Response(null,{status:503}):Response.json({visitId:id(2),offer});
   writes++;throw Error('commit dispatched');
  };
  await assert.rejects(commitScheduleCommand(current,confirm,env,fetcher),e=>{
   assert.equal(e.code,expected,name);return true;
  });
  assert.equal(writes,0,name);
 }
});

test('unassigned creation remains permitted without introducing a worker',async()=>{
 const command=create(null,true);let calls=0;
 const result=await commitScheduleCommand(manager,command,env,async(url)=>{
  calls++;assert.ok(url.endsWith('/ech_operations_visit_commit'));
  return Response.json({visit:{...visit('Open',1),start:command.command.start,end:command.command.end},receipt:{operationId:id(1),expectedRevision:0,revision:1}});
 });
 assert.equal(result.visit.workerId,null);assert.equal(calls,1);
});
