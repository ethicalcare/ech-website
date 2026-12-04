import {AdminError, UUID} from './shared-commands.js';
import {requireOperational} from './permissions.js';
import {hostedOperationsWritesEnabled} from './production-capabilities.js';

const error=(status,code,message)=>new AdminError(status,code,message);
const stamp=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString()===s;
// RPC clock_timestamp() is serialized to UTC with seconds and millisecond precision.
const clockStamp=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString()===s;
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const keys=(value,expected)=>value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).sort().join(',')===expected.sort().join(',');
const uuid=s=>typeof s==='string'&&UUID.test(s);
export async function payrollHours(current,request,body,env,fetcher) {
  if(Object.getOwnPropertyDescriptor(env,'ECH_PAYROLL_HOURS_ENABLED')?.value!=='true' || !hostedOperationsWritesEnabled(env))throw error(404,'unavailable','Payroll hours are not enabled.');
  requireOperational(current.member);
  if(request.headers.get('x-ech-schedule-actor')!==current.principal.id ||
     request.headers.get('x-ech-schedule-role')!==current.principal.operationalRole)
    throw error(409,'conflict','Account access changed. Reload the workspace.');
  const role=current.member.operational_role;
  if(!['owner','manager','staff'].includes(role) || !integer(current.member.revision) || current.member.revision<1)
    throw error(403,'forbidden','Hours are unavailable.');
  let action,payload;
  if(request.method==='GET') {
    const p=new URL(request.url).searchParams;
    if(p.size!==3 || p.getAll('payrollHours').length!==1 || p.get('payrollHours')!=='1' ||
      p.getAll('from').length!==1 || p.getAll('to').length!==1 || !stamp(p.get('from')) || !stamp(p.get('to')) ||
      Date.parse(p.get('to'))<=Date.parse(p.get('from')) || Date.parse(p.get('to'))-Date.parse(p.get('from'))>32*86400000)
      throw error(400,'invalid_request','Choose a valid hours window.');
    action='list';payload={from:p.get('from'),to:p.get('to')};
  } else if(request.method==='POST') {
    if(role==='staff') {
      if(!keys(body,['action','visitId','operationId','expectedVersion','actualStart','actualEnd','unpaidBreakMinutes',...(body.expectedVersion>0?['reason']:[])]) || body.action!=='submit' ||
         !stamp(body.actualStart)||!stamp(body.actualEnd)||!integer(body.unpaidBreakMinutes)||
         (body.expectedVersion>0&&(typeof body.reason!=='string'||!body.reason.trim()||body.reason.length>500||/[\x00-\x1f]/.test(body.reason))))throw error(400,'invalid_request','Enter valid worked hours.');
    } else if(!['approve','return'].includes(body?.action) ||
       !keys(body,body.action==='approve'?['action','visitId','operationId','expectedVersion','approvedPayableMinutes']:
         ['action','visitId','operationId','expectedVersion','reason']) ||
       (body.action==='approve'&&!integer(body.approvedPayableMinutes)) ||
       (body.action==='return'&&(typeof body.reason!=='string'||!body.reason.trim()||body.reason.length>500||/[\x00-\x1f]/.test(body.reason))))
      throw error(400,'invalid_request','Choose a valid hours decision.');
    if(!uuid(body.visitId)||!uuid(body.operationId)||!integer(body.expectedVersion))
      throw error(400,'invalid_request','Choose a current hours record.');
    action=body.action;
    const {action:_,...rest}=body;payload=rest;
  } else throw error(405,'invalid_request','Use GET or POST.');
  let response;
  try {response=await fetcher(current.config.base+'/rest/v1/rpc/ech_payroll_hours_command',{
    method:'POST',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000),
    headers:{apikey:current.config.key,Authorization:'Bearer '+current.token,'Content-Type':'application/json'},
    body:JSON.stringify({p_action:action,p_payload:payload,p_role:role,p_membership_revision:current.member.revision})
  });} catch {throw error(503,'unavailable','Hours could not be verified.');}
  if([400,403,409,412,413].includes(response.status))throw error(response.status,'conflict','Hours or access changed. Reload before acting.');
  if(!response.ok || response.status>=300&&response.status<400)throw error(503,'unavailable','Hours could not be verified.');
  let data;
  try {const text=await response.text();if(text.length>500000)throw Error('large');data=JSON.parse(text);}catch{throw error(503,'unavailable','Hours could not be verified.');}
  if(action==='list') {
    if(data?.schema!==1 || !Array.isArray(data.entries)||data.entries.length>500 ||
      data.billedMinutes!==null||data.amountOwed!==null||data.amountStatus!=='confirmed_ech_pay_rules_missing' ||
      !data.entries.every(e=>uuid(e.id)&&uuid(e.visitId)&&uuid(e.staffId)&&typeof e.workerName==='string'&&
        Number.isSafeInteger(e.version)&&e.version>0&&['submitted','returned','approved'].includes(e.status)&&
        stamp(e.actualStart)&&stamp(e.actualEnd)&&clockStamp(e.submittedAt)&&integer(e.unpaidBreakMinutes)&&
        (e.approvedPayableMinutes===null||integer(e.approvedPayableMinutes))&&Array.isArray(e.events)&&
        (role!=='staff'||e.staffId===current.principal.id)))throw error(503,'unavailable','Hours could not be verified.');
  } else if(data?.schema!==1||data.visitId!==payload.visitId||data.operationId!==payload.operationId||
    data.version!==(action==='submit'?payload.expectedVersion+1:payload.expectedVersion)||
    data.status!==(action==='submit'?'submitted':action==='approve'?'approved':'returned')||!clockStamp(data.recordedAt))
    throw error(503,'unavailable','Hours decision could not be verified.');
  return data;
}
