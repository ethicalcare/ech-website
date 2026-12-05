import {AdminError, exact, UUID} from './shared-commands.js';
import {capabilities} from './permissions.js';
import {rpc} from './shared-repository.js';

const types=['unclassified','full_time','part_time','casual'];
const kinds=['available','unavailable'];
const instant=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const invalid=()=>new AdminError(400,'invalid_request','Review the future availability fields.');
const unconfirmed=()=>new AdminError(502,'read_unconfirmed','Future availability could not be confirmed. Reload the profile.');
function access(current,id){
  if(!UUID.test(id||''))throw invalid();
  const member=current.member;
  if(!member?.active)throw new AdminError(403,'forbidden','This profile is not available.');
  const manager=capabilities(member).includes('users.manage');
  if(!manager&&(member.user_id!==id||member.operational_role!=='staff'||member.application_admin||member.technical_admin||member.delegated_user_admin))
    throw new AdminError(403,'forbidden','This profile is not available.');
  return manager;
}
function timestamp(value){return typeof value==='string'&&instant.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;}
// PostgreSQL emits timestamptz as +00:00 and may omit zero milliseconds.
function databaseTimestamp(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!Number.isFinite(Date.parse(value)))throw unconfirmed();
  return new Date(value).toISOString();
}
function windows(value, future=false){
  if(!Array.isArray(value)||value.length>100)throw invalid();
  let previousEnd=0;
  for(const window of value){
    exact(window,['start','end','kind']);
    if(!kinds.includes(window.kind)||!timestamp(window.start)||!timestamp(window.end))throw invalid();
    const start=Date.parse(window.start),end=Date.parse(window.end);
    if(start>=end||start<previousEnd||end-start>366*24*60*60*1000||future&&start<Date.now())throw invalid();
    previousEnd=end;
  }
  return value;
}
function project(raw,id,manager){
  if(raw===null)throw new AdminError(404,'not_found','Create the staff profile first.');
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||!Number.isSafeInteger(raw.version)||raw.version<0||!types.includes(raw.employmentType))throw unconfirmed();
  if(!Array.isArray(raw.windows)||raw.windows.length>100)throw unconfirmed();
  const normalized=[];
  for(const window of raw.windows){
    try{exact(window,['start','end','kind']);}catch{throw unconfirmed();}
    if(!kinds.includes(window.kind))throw unconfirmed();
    normalized.push({start:databaseTimestamp(window.start),end:databaseTimestamp(window.end),kind:window.kind});
  }
  try{windows(normalized);}catch{throw unconfirmed();}
  let conflicts;
  if(manager){
    if(!Array.isArray(raw.conflicts))throw unconfirmed();
    conflicts=raw.conflicts.map(conflict=>{
      try{exact(conflict,['visitId','status','start','end','reason']);}catch{throw unconfirmed();}
      if(!UUID.test(conflict.visitId||'')||!['Assigned','Confirmed','In progress'].includes(conflict.status)||!['unavailable_overlap','missing_available_coverage'].includes(conflict.reason))throw unconfirmed();
      return {visitId:conflict.visitId,status:conflict.status,start:databaseTimestamp(conflict.start),end:databaseTimestamp(conflict.end),reason:conflict.reason};
    });
  }
  // Reconstruct the public envelope; never forward an unexpected RPC field.
  return {schema:1,id,version:raw.version,employmentType:raw.employmentType,
    windows:normalized,...(manager?{conflicts}:{})};
}
const cursorTime=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value));
function micros(value){
  if(!cursorTime(value))throw unconfirmed();
  const fraction=(value.match(/\.(\d{1,6})/)?.[1]||'').padEnd(6,'0');
  return BigInt(Date.parse(value))*1000n+BigInt(fraction.slice(3));
}
export async function readStaffFutureAvailabilityPage(current,id,params,fetcher){
  const manager=access(current,id);
  const cutoff=params.get('cutoff'),after=params.get('after'),version=params.get('version');
  const first=cutoff===null&&after===null&&version===null;
  if(!first&&(!cursorTime(cutoff)||!cursorTime(after)||typeof version!=='string'||!/^(0|[1-9]\d*)$/.test(version)||!Number.isSafeInteger(Number(version))))throw invalid();
  const raw=await rpc(current,'ech_staff_future_availability_read_v2',{p_staff:id,p_cutoff:cutoff,p_after:after,p_version:first?null:Number(version)},fetcher);
  if(raw===null)throw new AdminError(404,'not_found','Create the staff profile first.');
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||!Number.isSafeInteger(raw.version)||raw.version<0||!types.includes(raw.employmentType)||!cursorTime(raw.cutoff)||(!first&&(raw.version!==Number(version)||raw.cutoff!==cutoff))||!Array.isArray(raw.history)||!Array.isArray(raw.windows)||raw.history.length>100||raw.windows.length>100)throw unconfirmed();
  const normalize=items=>{
    let previousEnd=null;
    return items.map(w=>{
      try{exact(w,['start','end','kind']);}catch{throw unconfirmed();}
      if(!kinds.includes(w.kind))throw unconfirmed();
      const start=micros(w.start),end=micros(w.end);
      if(start>=end||(previousEnd!==null&&start<previousEnd)||end-start>31622400000000n)throw unconfirmed();
      previousEnd=end;
      return {start:w.start,end:w.end,kind:w.kind};
    });
  };
  const history=normalize(raw.history),upcoming=normalize(raw.windows);
  if(history.some(w=>micros(w.start)>=micros(raw.cutoff))||upcoming.some(w=>micros(w.start)<micros(raw.cutoff))||
     (after!==null&&history.some(w=>micros(w.start)<=micros(after)))||
     (history.length===100?raw.nextAfter!==history[99].start:raw.nextAfter!==null))throw unconfirmed();
  const conflicts=manager?project({version:raw.version,employmentType:raw.employmentType,windows:[],conflicts:raw.conflicts},id,true).conflicts:undefined;
  return {schema:2,id,version:raw.version,employmentType:raw.employmentType,cutoff:raw.cutoff,history,windows:upcoming,nextAfter:raw.nextAfter,...(manager?{conflicts}:{})};
}
export async function readStaffFutureAvailability(current,id,fetcher){
  const manager=access(current,id);
  const page=await readStaffFutureAvailabilityPage(current,id,new URLSearchParams(),fetcher);
  return project({version:page.version,employmentType:page.employmentType,windows:page.windows,...(manager?{conflicts:page.conflicts}:{})},id,manager);
}
export async function saveStaffFutureAvailability(current,body,fetcher){
  exact(body,['action','id','expectedVersion','employmentType','windows']);
  if(body.action!=='futureAvailability')throw invalid();
  const manager=access(current,body.id);
  if(!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0||body.expectedVersion>=Number.MAX_SAFE_INTEGER||!types.includes(body.employmentType))throw invalid();
  windows(body.windows,true);
  // The RPC independently checks active session, target scope and classification.
  // Do not trust the client's employment type even for a staff-owned window save.
  if(!manager){
    const before=await readStaffFutureAvailability(current,body.id,fetcher);
    if(before.version!==body.expectedVersion)throw new AdminError(409,'conflict','Availability changed. Reload before saving.');
    if(before.employmentType!==body.employmentType)throw new AdminError(403,'forbidden','Only management can classify employment.');
  }
  const receipt=await rpc(current,'ech_staff_future_availability_save_v2',{
    p_staff:body.id,p_expected_version:body.expectedVersion,p_employment_type:body.employmentType,p_windows:body.windows
  },fetcher);
  if(!receipt||receipt.status!=='saved'||receipt.version!==body.expectedVersion+1||receipt.employmentType!==body.employmentType||!Array.isArray(receipt.windows)||receipt.windows.length!==body.windows.length||receipt.windows.some((w,i)=>!w||Object.keys(w).sort().join(',')!=='end,kind,start'||w.start!==body.windows[i].start||w.end!==body.windows[i].end||w.kind!==body.windows[i].kind))
    throw new AdminError(502,'write_unconfirmed','Availability save could not be confirmed. Reload the profile.');
  const view=await readStaffFutureAvailability(current,body.id,fetcher);
  if(view.version!==receipt.version||view.employmentType!==body.employmentType||JSON.stringify(view.windows)!==JSON.stringify(body.windows))
    throw new AdminError(502,'write_unconfirmed','Availability save could not be confirmed. Reload the profile.');
  return {status:'saved',...view};
}
