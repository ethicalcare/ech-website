import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handleFamily,managerFamily} from '../lib/admin/family-service.js';
import {onRequest as middleware} from '../functions/_middleware.js';
const origin='https://staff.example.com',base='https://abcdefghijklmnopqrst.supabase.co',key='public-key';
const env={ADMIN_ORIGIN:origin,SUPABASE_URL:base,SUPABASE_PUBLISHABLE_KEY:key,TURNSTILE_SITE_KEY:'site',TURNSTILE_SECRET_KEY:'secret',ECH_FAMILY_ENABLED:'true'};
const uuid='11111111-1111-4111-8111-111111111111',another='22222222-2222-4222-8222-222222222222';
const fixture={schema:1,clients:[{id:uuid,displayName:'Test Client',visits:[{id:another,startAt:'2026-12-03T10:00:00Z',endAt:'2026-12-03T11:00:00Z',service:'Visit',status:'scheduled',incident:'must not leak'}],requests:[],summaries:[],hasMoreVisits:false,hasMoreRequests:false,hasMoreSummaries:false,incident:'must not leak'}]};
const response=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
function fetcher(calls=[]){return async (url,options)=>{calls.push({url,options});if(url.includes('siteverify'))return response({success:true,hostname:'staff.example.com',action:'admin-login'});if(url.includes('grant_type=password'))return response({access_token:'family-token',refresh_token:'family-refresh',expires_in:3600});if(url.endsWith('/auth/v1/user'))return response({id:uuid,email:'family@example.com'});if(url.includes('ech_family_manager_command')){const body=JSON.parse(options.body);return response(body.p_action==='inbox'?{schema:1,items:[],hasMore:false}:{schema:1,id:body.p_payload.id,version:body.p_payload.expectedVersion+1,status:'resolved'});}if(url.includes('ech_family_command'))return response(fixture);return response({});};}
const get=(cookie='')=>new Request(origin+'/api/family/portal',{headers:{cookie}});
const post=(data,cookie='')=>new Request(origin+'/api/family/portal',{method:'POST',headers:{origin,'Content-Type':'application/json',cookie},body:JSON.stringify(data)});
test('default-off and route admission enforce admin origin',async()=>{
 assert.equal((await handleFamily(get(),{...env,ECH_FAMILY_ENABLED:'false'},fetcher())).status,404);
 const context=(url,enabled)=>({request:new Request(url),env:{...env,ECH_FAMILY_ENABLED:enabled},next:()=>response({ok:true})});
 assert.equal((await middleware(context(origin+'/family/','false'))).status,404);
 assert.equal((await middleware(context('https://public.example.com/api/family/portal','true'))).status,404);
 assert.equal((await middleware(context('https://public.example.com/family/','true'))).status,308);
 assert.equal((await middleware(context(origin+'/family/','true'))).headers.get('Cache-Control'),'no-store');
});
test('family login uses Turnstile and distinct cookies, no staff membership or allowlist',async()=>{
 const calls=[];const result=await handleFamily(post({action:'login',email:'family@example.com',password:'password',challengeToken:'challenge'}),env,fetcher(calls));
 assert.equal(result.status,200);const data=await result.json();assert.equal(data.authenticated,true);assert.equal(data.clients[0].visits[0].incident,undefined);
 assert.match(result.headers.get('set-cookie'),/__Host-ech-family-access=/);assert.doesNotMatch(result.headers.get('set-cookie'),/__Host-ech-access=/);
 assert(calls.some(call=>call.url.endsWith('/auth/v1/user')));assert(calls.some(call=>call.url.includes('/rpc/ech_family_command')));assert(!calls.some(call=>call.url.includes('ech_memberships')));
});
test('family GET verifies user and scoped RPC each time; POST requires origin',async()=>{
 const calls=[];for(let i=0;i<2;i++){const result=await handleFamily(get('__Host-ech-family-access=family-token'),env,fetcher(calls));assert.equal(result.status,200);}
 assert.equal(calls.filter(call=>call.url.endsWith('/auth/v1/user')).length,2);assert.equal(calls.filter(call=>call.url.includes('/rpc/ech_family_command')).length,2);
 assert.equal((await handleFamily(post({action:'logout'},''),env,fetcher())).status,200);
 const cross=new Request(origin+'/api/family/portal',{method:'POST',headers:{origin:'https://bad.example.com','Content-Type':'application/json'},body:'{"action":"logout"}'});assert.equal((await handleFamily(cross,env,fetcher())).status,403);
});
test('manager RPC enforces role, revision, exact payload and strips extra data',async()=>{
 const calls=[],current={config:{base,key},token:'admin-token',member:{operational_role:'manager',revision:4},principal:{operationalRole:'manager'}};
 const request=new Request(origin+'/api/admin/operations?family=1');
 assert.deepEqual(await managerFamily(current,request,null,env,fetcher(calls)),{schema:1,items:[],hasMore:false});
 assert.equal(JSON.parse(calls[0].options.body).p_membership_revision,4);
 await assert.rejects(()=>managerFamily({...current,member:{operational_role:'staff',revision:4}},request,null,env,fetcher()),{status:403});
 await assert.rejects(()=>managerFamily(current,new Request(origin+'/api/admin/operations?family=1&incidents=1'),null,env,fetcher()),{status:400});
 const cmd={action:'resolve',id:uuid,operationId:another,expectedVersion:1,resolution:'Confirmed'};
 const writing=new Request(origin+'/api/admin/operations?family=1',{method:'POST'});
 await managerFamily(current,writing,cmd,env,fetcher(calls));
 assert.equal(JSON.parse(calls.at(-2).options.body).p_action,'resolve');
 assert.deepEqual(JSON.parse(calls.at(-1).options.body).p_payload,{offset:0});
});
test('bounded family and inbox pagination validates selectors, offsets, and projections',async()=>{
 const calls=[],cookie='__Host-ech-family-access=family-token';
 for(const bad of ['offset=-1','offset=01','offset=100001','offset=1.5','offset=','offset=1&offset=2','other=1']){
  assert.equal((await handleFamily(new Request(origin+'/api/family/portal?'+bad,{headers:{cookie}}),env,fetcher())).status,400,bad);
 }
 const family=await handleFamily(new Request(origin+'/api/family/portal?offset=50',{headers:{cookie}}),env,fetcher(calls));
 assert.equal(family.status,200);assert.equal((await family.json()).clients[0].incident,undefined);
 assert.deepEqual(JSON.parse(calls.at(-1).options.body).p_payload,{offset:50});
 const current={config:{base,key},token:'admin-token',member:{operational_role:'manager',revision:4},principal:{operationalRole:'manager'}};
 const page=await managerFamily(current,new Request(origin+'/api/admin/operations?family=1&offset=50'),null,env,fetcher(calls));
 assert.deepEqual(page,{schema:1,hasMore:false,items:[]});assert.deepEqual(JSON.parse(calls.at(-1).options.body).p_payload,{offset:50});
 for(const bad of ['family=1&offset=-1','family=1&offset=100001','family=1&offset=1&offset=2','family=1&other=1'])await assert.rejects(()=>managerFamily(current,new Request(origin+'/api/admin/operations?'+bad),null,env,fetcher()),{status:400});
 const oversized={...fixture,clients:[{...fixture.clients[0],visits:Array(51).fill(fixture.clients[0].visits[0])}]};
 const fake=async(url,options)=>url.endsWith('/auth/v1/user')?response({id:uuid,email:'family@example.com'}):response(oversized);
 assert.equal((await handleFamily(get(cookie),env,fake)).status,503);
 const inboxFake=async()=>response({schema:1,items:Array(51).fill({}),hasMore:true});
 await assert.rejects(()=>managerFamily(current,new Request(origin+'/api/admin/operations?family=1'),null,env,inboxFake),{status:503});
});
