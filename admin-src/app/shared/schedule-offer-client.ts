import {SharedError, uuid, exact} from './live-model.ts';
import {readJson, requestOptions, statusError} from './session.ts';
import type {ScheduleVisit} from './schedule-client.ts';
import type {ScheduleCommandClient} from './schedule-command-client.ts';

type Role='owner'|'manager'|'staff';
export type Offer={id:string;workerId:string;deadline:string;status:'pending'|'accepted'|'declined'|'expired'|'replaced'};
export type OfferSnapshot={schema:1;visitId:string;revision:number;offer:Offer|null};
export type OfferCommand={type:'offer';visitId:string;workerId:string;deadline:string}|{type:'accept_offer'|'decline_offer'|'expire_offer'|'withdraw_offer'|'cancel_offer';visitId:string;offerId:string};
export type OfferEnvelope={schema:2;operationId:string;expectedRevision:number;expectedRole:Role;membershipRevision:number;command:OfferCommand};
export class OfferRejected extends SharedError {}
const uncertain=()=>new SharedError('write_unconfirmed','The offer outcome is unknown. Your exact request is retained; retry it before preparing another.');
const validId=(value:unknown):value is string=>typeof value==='string' && value.length===36 && uuid(value);
const validRevision=(value:unknown)=>Number.isSafeInteger(value)&&typeof value==='number'&&value>0&&value<9007199254740991;
const validDeadline=(value:unknown):value is string=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
export function createScheduleOfferClient(fetcher:typeof fetch,actor:string,role:Role,schedule:ScheduleCommandClient){
  async function send(url:string,signal:AbortSignal,envelope?:OfferEnvelope){
    signal.throwIfAborted();
    const options=requestOptions(),combined=options.signal?AbortSignal.any([signal,options.signal]):signal;
    const check=()=>{signal.throwIfAborted();if(combined.aborted)throw uncertain();};
    let response:Response;
    try {response=await fetcher(url,{...options,method:envelope?'POST':'GET',signal:combined,
      headers:{Accept:'application/json','X-ECH-Schedule-Actor':actor,'X-ECH-Schedule-Role':role,...(envelope?{'Content-Type':'application/json'}:{})},
      ...(envelope?{body:JSON.stringify(envelope)}:{})});}catch{check();throw uncertain();}
    check();
    if(response.status===401)throw new SharedError('unauthenticated','Sign in again before checking offers.');
    let data:unknown;try{data=await readJson(response,16384);}catch{check();throw uncertain();}
    check();
    if(response.status!==200){
      if(response.status===403)throw new SharedError('forbidden','Offer access is no longer available. Reopen the workspace.');
      if(response.status===409||response.status===412)throw envelope?new OfferRejected('schedule_conflict','The offer, visit or access changed. Retain the request until its outcome is known.'):new SharedError('schedule_conflict','Offer access or visit changed. Reload the visit.');
      if(response.status===400)throw envelope?new OfferRejected('invalid_request','Check the offer request.'):statusError(400);
      throw uncertain();
    }
    return data;
  }
  async function read(visit:ScheduleVisit,signal:AbortSignal):Promise<OfferSnapshot>{
    if(!validId(actor)||!validId(visit.id)||!validRevision(visit.revision))throw new SharedError('invalid_local_request','Invalid offer read.');
    const access=await schedule.availability(signal);
    if(!validRevision(access.membershipRevision))throw uncertain();
    const value=exact(await send(`/api/admin/operations?visitOffer=1&visitId=${encodeURIComponent(visit.id)}&membershipRevision=${access.membershipRevision}`,signal),['schema','offer','visitId']);
    if(value.schema!==1||value.visitId!==visit.id)throw uncertain();
    let checked:Offer|null=null;
    if(value.offer!==null){
      const offer=exact(value.offer,['id','visitId','workerId','deadline','status']);
      if(offer.visitId!==visit.id||!validId(offer.id)||!validId(offer.workerId)||!validDeadline(offer.deadline)||!['pending','accepted','declined','expired','replaced'].includes(offer.status as string)
        ||offer.status==='pending'&&(visit.status!=='Assigned'||visit.workerId!==offer.workerId))throw uncertain();
      checked={id:offer.id,workerId:offer.workerId,deadline:offer.deadline,status:offer.status as Offer['status']};
    }
    return {schema:1,visitId:visit.id,revision:visit.revision,offer:checked};
  }
  async function commit(envelope:OfferEnvelope,signal:AbortSignal,observed:ScheduleVisit):Promise<{visit:ScheduleVisit;offer:OfferSnapshot}>{
    const c=envelope.command;
    if(envelope.schema!==2||!validId(envelope.operationId)||!validRevision(envelope.expectedRevision)||!validRevision(envelope.membershipRevision)
      ||envelope.expectedRole!==role||envelope.expectedRevision!==observed.revision||c.visitId!==observed.id
      ||(c.type==='offer' ? !validId(c.workerId)||!validDeadline(c.deadline)||Date.parse(c.deadline)<=Date.now()||Date.parse(c.deadline)>=Date.parse(observed.start)
        : !validId(c.offerId)))throw new SharedError('invalid_local_request','Check the selected worker, deadline, and current visit. No request was sent.');
    const frozen=JSON.parse(JSON.stringify(envelope)) as OfferEnvelope;
    const raw={schema:1,operationId:frozen.operationId,visitId:frozen.command.visitId,
      visitRevision:frozen.expectedRevision,membershipRevision:frozen.membershipRevision,
      command:frozen.command.type==='offer'
        ? {type:'offer',workerId:frozen.command.workerId,deadline:frozen.command.deadline}
        : {type:frozen.command.type,offerId:frozen.command.offerId}};
    const result=await send('/api/admin/operations?visitOffer=1',signal,raw as unknown as OfferEnvelope) as any;
    if(!result||Object.keys(result).sort().join(',')!=='offerId,receipt,visit'||!validId(result.offerId)
      ||!result.receipt||Object.keys(result.receipt).sort().join(',')!=='expectedRevision,operationId,revision'
      ||result.receipt.operationId!==frozen.operationId||result.receipt.expectedRevision!==observed.revision||result.receipt.revision!==observed.revision+1
      ||result.visit?.id!==observed.id||result.visit?.revision!==observed.revision+1
      ||result.visit?.clientId!==observed.clientId||result.visit?.service!==observed.service||result.visit?.start!==observed.start||result.visit?.end!==observed.end
      )throw uncertain();
    if(c.type==='offer' ? result.offerId!==frozen.operationId||result.visit?.workerId!==c.workerId||result.visit?.status!=='Assigned'
      : result.offerId!==c.offerId||result.visit?.workerId!==(c.type==='accept_offer'?observed.workerId:null)||result.visit?.status!==(c.type==='accept_offer'?'Confirmed':c.type==='cancel_offer'?'Cancelled':'Open'))throw uncertain();
    if(!result||result.visit?.id!==observed.id||result.visit?.revision!==observed.revision+1||result.visit?.clientId!==observed.clientId
      ||result.visit?.service!==observed.service||result.visit?.start!==observed.start||result.visit?.end!==observed.end)throw uncertain();
    let current:ScheduleVisit,offer:OfferSnapshot;
    try{current=await schedule.reload(result.visit,signal,frozen.membershipRevision);offer=await read(current,signal);}
    catch(error){signal.throwIfAborted();if(error instanceof SharedError&&['forbidden','scope_changed','unauthenticated'].includes(error.code))throw error;throw uncertain();}
    if(!(['id','clientId','workerId','service','start','end','status','revision'] as const).every(key=>current[key]===result.visit[key])
      ||c.type==='offer'&&(offer.offer?.id!==frozen.operationId||offer.offer.status!=='pending')
      ||c.type!=='offer'&&offer.offer?.id===c.offerId&&offer.offer.status==='pending')throw uncertain();
    return {visit:current,offer};
  }
  return {read,commit};
}
