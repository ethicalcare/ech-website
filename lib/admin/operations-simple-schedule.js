import {AdminError} from './shared-commands.js';
import {hostedOperationsReadsEnabled,hostedOperationsWritesEnabled} from './production-capabilities.js';
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const stamp=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const keys=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===k.slice().sort().join(',');
export async function simpleSchedule(current,action,payload,env,fetcher){
 if(env?.ECH_HOSTED_SIMPLE_SCHEDULE!=='true'||!hostedOperationsReadsEnabled(env)||action!=='list'&&!hostedOperationsWritesEnabled(env))throw new AdminError(405,'disabled','Simple scheduling is not enabled.');
 const role=current.member.operational_role;if(!['owner','manager','staff'].includes(role))throw new AdminError(403,'forbidden','Operational access required.');
 if(action==='list'){
  if(!keys(payload,['from','to'])||!stamp(payload.from)||!stamp(payload.to)||payload.from>=payload.to||Date.parse(payload.to)-Date.parse(payload.from)>43*86400000)throw new AdminError(400,'invalid_request','Choose a valid calendar window.');
 }else{
  if(!['owner','manager'].includes(role)||!['create','edit','cancel'].includes(action))throw new AdminError(403,'forbidden','Manager access required.');
  const fields=action==='cancel'?['operationId','id','revision']:['operationId','id','revision','workerId','client','service','start','end'];
  if(!keys(payload,fields)||!uuid(payload.operationId)||!uuid(payload.id)||!Number.isSafeInteger(payload.revision)||payload.revision<0||payload.revision>=Number.MAX_SAFE_INTEGER||action==='create'&&payload.revision!==0||action!=='create'&&payload.revision<1)throw new AdminError(400,'invalid_request','Check the item identity.');
  if(action!=='cancel'&&(!uuid(payload.workerId)||!['client','service'].every(k=>typeof payload[k]==='string'&&payload[k].trim()===payload[k]&&payload[k].length>=1&&payload[k].length<=120&&!/[\x00-\x1f\x7f]/.test(payload[k]))||!stamp(payload.start)||!stamp(payload.end)||payload.start>=payload.end||Date.parse(payload.end)-Date.parse(payload.start)>86400000))throw new AdminError(400,'invalid_request','Check staff, labels and visit times.');
 }
 let response;
 try{response=await fetcher(current.config.base+'/rest/v1/rpc/ech_simple_schedule',{method:'POST',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000),headers:{apikey:current.config.key,Authorization:'Bearer '+current.token,'Content-Type':'application/json'},body:JSON.stringify({p_action:action,p_role:role,p_revision:current.member.revision,p_payload:payload})});}catch{throw new AdminError(502,'write_unconfirmed','Result unknown. Retry the exact request.');}
 if(response.status===401||response.status===403)throw new AdminError(response.status,'forbidden','Current account access is unavailable.');
 if(response.status===400||response.status===409||response.status===413)throw new AdminError(response.status,'schedule_conflict','The item or schedule window changed.');
 if(response.status!==200||response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')throw new AdminError(502,'write_unconfirmed','Result unknown. Retry the exact request.');
 let value;try{const reader=response.body.getReader();let n=0,text='';const decoder=new TextDecoder();try{for(;;){const part=await reader.read();if(part.done)break;n+=part.value.length;if(n>500000){await reader.cancel();throw Error();}text+=decoder.decode(part.value,{stream:true});}}finally{reader.releaseLock();}value=JSON.parse(text+decoder.decode());}catch{throw new AdminError(502,'write_unconfirmed','Result unknown. Retry the exact request.');}
 if(action==='list'){
  if(!keys(value,['schema','items','workers'])||value.schema!==1||!Array.isArray(value.items)||value.items.length>1000||!Array.isArray(value.workers)||value.workers.length>1000||role==='staff'&&value.workers.length!==0||value.workers.some(w=>!keys(w,['id','name'])||!uuid(w.id)||typeof w.name!=='string'||w.name.length>160)||value.items.some(i=>!keys(i,['id','workerId','client','service','start','end','revision'])||!uuid(i.id)||!uuid(i.workerId)||role==='staff'&&i.workerId!==current.principal.id||!stamp(i.start)||!stamp(i.end)||typeof i.client!=='string'||typeof i.service!=='string'||!Number.isSafeInteger(i.revision)))throw new AdminError(502,'unavailable','Simple schedule could not be verified.');
 }else if(!keys(value,['schema','id','revision','cancelled'])||value.schema!==1||value.id!==payload.id||value.revision!==payload.revision+1||value.cancelled!==(action==='cancel'))throw new AdminError(502,'write_unconfirmed','Result unknown. Retry the exact request.');
 return action==='list'?{...value,canWrite:role!=='staff'&&hostedOperationsWritesEnabled(env)}:value;
}
