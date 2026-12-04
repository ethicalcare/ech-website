import {AdminError, exact, text, UUID} from './shared-commands.js';
import {settings, provider, cookies, jsonBody, sameOrigin, verifyChallenge} from './session.js';

const access='__Host-ech-family-access', refresh='__Host-ech-family-refresh';
const unavailable=()=>new AdminError(503,'unavailable','Family records could not be verified.');
const invalid=()=>new AdminError(400,'invalid_request','Review the request fields.');
const id=value=>typeof value==='string'&&UUID.test(value);
const clean=(value,max=2000)=>typeof value==='string'&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const date=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
function enabled(env){if(env.ECH_FAMILY_ENABLED!=='true')throw new AdminError(404,'unavailable','Family access is not enabled.');}
function familyCookies(tokens){
 if(!tokens||!clean(tokens.access_token,12000)||!tokens.access_token||!clean(tokens.refresh_token,12000)||!tokens.refresh_token)throw unavailable();
 const age=Math.min(3600,Math.max(1,Number(tokens.expires_in)||3600));
 return [`${access}=${tokens.access_token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`,`${refresh}=${tokens.refresh_token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800`];
}
const clear=()=>[access,refresh].map(name=>`${name}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
async function familyIdentity(config,token,fetcher){
 const user=await provider(config,'/auth/v1/user',token,fetcher);
 if(!id(user?.id)||!user.email||user.banned_until&&Date.parse(user.banned_until)>Date.now())throw new AdminError(401,'unauthenticated','Sign in to continue.');
 return user;
}
async function familySession(request,config,fetcher){
 let token=cookies(request)[access],headers=[];
 if(token&&token.length<=12000){try{await familyIdentity(config,token,fetcher);return {token,headers};}catch(error){if(error.status!==401)throw error;}}
 const saved=cookies(request)[refresh];
 if(!saved||saved.length>12000)throw new AdminError(401,'unauthenticated','Sign in to continue.');
 let tokens;
 try{tokens=await provider(config,'/auth/v1/token?grant_type=refresh_token',null,fetcher,{method:'POST',body:JSON.stringify({refresh_token:saved})});}
 catch(error){if(error instanceof AdminError && error.status===401)throw new AdminError(401,'unauthenticated','Sign in to continue.');throw error;}
 headers=familyCookies(tokens);token=tokens.access_token;
 await familyIdentity(config,token,fetcher);
 return {token,headers};
}
async function familyRpc(config,token,action,payload,fetcher,manager){
 let response;
 try{response=await fetcher(config.base+'/rest/v1/rpc/'+(manager?'ech_family_manager_command':'ech_family_command'),{method:'POST',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000),headers:{apikey:config.key,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(manager?{p_action:action,p_payload:payload.payload,p_role:payload.role,p_membership_revision:payload.revision}:{p_action:action,p_payload:payload})});}catch{throw unavailable();}
 if(!response.ok||response.status>=300&&response.status<400){const status=[400,401,403,404,409].includes(response.status)?response.status:503;throw new AdminError(status,status===409?'conflict':status===401?'unauthenticated':status===403?'forbidden':'unavailable',status===409?'Family records changed. Reload before acting.':'Family records could not be verified.');}
 let value;try{const raw=await response.text();if(raw.length>800000)throw Error();value=JSON.parse(raw);}catch{throw unavailable();}
 return value;
}
const pageSize=50;
function offset(value){if(!Number.isSafeInteger(value)||value<0||value>100000)throw invalid();return value;}
function offsetFromParam(raw){if(!/^(0|[1-9][0-9]*)$/.test(raw||''))throw invalid();return offset(Number(raw));}
function queryOffset(params,selector){
 if(params.getAll(selector).length!==1||params.size!==1)return null;
 return offsetFromParam(params.get(selector));
}
function portalData(value){
 if(value?.schema!==1||!Array.isArray(value.clients)||value.clients.length>100)throw unavailable();
 return {schema:1,clients:value.clients.map(c=>{
  if(!id(c.id)||!clean(c.displayName,200)||!Array.isArray(c.visits)||c.visits.length>pageSize||!Array.isArray(c.requests)||c.requests.length>pageSize||!Array.isArray(c.summaries)||c.summaries.length>pageSize||typeof c.hasMoreVisits!=='boolean'||typeof c.hasMoreRequests!=='boolean'||typeof c.hasMoreSummaries!=='boolean')throw unavailable();
  return {id:c.id,displayName:c.displayName,hasMoreVisits:c.hasMoreVisits,hasMoreRequests:c.hasMoreRequests,hasMoreSummaries:c.hasMoreSummaries,visits:c.visits.map(v=>{if(!id(v.id)||!date(v.startAt)||!date(v.endAt)||!clean(v.service,200)||!clean(v.status,80))throw unavailable();return {id:v.id,startAt:v.startAt,endAt:v.endAt,service:v.service,status:v.status};}),requests:c.requests.map(r=>{if(!id(r.id)||!['extra_visit','change','other'].includes(r.kind)||!clean(r.message)||!clean(r.status,80)||!date(r.createdAt)||!(r.resolution===null||clean(r.resolution)))throw unavailable();return {id:r.id,kind:r.kind,message:r.message,status:r.status,createdAt:r.createdAt,resolution:r.resolution};}),summaries:c.summaries.map(s=>{if(!id(s.visitId)||!clean(s.text,4000)||!date(s.approvedAt))throw unavailable();return {visitId:s.visitId,text:s.text,approvedAt:s.approvedAt};})};
 })};
}
function reply(status,body,values=[]){const headers=new Headers({'Content-Type':'application/json','Cache-Control':'no-store'});for(const value of values)headers.append('Set-Cookie',value);return new Response(JSON.stringify(body),{status,headers});}
export async function handleFamily(request,env,fetcher=fetch){
 let headers=[];
 try{
  enabled(env);const config=settings(env),method=request.method;
  if(!['GET','POST'].includes(method))throw new AdminError(405,'invalid_request','Method not allowed.');
  if(method==='POST')sameOrigin(request,config);
  if(method==='GET'){
   const params=new URL(request.url).searchParams;
   const page=params.size===0?0:queryOffset(params,'offset');
   if(page===null)throw invalid();
   let current;try{current=await familySession(request,config,fetcher);}catch(error){if(error.status===401)return reply(200,{authenticated:false,siteKey:env.TURNSTILE_SITE_KEY||null},clear());throw error;}
   headers=current.headers;return reply(200,{authenticated:true,...portalData(await familyRpc(config,current.token,'read',{offset:page},fetcher))},headers);
  }
  const body=await jsonBody(request,8192);
  if(body?.action==='login'){
   exact(body,['action','email','password','challengeToken']);text(body.email,254,true);text(body.password,4096,true);text(body.challengeToken,2048,true);
   const email=body.email.trim().toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw invalid();
   await verifyChallenge(body,config,env,fetcher);
   const tokens=await provider(config,'/auth/v1/token?grant_type=password',null,fetcher,{method:'POST',body:JSON.stringify({email,password:body.password})});
   await familyIdentity(config,tokens.access_token,fetcher);
   const data=portalData(await familyRpc(config,tokens.access_token,'read',{offset:0},fetcher));
   return reply(200,{authenticated:true,...data},familyCookies(tokens));
  }
  if(body?.action==='logout'){
   exact(body,['action']);const token=cookies(request)[access];
   if(token){let response;try{response=await fetcher(config.base+'/auth/v1/logout?scope=local',{method:'POST',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000),headers:{apikey:config.key,Authorization:'Bearer '+token}});}catch{return reply(502,{error:{code:'write_unconfirmed',message:'Server sign-out could not be confirmed. Browser cookies were cleared.'}},clear());}if(!response.ok||response.status>=300&&response.status<400)return reply(502,{error:{code:'write_unconfirmed',message:'Server sign-out could not be confirmed. Browser cookies were cleared.'}},clear());}
   return reply(200,{authenticated:false},clear());
  }
  if(body?.action!=='request')throw invalid();
  exact(body,['action','clientId','requestId','kind','message']);
  if(!id(body.clientId)||!id(body.requestId)||!['extra_visit','change','other'].includes(body.kind)||!clean(body.message,1000)||!body.message.trim()||body.message!==body.message.trim())throw invalid();
  const current=await familySession(request,config,fetcher);headers=current.headers;
  // Read back the scoped projection; never echo an arbitrary database document.
  const receipt=await familyRpc(config,current.token,'request',{clientId:body.clientId,requestId:body.requestId,kind:body.kind,message:body.message},fetcher);
  if(receipt?.schema!==1||receipt.id!==body.requestId)throw unavailable();
  return reply(200,{authenticated:true,...portalData(await familyRpc(config,current.token,'read',{offset:0},fetcher))},headers);
 }catch(error){const status=error instanceof AdminError?error.status:503;return reply(status,{error:{code:error instanceof AdminError?error.code:'unavailable',message:error instanceof AdminError?error.message:'Family service is unavailable.'}},headers);}
}
export async function managerFamily(current,request,body,env,fetcher=fetch){
 enabled(env);
 const params=new URL(request.url).searchParams;
 if(params.getAll('family').length!==1||params.get('family')!=='1'||params.size>2||params.getAll('offset').length>1||params.size===2&&!params.has('offset'))throw invalid();
 const page=params.has('offset')?offsetFromParam(params.get('offset')):0;
 const role=current.member.operational_role;
 if(!['manager','owner'].includes(role)||current.principal.operationalRole!==role||!Number.isSafeInteger(current.member.revision)||current.member.revision<1)throw new AdminError(403,'forbidden','Family inbox is not available for this account.');
 let action='inbox',payload={};
 if(request.method==='POST'){
  action=body?.action;
  if(action==='claim'||action==='resolve'){
   exact(body,['action','id','expectedVersion','operationId'],action==='resolve'?['resolution']:[]);
   if(!id(body.id)||!id(body.operationId)||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1||action==='resolve'&&(!clean(body.resolution,1000)||!body.resolution.trim()||body.resolution!==body.resolution.trim()))throw invalid();
   payload={id:body.id,expectedVersion:body.expectedVersion,operationId:body.operationId,...(action==='resolve'?{resolution:body.resolution}:{})};
  }else if(action==='approve_summary'){
   exact(body,['action','visitId','summaryId','text','operationId']);if(!id(body.visitId)||!id(body.summaryId)||!id(body.operationId)||!clean(body.text,500)||!body.text.trim()||body.text!==body.text.trim())throw invalid();
   payload={visitId:body.visitId,summaryId:body.summaryId,text:body.text,operationId:body.operationId};
  }else throw invalid();
 }
 const call=(next,p)=>familyRpc(current.config,current.token,next,{payload:p,role,revision:current.member.revision},fetcher,true);
 if(action!=='inbox'){
  const receipt=await call(action,payload);
  if(receipt?.schema!==1||(action==='approve_summary'?receipt.visitId!==payload.visitId||receipt.summaryId!==payload.summaryId:receipt.id!==payload.id||!Number.isSafeInteger(receipt.version)||receipt.version<1))throw unavailable();
 }
 const data=await call('inbox',{offset:action==='inbox'?page:0});
 if(data?.schema!==1||!Array.isArray(data.items)||data.items.length>pageSize||typeof data.hasMore!=='boolean')throw unavailable();
 return {schema:1,hasMore:data.hasMore,items:data.items.map(item=>{
  if(!id(item.id)||!id(item.clientId)||!['extra_visit','change','other'].includes(item.kind)||!clean(item.message)||!clean(item.status,80)||!(item.ownerId===null||id(item.ownerId))||!Number.isSafeInteger(item.version)||item.version<1||!date(item.createdAt)||!(item.resolution===null||clean(item.resolution)))throw unavailable();
  return {id:item.id,clientId:item.clientId,kind:item.kind,message:item.message,status:item.status,ownerId:item.ownerId,version:item.version,createdAt:item.createdAt,resolution:item.resolution};
 })};
}
