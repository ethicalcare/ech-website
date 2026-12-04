import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {handleAdmin} from '../lib/admin/handler.js';

const id='10000000-0000-4000-8000-000000000001';
const env={ADMIN_ORIGIN:'https://admin.example.invalid',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'fictional',ECH_FICTIONAL_BADGE_ENABLED:'true',ECH_FICTIONAL_BADGE_PUBLIC_ORIGIN:'https://ethicalcarehome.ca',ECH_FICTIONAL_BADGE_BINDING_SECRET:'a'.repeat(32)};
const request=(authenticated=true)=>new Request(env.ADMIN_ORIGIN+'/api/admin/fictional-badge',{headers:authenticated?{cookie:'__Host-ech-access=test'}:{}});
function provider(member={application_admin:true}) {
  return async url=>{
    if(url.endsWith('/auth/v1/user'))return Response.json({id,email:'test@example.invalid'});
    if(url.includes('/rest/v1/ech_memberships?'))return Response.json([{user_id:id,active:true,operational_role:'staff',...member}]);
    if(url.endsWith('/rest/v1/rpc/ech_session_active'))return Response.json(true);
    throw new Error('Unexpected provider request: '+url);
  };
}

test('GET returns the configured canonical public origin without caching',async()=>{
  const r=await handleAdmin('fictional-badge',request(),env,provider());
  assert.equal(r.status,200);
  const body=await r.json();assert.equal(body.enabled,true);assert.equal(body.publicOrigin,JSON.parse(await readFile(new URL('../site.config.json',import.meta.url),'utf8')).origin);assert.match(body.actorBinding,/^[0-9a-f]{64}$/);
  assert.equal(r.headers.get('cache-control'),'no-store');
});

test('GET fails closed for absent, malformed, noncanonical, or admin origins',async()=>{
  for(const value of [undefined,'','https://www.example.invalid','https://www.ethicalcarehome.ca','https://ethicalcarehome.ca.attacker.invalid','http://ethicalcarehome.ca','https://user:pass@ethicalcarehome.ca','https://ethicalcarehome.ca/','https://ethicalcarehome.ca/path','https://ethicalcarehome.ca?','https://ethicalcarehome.ca#','https://ethicalcarehome.ca?x=1','https://ethicalcarehome.ca#x','https://ETHICALCAREHOME.ca','https://ethicalcarehome.ca:443','https://admin.example.invalid','not a url']){
    const r=await handleAdmin('fictional-badge',request(),{...env,ECH_FICTIONAL_BADGE_PUBLIC_ORIGIN:value},provider());
    assert.equal(r.status,503,String(value));
    assert.deepEqual(await r.json(),{error:{code:'unavailable',message:'Fictional badge public origin is not configured.'}},String(value));
    assert.equal(r.headers.get('cache-control'),'no-store');
  }
  const r=await handleAdmin('fictional-badge',request(),{...env,ADMIN_ORIGIN:env.ECH_FICTIONAL_BADGE_PUBLIC_ORIGIN},provider());
  assert.equal(r.status,503);
});

test('GET requires an active session, feature enablement and management capability',async()=>{
  let r=await handleAdmin('fictional-badge',request(false),env,provider());
  assert.equal(r.status,401);
  r=await handleAdmin('fictional-badge',request(),{...env,ECH_FICTIONAL_BADGE_ENABLED:'false'},provider());
  assert.equal(r.status,404);
  r=await handleAdmin('fictional-badge',request(),env,provider({application_admin:false}));
  assert.equal(r.status,403);
  r=await handleAdmin('fictional-badge',request(),env,provider({active:false}));
  assert.equal(r.status,403);
});

test('server binds an uncommitted operation to its authenticated actor',async()=>{
 const other='20000000-0000-4000-8000-000000000002';let writes=0;const preparedId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';const preparations=[];
 const backend=who=>async(url,options)=>{
  if(url.endsWith('/auth/v1/user'))return Response.json({id:who,email:'test@example.invalid'});
  if(url.includes('/rest/v1/ech_memberships?'))return Response.json([{user_id:who,active:true,operational_role:'staff',application_admin:true}]);
  if(url.endsWith('/rest/v1/rpc/ech_session_active'))return Response.json(true);
  if(url.endsWith('/rest/v1/rpc/ech_badge_demo_write')){const body=JSON.parse(options.body);if(body.p_action.startsWith('prepare-')){preparations.push(body);return Response.json({operationId:preparedId});}writes++;return Response.json({outcome:'conflict',version:0});}
  throw Error(url);
 };
 const post=body=>new Request(env.ADMIN_ORIGIN+'/api/admin/fictional-badge',{method:'POST',headers:{cookie:'__Host-ech-access=test',origin:env.ADMIN_ORIGIN,'content-type':'application/json'},body:JSON.stringify(body)});
 const a=await (await handleAdmin('fictional-badge',request(),env,backend(id))).json();
 const b=await (await handleAdmin('fictional-badge',request(),env,backend(other))).json();
 let r=await handleAdmin('fictional-badge',post({subject:id,action:'prepare-issue',version:0,operationId:null,binding:a.actorBinding}),env,backend(other));assert.equal(r.status,409);
 r=await handleAdmin('fictional-badge',post({subject:id,action:'prepare-issue',version:0,operationId:null,binding:a.actorBinding}),env,backend(id));assert.equal(r.status,200);const op=await r.json();
 assert.equal(op.operationId,preparedId);assert.deepEqual(preparations,[{p_subject:id,p_action:'prepare-issue',p_version:0,p_operation:null}]);
 for(const origin of ['http://invalid','https://www.example.invalid','https://ethicalcarehome.ca.attacker.invalid']) {r=await handleAdmin('fictional-badge',post(op),{...env,ECH_FICTIONAL_BADGE_PUBLIC_ORIGIN:origin},backend(id));assert.equal(r.status,503);assert.equal(writes,0);}
 r=await handleAdmin('fictional-badge',post(op),env,backend(other));assert.equal(r.status,409);assert.equal(writes,0);
 r=await handleAdmin('fictional-badge',post({...op,binding:b.actorBinding}),env,backend(other));assert.equal(r.status,409);assert.equal(writes,0);
 r=await handleAdmin('fictional-badge',post({...op,version:1}),env,backend(id));assert.equal(r.status,409);assert.equal(writes,0);
 r=await handleAdmin('fictional-badge',post(op),env,backend(id));assert.equal(r.status,200);assert.equal(writes,1);
});

test('binding secret is mandatory',async()=>{const r=await handleAdmin('fictional-badge',request(),{...env,ECH_FICTIONAL_BADGE_BINDING_SECRET:undefined},provider());assert.equal(r.status,503);});
