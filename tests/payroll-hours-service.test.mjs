import test from 'node:test';
import assert from 'node:assert/strict';
import {payrollHours} from '../lib/admin/payroll-hours-service.js';
const staff='10000000-0000-4000-8000-000000000301',visit='10000000-0000-4000-8000-000000000303';
const current={member:{active:true,operational_role:'staff',revision:1,user_id:staff},principal:{id:staff,operationalRole:'staff'},config:{base:'https://fictional.supabase.co',key:'fictional-public'},token:'fictional-token'};
const env={ECH_PAYROLL_HOURS_ENABLED:'true',ECH_HOSTED_OPERATIONS_READS:'true',ECH_HOSTED_OPERATIONS_WRITES:'true'};
const headers={'x-ech-schedule-actor':staff,'x-ech-schedule-role':'staff'};
const request=(method,query)=>new Request('https://example.invalid/api/admin/operations?'+query,{method,headers});
const fixture={schema:1,entries:[{id:'10000000-0000-4000-8000-000000000307',visitId:visit,staffId:staff,workerName:'Fictional worker',version:1,status:'submitted',actualStart:'2026-12-03T17:00:00.000Z',actualEnd:'2026-12-03T18:00:00.000Z',submittedAt:'2026-12-03T18:01:00.000Z',unpaidBreakMinutes:10,approvedPayableMinutes:null,events:[]}],billedMinutes:null,amountOwed:null,amountStatus:'confirmed_ech_pay_rules_missing'};
const query='payrollHours=1&from=2026-12-03T00%3A00%3A00.000Z&to=2026-12-04T00%3A00%3A00.000Z';
const operation=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const clock='2026-12-03T18:01:32.417Z';
const managerId=operation(2);
const manager={...current,member:{...current.member,operational_role:'manager',user_id:managerId},principal:{id:managerId,operationalRole:'manager'}};
const managerRequest=(method,query)=>new Request('https://example.invalid/api/admin/operations?'+query,{method,headers:{'x-ech-schedule-actor':managerId,'x-ech-schedule-role':'manager'}});
test('payroll requires exact opt-in and actor scope before protected fetch',async()=>{
 let calls=0;const fetcher=()=>{calls++;throw Error('should not reach');};
 await assert.rejects(payrollHours(current,request('GET',query),null,{},fetcher));
 await assert.rejects(payrollHours(current,new Request('https://example.invalid/api/admin/operations?'+query,{headers:{...headers,'x-ech-schedule-role':'manager'}}),null,env,fetcher));
 assert.equal(calls,0);
});
test('fictional scoped read preserves missing billing and rate boundaries',async()=>{
 const seen=[];const result=await payrollHours(current,request('GET',query),null,env,async(url,options)=>{
  seen.push({url,options});return new Response(JSON.stringify(fixture),{status:200});
 });
 assert.deepEqual(result,fixture);assert.equal(seen.length,1);assert.equal(seen[0].options.redirect,'manual');
 assert.deepEqual(JSON.parse(seen[0].options.body).p_payload,{from:'2026-12-03T00:00:00.000Z',to:'2026-12-04T00:00:00.000Z'});
 await assert.rejects(payrollHours(current,request('GET',query),null,env,async()=>new Response(JSON.stringify({...fixture,entries:[{...fixture.entries[0],staffId:'10000000-0000-4000-8000-000000000308'}]}),{status:200})));
});
test('RPC clock timestamps confirm save, retry conflict, list and independent manager decision',async()=>{
 const entry={...fixture.entries[0],submittedAt:clock,events:[{kind:'submit',version:1,actorId:staff,operationId:operation(5),at:clock}]};
 let saved=null,calls=0;
 const fetcher=async(_url,options)=>{
  calls++;
  const {p_action:action,p_payload:payload,p_role:role}=JSON.parse(options.body);
  if(action==='submit'){
   assert.equal(role,'staff');assert.equal(payload.actualStart,entry.actualStart);
   if(saved)return new Response('{}',{status:409});
   saved={...entry};return Response.json({schema:1,visitId:visit,operationId:payload.operationId,version:1,status:'submitted',recordedAt:clock});
  }
  if(action==='list')return Response.json({...fixture,entries:saved?[saved]:[]});
  assert.equal(role,'manager');assert.equal(action,'approve');assert.equal(payload.expectedVersion,1);
  assert.equal(payload.approvedPayableMinutes,50);
  saved={...saved,status:'approved',approvedPayableMinutes:50,events:[...saved.events,{kind:'approve',version:1,actorId:managerId,operationId:payload.operationId,at:clock}]};
  return Response.json({schema:1,visitId:visit,operationId:payload.operationId,version:1,status:'approved',recordedAt:clock});
 };
 const body={action:'submit',visitId:visit,operationId:operation(5),expectedVersion:0,actualStart:entry.actualStart,actualEnd:entry.actualEnd,unpaidBreakMinutes:10};
 assert.equal((await payrollHours(current,request('POST',''),body,env,fetcher)).recordedAt,clock);
 await assert.rejects(payrollHours(current,request('POST',''),body,env,fetcher),{status:409,code:'conflict'});
 assert.equal((await payrollHours(current,request('GET',query),null,env,fetcher)).entries[0].submittedAt,clock);
 const decision={action:'approve',visitId:visit,operationId:operation(6),expectedVersion:1,approvedPayableMinutes:50};
 assert.equal((await payrollHours(manager,managerRequest('POST',''),decision,env,fetcher)).status,'approved');
 assert.equal((await payrollHours(manager,managerRequest('GET',query),null,env,fetcher)).entries[0].status,'approved');
 assert.equal(calls,5);assert.equal(saved.events.length,2);
});
test('clock responses remain canonical while worked intervals and report windows remain whole-minute',async()=>{
 const fetcher=data=>async()=>Response.json(data);
 for(const bad of ['2026-12-03T18:01:32Z','2026-12-03T18:01:32.41Z','2026-02-30T18:01:32.417Z','2026-12-03T18:01:32.417+00:00']){
  await assert.rejects(payrollHours(current,request('GET',query),null,env,fetcher({...fixture,entries:[{...fixture.entries[0],submittedAt:bad}]})),{status:503});
  await assert.rejects(payrollHours(current,request('POST',''),{action:'submit',visitId:visit,operationId:operation(5),expectedVersion:0,actualStart:fixture.entries[0].actualStart,actualEnd:fixture.entries[0].actualEnd,unpaidBreakMinutes:10},env,fetcher({schema:1,visitId:visit,operationId:operation(5),version:1,status:'submitted',recordedAt:bad})),{status:503});
 }
 await assert.rejects(payrollHours(current,request('GET',query),null,env,fetcher({...fixture,entries:[{...fixture.entries[0],submittedAt:clock,actualStart:clock}]})),{status:503});
 await assert.rejects(payrollHours(current,request('GET',query.replace('00%3A00%3A00.000Z','00%3A00%3A32.417Z')),null,env,()=>{throw Error('should not fetch');}),{status:400});
 await assert.rejects(payrollHours(current,request('POST',''),{action:'submit',visitId:visit,operationId:operation(5),expectedVersion:0,actualStart:clock,actualEnd:fixture.entries[0].actualEnd,unpaidBreakMinutes:10},env,()=>{throw Error('should not fetch');}),{status:400});
});
