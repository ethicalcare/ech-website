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
export async function readStaffFutureAvailability(current,id,fetcher){
  const manager=access(current,id);
  return project(await rpc(current,'ech_staff_future_availability_read',{p_staff:id},fetcher),id,manager);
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
  const receipt=await rpc(current,'ech_staff_future_availability_save',{
    p_staff:body.id,p_expected_version:body.expectedVersion,p_employment_type:body.employmentType,p_windows:body.windows
  },fetcher);
  if(!receipt||receipt.status!=='saved'||receipt.version!==body.expectedVersion+1)
    throw new AdminError(502,'write_unconfirmed','Availability save could not be confirmed. Reload the profile.');
  const view=await readStaffFutureAvailability(current,body.id,fetcher);
  if(view.version!==receipt.version||view.employmentType!==body.employmentType||JSON.stringify(view.windows)!==JSON.stringify(body.windows))
    throw new AdminError(502,'write_unconfirmed','Availability save could not be confirmed. Reload the profile.');
  return {status:'saved',...view};
}
