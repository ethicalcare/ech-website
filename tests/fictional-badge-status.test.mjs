import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyFictionalBadge} from '../functions/api/fictional-badge-status.js';
const env={ECH_FICTIONAL_BADGE_ENABLED:'true',ADMIN_ORIGIN:'https://example.invalid',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'fictional'};
const token='a'.repeat(64);
const req=(value=token)=>new Request('https://example.invalid/api/fictional-badge-status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:value})});
test('fictional status is default-off, no-store and fail-closed',async()=>{
 let calls=0;const provider=async(_url,options)=>{calls++;assert.equal(options.cache,'no-store');assert.equal(options.redirect,'manual');assert.deepEqual(JSON.parse(options.body),{p_token:token});return Response.json({status:'active'});};
 let r=await verifyFictionalBadge(req(),{},provider);assert.equal(r.status,404);assert.equal(calls,0);assert.equal(r.headers.get('cache-control'),'no-store');
 r=await verifyFictionalBadge(req(),env,provider);assert.equal(r.status,200);assert.deepEqual(await r.json(),{status:'active'});assert.equal(r.headers.get('cache-control'),'no-store');
 r=await verifyFictionalBadge(req('bad'),env,provider);assert.equal(r.status,400);assert.equal(calls,1);
 for(const fake of [async()=>{throw Error('offline');},async()=>Response.json({status:'active',name:'secret',email:'private'}),async()=>new Response('',{status:500})]){
  r=await verifyFictionalBadge(req(),env,fake);assert.equal(r.status,503);assert.deepEqual(await r.json(),{status:'unavailable'});assert.equal(r.headers.get('cache-control'),'no-store');
 }
});
test('application gate temporarily blocks the handler without changing provider status',async()=>{
 let calls=0;const provider=async()=>{calls++;return Response.json({status:'active'});};
 let r=await verifyFictionalBadge(req(),env,provider);assert.deepEqual(await r.json(),{status:'active'});
 r=await verifyFictionalBadge(req(),{...env,ECH_FICTIONAL_BADGE_ENABLED:'false'},provider);assert.equal(r.status,404);assert.deepEqual(await r.json(),{status:'unavailable'});assert.equal(calls,1);
 r=await verifyFictionalBadge(req(),env,provider);assert.deepEqual(await r.json(),{status:'active'});assert.equal(calls,2);
});
