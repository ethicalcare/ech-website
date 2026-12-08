import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyFictionalBadge} from '../functions/api/fictional-badge-status.js';
const env={ECH_FICTIONAL_BADGE_ENABLED:'true',ADMIN_ORIGIN:'https://example.invalid',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'fictional'};
const req=()=>new Request('https://example.invalid/api/fictional-badge-status',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:'a'.repeat(64)})});
test('active badge returns only verified name, invalid returns no name',async()=>{
 for(const result of [{status:'active',name:'Fictional Person'},{status:'invalid'},{status:'active'}]){
  const r=await verifyFictionalBadge(req(),env,async()=>Response.json(result));
  assert.equal(r.status,200); assert.deepEqual(await r.json(),result);
 }
 for(const result of [{status:'invalid',name:'Fictional Person'},{status:'active',name:'person@example.invalid'},{status:'active',name:'Fictional',email:'private'}]){
  const r=await verifyFictionalBadge(req(),env,async()=>Response.json(result)); assert.equal(r.status,503);
 }
});
