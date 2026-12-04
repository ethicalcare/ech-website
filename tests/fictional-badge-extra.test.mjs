import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyFictionalBadge} from '../functions/api/fictional-badge-status.js';
const env={ECH_FICTIONAL_BADGE_ENABLED:'true',ADMIN_ORIGIN:'https://example.invalid',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'fictional'};
const token='a'.repeat(64);
const req=()=>new Request('https://example.invalid/api/fictional-badge-status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});
test('public status re-reads and never projects unexpected private data or accepts writes',async()=>{
 let calls=0;let status='active';
 const provider=async(url,options)=>{
  calls++;assert.match(url,/\/rpc\/ech_badge_demo_status$/);assert.equal(options.method,'POST');
  assert.equal(options.cache,'no-store');assert.deepEqual(JSON.parse(options.body),{p_token:token});
  return Response.json({status});
 };
 for(const expected of ['active','invalid']){
  status=expected;const r=await verifyFictionalBadge(req(),env,provider);
  assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
  assert.deepEqual(await r.json(),{status:expected});
 }
 assert.equal(calls,2);
 for(const method of ['GET','PUT','PATCH','DELETE']){
  const r=await verifyFictionalBadge(new Request('https://example.invalid/api/fictional-badge-status',{method}),env,provider);
  assert.equal(r.status,405);assert.deepEqual(await r.json(),{status:'unavailable'});assert.equal(r.headers.get('cache-control'),'no-store');
 }
 assert.equal(calls,2);
 for(const extra of [{name:'Fictional Name'},{employee_number:'fictional-123'},{date:'2000-01-01'},{internal_record:'fictional'}]){
  const r=await verifyFictionalBadge(req(),env,async()=>Response.json({status:'active',...extra}));
  assert.equal(r.status,503);assert.deepEqual(await r.json(),{status:'unavailable'});assert.equal(r.headers.get('cache-control'),'no-store');
 }
});
