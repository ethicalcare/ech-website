import {AdminError, UUID} from './shared-commands.js';
import {requireOperational} from './permissions.js';
import {scheduleCommandsEnabled} from './operations-schedule-commands.js';
import {isScheduleVisit} from '../operations/schedule-command-wire.js';

const id = value => typeof value === 'string' && value.length === 36 && UUID.test(value) && value === value.toLowerCase();
const revision = value => Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
const shape = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
const deadline = value => typeof value === 'string'
  && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(value)
  && Number.isFinite(Date.parse(value));
const readUnavailable = () => new AdminError(503,'unavailable','Current visit offer could not be verified.');
const unknown = () => new AdminError(502,'write_unconfirmed','Offer result unknown. Keep the exact request and retry it to check its receipt.');

async function rpc(current, name, body, fetcher, writing) {
  const failure = writing ? unknown : readUnavailable;
  let response;
  try {
    response = await fetcher(current.config.base+'/rest/v1/rpc/'+name,{
      method:'POST',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10_000),
      headers:{apikey:current.config.key,Authorization:'Bearer '+current.token,'Content-Type':'application/json'},
      body:JSON.stringify(body),
    });
  } catch { throw failure(); }
  const errors={400:['invalid_request','Invalid visit offer request.'],401:['unauthenticated','Sign in again.'],
    403:['forbidden','Visit offer access denied.'],409:['scope_changed','Visit or account access changed. Reload before preparing a new request.'],
    412:['stale_visit','The visit changed. Reload before preparing a new request.']};
  if (errors[response.status]) throw new AdminError(response.status,...errors[response.status]);
  if (response.redirected || response.status!==200 || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') throw failure();
  let value;
  try {
    const reader=response.body?.getReader(); if(!reader) throw failure();
    const decoder=new TextDecoder('utf-8',{fatal:true}); let bytes=0, data='';
    try {
      for (;;) {
        const chunk=await reader.read(); if(chunk.done)break;
        bytes+=chunk.value.byteLength; if(bytes>16_384){await reader.cancel();throw failure();}
        data+=decoder.decode(chunk.value,{stream:true});
      }
    } finally { reader.releaseLock(); }
    value=JSON.parse(data+decoder.decode());
  } catch { throw failure(); }
  return value;
}

// Canonical session, same-origin POST, and actor/role header pins are enforced
// by handleAdmin and the Operations dispatchers before either RPC is called.
// Both RPCs must independently recheck live session, membership and assignment.
export async function readVisitOffer(current, params, env, fetcher) {
  requireOperational(current.member);
  if (!scheduleCommandsEnabled(env)) throw new AdminError(405,'disabled','Schedule offers are not enabled here.');
  if (params.size!==3 || [...params.keys()].some(key=>!['visitOffer','membershipRevision','visitId'].includes(key) || params.getAll(key).length!==1)
    || params.get('visitOffer')!=='1' || !id(params.get('visitId')) || !revision(current.member.revision))
    throw new AdminError(400,'invalid_request','Choose a current visit offer.');
  if (params.get('membershipRevision')!==String(current.member.revision))
    throw new AdminError(409,'scope_changed','Account access changed. Reopen the workspace.');
  const visitId=params.get('visitId');
  const result=await rpc(current,'ech_operations_visit_offer_read',
    {p_visit_id:visitId,p_membership_revision:current.member.revision},fetcher,false);
  // The read RPC returns only the pending offer. Its scope is verified again
  // here so a malformed or unscoped response never reaches the browser.
  if (!shape(result,['visitId','offer']) || result.visitId!==visitId || !(result.offer===null ||
    shape(result.offer,['id','visitId','workerId','deadline','status']) && id(result.offer.id)
      && result.offer.visitId===visitId && id(result.offer.workerId) && deadline(result.offer.deadline)
      && result.offer.status==='pending')) throw readUnavailable();
  return {schema:1,...result};
}

export async function writeVisitOffer(current, raw, env, fetcher) {
  requireOperational(current.member);
  if (!scheduleCommandsEnabled(env)) throw new AdminError(405,'disabled','Schedule offers are not enabled here.');
  if (!revision(current.member.revision)) throw readUnavailable();
  if (raw?.membershipRevision!==current.member.revision)
    throw new AdminError(409,'scope_changed','Account access changed. Reopen the workspace.');
  if (!shape(raw,['schema','operationId','visitId','visitRevision','membershipRevision','command'])
    || raw.schema!==1 || !id(raw.operationId) || !id(raw.visitId) || !revision(raw.visitRevision)
    || !revision(raw.membershipRevision) || !raw.command || typeof raw.command!=='object')
    throw new AdminError(400,'invalid_request','Check the exact visit offer command.');
  const c=raw.command, action=c.type;
  if (!['offer','accept_offer','decline_offer','expire_offer','withdraw_offer','cancel_offer'].includes(action)
    || !(action==='offer' ? shape(c,['type','workerId','deadline']) && id(c.workerId) && deadline(c.deadline)
      : shape(c,['type','offerId']) && id(c.offerId)))
    throw new AdminError(400,'invalid_request','Check the exact visit offer command.');
  const manager=['owner','manager'].includes(current.member.operational_role);
  if (['offer','expire_offer','withdraw_offer','cancel_offer'].includes(action) ? !manager : current.member.operational_role!=='staff')
    throw new AdminError(403,'forbidden','Visit offer action is not permitted for this role.');
  const envelope={schema:2,operationId:raw.operationId,expectedRevision:raw.visitRevision,
    expectedRole:current.member.operational_role,membershipRevision:raw.membershipRevision,
    command:{type:action,visitId:raw.visitId,...(action==='offer'?{workerId:c.workerId,deadline:c.deadline}:{offerId:c.offerId})}};
  const result=await rpc(current,'ech_operations_visit_offer',{p_envelope:envelope},fetcher,true);
  if (!shape(result,['visit','offerId','receipt']) || !isScheduleVisit(result.visit)
    || result.visit.id!==raw.visitId || result.visit.revision!==raw.visitRevision+1
    || result.offerId!==(action==='offer'?raw.operationId:c.offerId)
    || !shape(result.receipt,['operationId','expectedRevision','revision'])
    || result.receipt.operationId!==raw.operationId || result.receipt.expectedRevision!==raw.visitRevision
    || result.receipt.revision!==result.visit.revision
    || (action==='offer' && (result.visit.workerId!==c.workerId || result.visit.status!=='Assigned'))
    || (action==='accept_offer' && result.visit.status!=='Confirmed')
    || (['decline_offer','expire_offer','withdraw_offer'].includes(action) && (result.visit.status!=='Open' || result.visit.workerId!==null))
    || (action==='cancel_offer' && (result.visit.status!=='Cancelled' || result.visit.workerId!==null)))
    throw unknown();
  return result;
}
