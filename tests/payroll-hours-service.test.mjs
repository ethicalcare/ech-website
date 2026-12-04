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
