import {settings,jsonBody} from '../../lib/admin/session.js';
const headers={'Cache-Control':'no-store','Content-Type':'application/json','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex','X-Content-Type-Options':'nosniff'};
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers});
export async function verifyFictionalBadge(request,env,fetcher=fetch){
 if(env.ECH_FICTIONAL_BADGE_ENABLED!=='true')return reply(404,{status:'unavailable'});
 if(request.method!=='POST')return reply(405,{status:'unavailable'});
 try {
  const body=await jsonBody(request,512);
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||typeof body.token!=='string'||!/^[0-9a-f]{64}$/.test(body.token))return reply(400,{status:'invalid'});
  const config=settings(env);
  const response=await fetcher(config.base+'/rest/v1/rpc/ech_badge_demo_status',{method:'POST',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000),headers:{apikey:config.key,Authorization:'Bearer '+config.key,'Content-Type':'application/json'},body:JSON.stringify({p_token:body.token})});
  if(!response.ok||response.status>=300)return reply(503,{status:'unavailable'});
  const data=await response.json();
  if(!data||typeof data!=='object'||Array.isArray(data))return reply(503,{status:'unavailable'});
  const keys=Object.keys(data);
  if(keys.length===1&&['active','invalid'].includes(data.status))return reply(200,{status:data.status}); // rolling upgrade
  if(keys.length===2&&data.status==='active'&&typeof data.name==='string'&&data.name.trim().length>0&&data.name.length<=160&&!/[\x00-\x1f\x7f@]/.test(data.name))return reply(200,{status:'active',name:data.name});
  return reply(503,{status:'unavailable'});
 }catch{return reply(503,{status:'unavailable'});}
}
export const onRequest=({request,env})=>verifyFictionalBadge(request,env);
