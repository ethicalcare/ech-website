import {AdminError,UUID} from './shared-commands.js';
import {requireOperational} from './permissions.js';
import {hostedOperationsWritesEnabled} from './production-capabilities.js';
const fail=(status,code='invalid_request')=>new AdminError(status,code,status===503?'Incident records could not be verified.':'Incident access or details changed. Reload before acting.');
const uuid=v=>typeof v==='string'&&UUID.test(v);
const text=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&v===v.trim()&&!/[\x00-\x1f\x7f]/.test(v);
const shape=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.sort().join(',');
const actions={file:['id','eventAt','description','immediateAction'],assign:['id','nextAction'],follow_up:['id','nextAction'],notify:['id','notification'],close:['id','outcome'],reopen:['id','nextAction']};
export async function incidentService(current,request,body,env,fetcher){
 if(Object.getOwnPropertyDescriptor(env,'ECH_INCIDENTS_ENABLED')?.value!=='true'||!hostedOperationsWritesEnabled(env))throw fail(404,'unavailable');
 requireOperational(current.member);
 const actor=current.principal.id,role=current.member.operational_role;
 if(request.headers.get('x-ech-schedule-actor')!==actor||request.headers.get('x-ech-schedule-role')!==role||current.principal.operationalRole!==role)throw fail(409,'conflict');
 if(!['staff','manager','owner'].includes(role)||!Number.isSafeInteger(current.member.revision)||current.member.revision<1)throw fail(403,'forbidden');
 const p=new URL(request.url).searchParams;
 let action,payload;
 if(request.method==='GET'){
  if(p.getAll('incidents').length!==1||p.get('incidents')!=='1')throw fail(400);
  if(p.size===1){if(role==='staff')throw fail(403,'forbidden');action='inbox';payload={};}
  else if(p.size===2&&p.getAll('visit').length===1&&uuid(p.get('visit'))){action='visit';payload={visitId:p.get('visit')};}
  else throw fail(400);
 }else if(request.method==='POST'&&p.size===1&&p.get('incidents')==='1'){
  action=body?.action;
  if(!Object.hasOwn(actions,action)||!shape(body,['action','visitId','operationId','expectedVersion',...actions[action]])||!uuid(body.visitId)||!uuid(body.operationId)||!uuid(body.id)||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0||
    (action==='file'?(role!=='staff'||body.expectedVersion!==0||!text(body.description,2000)||!text(body.immediateAction,2000)||typeof body.eventAt!=='string'||!Number.isFinite(Date.parse(body.eventAt))||new Date(body.eventAt).toISOString()!==body.eventAt):
     role==='staff'||(['assign','follow_up','reopen'].includes(action)?!text(body.nextAction,500):action==='notify'?!text(body.notification,500):!text(body.outcome,1000))))throw fail(400);
  const {action:_,...rest}=body;payload=rest;
 }else throw fail(405);
 let response;
 try{response=await fetcher(current.config.base+'/rest/v1/rpc/ech_incident_command',{method:'POST',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000),headers:{apikey:current.config.key,Authorization:'Bearer '+current.token,'Content-Type':'application/json'},body:JSON.stringify({p_action:action,p_payload:payload,p_role:role,p_membership_revision:current.member.revision})});}catch{throw fail(503);}
 if([400,403,409,413].includes(response.status))throw fail(response.status,'conflict');
 if(!response.ok||response.status>=300&&response.status<400)throw fail(503);
 let data;try{const raw=await response.text();if(raw.length>800000)throw Error();data=JSON.parse(raw);}catch{throw fail(503);}
 if(action==='inbox'||action==='visit'){
  if(data?.schema!==1||!Array.isArray(data.items)||data.items.length>500||!data.items.every(e=>uuid(e.id)&&['open','closed'].includes(e.status)&&typeof e.createdAt==='string'&&(action==='visit'||uuid(e.visitId)&&uuid(e.clientId)&&uuid(e.reporterId)&&typeof e.eventAt==='string'&&Number.isFinite(Date.parse(e.eventAt))&&text(e.description,2000)&&text(e.immediateAction,2000)&&Number.isSafeInteger(e.version)&&e.version>0&&Array.isArray(e.events))))throw fail(503);
 }else if(data?.schema!==1||data.id!==payload.id||data.operationId!==payload.operationId||!Number.isSafeInteger(data.version)||data.version<1||!['open','closed'].includes(data.status))throw fail(503);
 return data;
}
