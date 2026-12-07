import { type FormEvent, type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import {isScheduleCommand} from '../../../lib/operations/schedule-command-wire.js';
import {ScheduleCommandRejected} from './schedule-command-client';
import { SharedError, type OperationalRole } from './live-model';
import type { ScheduleIdentity, ScheduleVisit } from './schedule-client';
import type { ScheduleCommand, ScheduleCommandAccess, ScheduleCommandClient, SchedulingCommand } from './schedule-command-client';
import { reportLocalTime, reportUtcTime } from './visit-time';
import {createScheduleOfferClient,OfferRejected,type OfferEnvelope,type OfferSnapshot,type OfferCommand} from './schedule-offer-client';
import './shared-schedule-commands.css';

export function SharedScheduleCommands({visit,active,role,staff,client,actor,fetcher,onConfirmed,onScopeFailure,onLeaveStateChange,onStale,renderReceiptStatus}: {
  visit:ScheduleVisit;active:boolean;role:Exclude<OperationalRole,null>;staff:ScheduleIdentity[];client:ScheduleCommandClient;
  actor?:string;fetcher?:typeof fetch;
  onConfirmed:(visit:ScheduleVisit)=>void;onScopeFailure:(code:string)=>void;
  onLeaveStateChange:(state:{dirty:boolean;pending:boolean;retained?:boolean})=>void;
  onStale:()=>void;
  renderReceiptStatus?: (command:ScheduleCommand)=>ReactNode;
}) {
  const [access,setAccess]=useState<ScheduleCommandAccess|null>(null);
  const [accessFailed,setAccessFailed]=useState(false);
  const [mode,setMode]=useState<SchedulingCommand['type']>(role==='staff'?'confirm':'reschedule');
  const [draft,setDraft]=useState(()=>({workerId:visit.workerId??'',start:reportLocalTime(visit.start),end:reportLocalTime(visit.end),
    reasons:{assign:'',unassign:'',reschedule:'',cancel:'',confirm:''}}));
  const [pending,setPending]=useState<ScheduleCommand|null>(null);
  const [offerState,setOfferState]=useState<OfferSnapshot|null>(null),[offerFailed,setOfferFailed]=useState(false);
  const [offerWorker,setOfferWorker]=useState(''),[offerDeadline,setOfferDeadline]=useState('');
  const [offerPending,setOfferPending]=useState<OfferEnvelope|null>(null),[offerRejected,setOfferRejected]=useState(false),[offerBusy,setOfferBusy]=useState(false);
  const [offerMessage,setOfferMessage]=useState('');
  const offerUncertain=useRef(false),offerOwner=useRef(false),offerGeneration=useRef(0);
  useLayoutEffect(()=>{offerGeneration.current+=1;},[active,actor,role,visit.id]);
  const offerReload=useRef<AbortController|null>(null);
  const offerReloadGeneration=useRef(0);
  useLayoutEffect(()=>{
    offerReloadGeneration.current+=1;
    if(offerReload.current){offerReload.current.abort();offerReload.current=null;setOfferBusy(false);}
    return ()=>{offerReloadGeneration.current+=1;offerReload.current?.abort();};
  },[active,actor,role,visit.id,visit.revision,client,fetcher]);
  const offerClient=useRef<ReturnType<typeof createScheduleOfferClient>|null>(null);
  offerClient.current=actor&&fetcher?createScheduleOfferClient(fetcher,actor,role,client):null;
  const [dirty,setDirty]=useState(false);
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(false),[rejected,setRejected]=useState(false),[retry,setRetry]=useState(0);
  const controller=useRef<AbortController|null>(null),generation=useRef(0),id=useId();
  const outcomeUncertain=useRef(false),mutationOwner=useRef<AbortController|null>(null);
  const confirmed=useRef(onConfirmed);confirmed.current=onConfirmed;
  const scopeFailure=useRef(onScopeFailure);scopeFailure.current=onScopeFailure;
  const leaveChange=useRef(onLeaveStateChange);leaveChange.current=onLeaveStateChange;
  const stale=useRef(onStale);stale.current=onStale;
  const membership=useRef<number|null>(null);
  const previousWorker=useRef(visit.workerId??'');
  useLayoutEffect(()=>{leaveChange.current({dirty:dirty||!!offerWorker||!!offerDeadline,pending:!!pending&&!rejected||!!offerPending&&!offerRejected,retained:!!pending||!!offerPending});},[pending,dirty,rejected,offerPending,offerRejected,offerWorker,offerDeadline]);
  useLayoutEffect(()=>{
    if(!actor||!fetcher)return;
    const request=new AbortController();setOfferState(null);setOfferFailed(false);
    if(active)offerClient.current!.read(visit,request.signal).then(value=>{if(!request.signal.aborted)setOfferState(value);}).catch(failure=>{
      if(request.signal.aborted)return;setOfferFailed(true);
      if(failure instanceof SharedError&&['unauthenticated','scope_changed','forbidden'].includes(failure.code))scopeFailure.current(failure.code);
    });
    return ()=>request.abort();
  },[active,actor,fetcher,client,role,visit.id,visit.revision,retry]);
  async function executeOffer(command:OfferEnvelope){
    if(!active||offerOwner.current||offerReload.current||!offerClient.current)return;
    offerOwner.current=true;setOfferBusy(true);setOfferMessage('Checking the offer receipt and current visit…');
    const previouslyUncertain=offerUncertain.current;offerUncertain.current=true;
    const request=new AbortController(),generationAtStart=offerGeneration.current;
    try{
      const result=await offerClient.current.commit(command,request.signal,visit);
      if(generationAtStart!==offerGeneration.current)return;
      offerUncertain.current=false;setOfferPending(null);setOfferRejected(false);setOfferState(result.offer);
      setOfferMessage('Offer change confirmed against the current visit.');
      if(command.command.type==='offer'){setOfferWorker('');setOfferDeadline('');}
      confirmed.current(result.visit);
    }catch(failure){
      if(generationAtStart!==offerGeneration.current)return;
      const neverSent=!previouslyUncertain&&(failure instanceof OfferRejected||failure instanceof SharedError&&failure.code==='invalid_local_request');
      offerUncertain.current=!neverSent;setOfferRejected(neverSent);
      setOfferMessage(failure instanceof SharedError?failure.message:'Offer outcome is unknown. Retry the exact request.');
      if(failure instanceof SharedError&&['unauthenticated','scope_changed','forbidden'].includes(failure.code))scopeFailure.current(failure.code);
      if(failure instanceof SharedError&&['schedule_conflict','write_unconfirmed'].includes(failure.code))stale.current();
    }finally{offerOwner.current=false;setOfferBusy(false);}
  }
  function submitOffer(type:OfferCommand['type']){
    if(!active||offerOwner.current||offerReload.current||pending||offerPending||!access?.enabled||!offerState||offerState.revision!==visit.revision)return;
    if(type==='offer'?(role==='staff'||visit.status!=='Open'&&offerState.offer?.status!=='pending')
      :offerState.offer?.status!=='pending'||visit.status!=='Assigned'||(['expire_offer','withdraw_offer','cancel_offer'].includes(type) ? role==='staff'||(type==='expire_offer'&&Date.parse(offerState.offer.deadline)>Date.now())
        :role!=='staff'||Date.parse(offerState.offer.deadline)<=Date.now()))return;
    let deadline='';
    if(type==='offer')try{deadline=reportUtcTime(offerDeadline);}catch(failure){setOfferMessage(failure instanceof Error?failure.message:'Check the Vancouver deadline.');return;}
    if(type==='offer'&&(!offerWorker||Date.parse(deadline)<=Date.now()||Date.parse(deadline)>=Date.parse(visit.start))){
      setOfferMessage('Select a staff member and a future deadline before the visit starts. No request was sent.');return;
    }
    const command:OfferCommand=type==='offer'?{type,visitId:visit.id,workerId:offerWorker,deadline}
      :{type,visitId:visit.id,offerId:offerState.offer!.id};
    const request:OfferEnvelope=Object.freeze({schema:2,operationId:crypto.randomUUID(),expectedRevision:visit.revision,
      expectedRole:role,membershipRevision:access.membershipRevision,command:Object.freeze(command)});
    offerUncertain.current=false;leaveChange.current({dirty:true,pending:true,retained:true});setOfferPending(request);void executeOffer(request);
  }
  async function reloadOffer(){
    if(!active||offerOwner.current||offerReload.current||offerUncertain.current||offerPending&&!offerRejected||!access||!offerClient.current)return;
    const request=new AbortController(),generationAtStart=offerReloadGeneration.current,readClient=offerClient.current;
    offerReload.current=request;
    const current=()=>!request.signal.aborted&&generationAtStart===offerReloadGeneration.current;
    setOfferBusy(true);
    try{const next=await client.reload(visit,request.signal,access.membershipRevision);
      if(!current())return;
      const snapshot=await readClient.read(next,request.signal);if(!current())return;setOfferState(snapshot);setOfferPending(null);setOfferRejected(false);
      confirmed.current(next);setOfferMessage('Current visit and offer reloaded. Your draft is retained.');
    }catch(failure){if(!current())return;setOfferMessage('Offer reload failed. Your exact request is retained.');
      if(failure instanceof SharedError&&['unauthenticated','scope_changed','forbidden'].includes(failure.code))scopeFailure.current(failure.code);
    }finally{if(offerReload.current===request){offerReload.current=null;if(current())setOfferBusy(false);}}
  }
  // Follow a changed assignment only when the worker selection was unedited.
  // Preserve separately edited assignment choices and all action reasons.
  useLayoutEffect(()=>{
    const currentWorker=visit.workerId??'', priorWorker=previousWorker.current;
    previousWorker.current=currentWorker;
    if(currentWorker!==priorWorker && draft.workerId===priorWorker){
      const next={...draft,workerId:currentWorker};setDraft(next);setDirty(hasDraft(next,visit));
    }
    if(role!=='staff' && mode==='unassign' && !visit.workerId)setMode('reschedule');
  },[visit.workerId]);
  useLayoutEffect(()=>{
    const current=++generation.current;controller.current?.abort();mutationOwner.current=null;setBusy(false);setAccess(null);setAccessFailed(false);
    if(!active)return;
    const request=new AbortController();controller.current=request;
    client.availability(request.signal).then(value=>{
      if(request.signal.aborted || current!==generation.current)return;
      if(membership.current!==null && membership.current!==value.membershipRevision)
        throw new SharedError('scope_changed','Account access changed. Reopen the workspace.');
      membership.current=value.membershipRevision;setAccess(value);
    }).catch(failure=>{
      if(request.signal.aborted || current!==generation.current)return;
      setAccessFailed(true);
      if(failure instanceof SharedError && ['unauthenticated','scope_changed','conflict','forbidden'].includes(failure.code))scopeFailure.current(failure.code);
    });
    return ()=>{request.abort();controller.current?.abort();};
  },[client,active,visit.id,visit.revision,retry]);
  async function execute(command:ScheduleCommand) {
    if(!active||mutationOwner.current)return;
    controller.current?.abort();const request=new AbortController();mutationOwner.current=request;controller.current=request;const current=generation.current;
    const previouslyUncertain=outcomeUncertain.current;outcomeUncertain.current=true;
    setBusy(true);setError(false);setRejected(false);setMessage('Checking the command receipt and reloading the current shared schedule…');
    try {
      const result=await client.commit(command,request.signal,visit);
      if(request.signal.aborted || current!==generation.current)return;
      const action=command.command.type;
      const nextDraft={workerId:action==='assign'||action==='unassign'?result.visit.workerId??'':draft.workerId,
        start:action==='reschedule'?reportLocalTime(result.visit.start):draft.start,
        end:action==='reschedule'?reportLocalTime(result.visit.end):draft.end,
        reasons:{...draft.reasons,[action]:''}};
      // Saving one action must not remove leave protection for another action's
      // edited fields, even when its reason has not been written yet.
      outcomeUncertain.current=false;setPending(null);setDirty(hasDraft(nextDraft,result.visit));setDraft(nextDraft);
      if(role!=='staff')setMode('reschedule');
      setMessage('Confirmed schedule change. The current shared schedule was rechecked.');confirmed.current(result.visit);
    } catch(failure) {
      if(request.signal.aborted || current!==generation.current)return;
      setError(true);setMessage(failure instanceof SharedError?failure.message:'The change could not be confirmed. The draft and exact request are retained.');
      // Only a first definite transport rejection or local preflight failure
      // permits recovery. Lost/acknowledged outcomes and any earlier uncertainty
      // retain the exact request even if a later attempt is rejected.
      const neverSent=!previouslyUncertain && (failure instanceof ScheduleCommandRejected || failure instanceof SharedError && failure.code==='invalid_local_request');
      outcomeUncertain.current=!neverSent;setRejected(neverSent);
      if(failure instanceof SharedError && ['schedule_conflict','stale_visit','write_unconfirmed'].includes(failure.code))stale.current();
      if(failure instanceof SharedError && ['unauthenticated','scope_changed'].includes(failure.code))scopeFailure.current(failure.code);
    } finally {if(mutationOwner.current===request)mutationOwner.current=null;if(!request.signal.aborted && current===generation.current)setBusy(false);}
  }
  async function reconcile() {
    if(outcomeUncertain.current || pending && !rejected)return;
    controller.current?.abort();const request=new AbortController();controller.current=request;const current=generation.current;
    setBusy(true);setError(false);
    try {
      const membershipRevision=pending?.membershipRevision??membership.current;
      if(!membershipRevision)throw new SharedError('scope_changed','Current schedule access could not be confirmed.');
      const next=await client.reload(visit,request.signal,membershipRevision);
      if(request.signal.aborted || current!==generation.current)return;
      setPending(null);setRejected(false);setMessage('Current visit reloaded. Your draft is retained. Compare it with the current visit before sending a new request.');confirmed.current(next);setRetry(value=>value+1);
      if(role!=='staff' && (mode==='unassign'&&!next.workerId || mode==='confirm'&&next.status!=='Assigned'))setMode('reschedule');
    } catch(failure) {
      if(request.signal.aborted || current!==generation.current)return;
      setError(true);setMessage('The current visit could not be reloaded. Your draft and exact request are retained.');
      if(failure instanceof SharedError && ['unauthenticated','scope_changed','forbidden','conflict'].includes(failure.code))scopeFailure.current(failure.code);
    } finally {if(!request.signal.aborted && current===generation.current)setBusy(false);}
  }
  function hasDraft(value:typeof draft,current:ScheduleVisit) {
    return Object.values(value.reasons).some(reason=>reason.trim().length>0)
      || value.workerId!==(current.workerId??'')
      || value.start!==reportLocalTime(current.start)
      || value.end!==reportLocalTime(current.end);
  }
  function discardActionDraft() {
    if(!active||role==='staff'||pending||busy||mutationOwner.current)return;
    const next={...draft,reasons:{...draft.reasons,[mode]:''},
      ...(mode==='assign'?{workerId:visit.workerId??''}:{}),
      ...(mode==='reschedule'?{start:reportLocalTime(visit.start),end:reportLocalTime(visit.end)}:{})};
    setDraft(next);setDirty(hasDraft(next,visit));setError(false);
    if(mode==='unassign'&&!visit.workerId)setMode('reschedule');
    setMessage('Unsubmitted edits for this action were discarded. Other action drafts are unchanged. No shared visit was changed.');
  }
  function submit(event:FormEvent) {
    // Synchronous ownership fences repeat events before disabled state renders.
    event.preventDefault();if(!active || mutationOwner.current || !access || pending || busy || offerPending || actor&&fetcher&&(!offerState||offerState.revision!==visit.revision))return;
    if(actor&&fetcher&&(mode==='assign'||mode==='confirm'&&offerState?.offer||offerState?.offer?.status==='pending')){setError(true);setMessage('This visit uses the offer workflow. No legacy assignment request was sent.');return;}
    if(mode==='unassign' && !visit.workerId){setError(true);setMessage('There is no current assignment to remove. You can discard this retained draft. No request was sent.');return;}
    if(mode==='confirm' && role!=='staff'){setMode('reschedule');setError(true);setMessage('This manager view waits for the assigned worker to confirm. No confirmation request was sent.');return;}
    let command:SchedulingCommand;
    try {
      command=mode==='confirm'?{type:'confirm'}:mode==='assign'?{type:'assign',workerId:draft.workerId,reason:draft.reasons.assign}
        :mode==='reschedule'?{type:'reschedule',start:reportUtcTime(draft.start),end:reportUtcTime(draft.end),reason:draft.reasons.reschedule}
          :{type:mode,reason:draft.reasons[mode]};
    } catch(failure) {setError(true);setMessage(failure instanceof Error?failure.message:'Check the Vancouver visit times.');return;}
    const request=Object.freeze({schema:1 as const,operationId:crypto.randomUUID(),visitId:visit.id,visitRevision:visit.revision,
      membershipRevision:access.membershipRevision,command:Object.freeze(command)});
    // Local validation has not sent a request. Keep the form editable rather
    // than treating invalid input as an unresolved or rejected server action.
    if(!isScheduleCommand(request)){
      setError(true);setMessage('Check the proposed times, staff selection and operational reason. The end must be after the start; choose a staff member for assignment and enter a reason of 3–500 characters without line breaks or control characters. No request was sent. Your draft is still editable.');return;
    }
    outcomeUncertain.current=false;leaveChange.current({dirty,pending:true});setPending(request);void execute(request);
  }
  const retained=pending && <div><p>Your draft and exact request are retained while this visit stays open.</p>
    {active && access?.enabled && renderReceiptStatus?.(pending)}
    <button type="button" disabled={busy} onClick={()=>void execute(pending)}>Retry exact schedule request</button>
    {rejected && <button type="button" disabled={busy} onClick={()=>void reconcile()}>{role==='staff'?'Discard rejected confirmation and reload':'Keep schedule draft and reload'}</button>}
  </div>;
  if(!active)return pending||dirty||offerPending||offerWorker||offerDeadline?<section className="shared-schedule-commands" aria-label="Retained schedule request">
    <p>Visit details are hidden while current access is checked. Your schedule draft is retained.</p>
    {message && <p role={error?'alert':'status'}>{message}</p>}{retained}
    {offerPending&&<p>Your exact offer request is retained. Reopen this visit to retry it.</p>}
    {!pending && !offerPending && <button type="button" disabled={busy} onClick={()=>void reconcile()}>{role==='staff'?'Discard rejected confirmation and reload':'Keep schedule draft and reload'}</button>}
  </section>:null;
  const manager=role==='manager'||role==='owner',editable=['Open','Assigned','Confirmed'].includes(visit.status);
  return <section className="shared-schedule-commands" aria-labelledby={`${id}-heading`}>
    <h3 id={`${id}-heading`}>Schedule changes</h3>
    {message && <p role={error?'alert':'status'} className="shared-visit-report__wording">{message}</p>}
    {!access && <>{accessFailed?<><p role="alert">Schedule command access could not be verified. The draft is retained in this open visit.</p><button type="button" onClick={()=>setRetry(value=>value+1)}>Retry schedule command access</button></>:<p role="status">Checking schedule command availability…</p>}</>}
    {access && !access.enabled && <p>Read-only. Schedule changes and assignment confirmation are not enabled here.</p>}
    {access?.enabled && <>
      {retained}
      {actor&&fetcher&&<section aria-label="Visit offer">
        {offerMessage&&<p role="status">{offerMessage}</p>}
        {offerPending&&<div><p>The exact offer request is retained. Do not create another request until its outcome is resolved.</p>
          <button type="button" disabled={offerBusy} onClick={()=>void executeOffer(offerPending)}>Retry exact offer request</button>
          {offerRejected&&<button type="button" disabled={offerBusy} onClick={()=>void reloadOffer()}>Keep offer draft and reload</button>}</div>}
        {offerFailed?<><p role="alert">Offer status could not be verified. Assignment and confirmation are blocked.</p><button type="button" onClick={()=>setRetry(n=>n+1)}>Retry offer status</button></>
          :!offerState?<p role="status">Checking this visit's offer…</p>:<>
          {offerState.offer?.status==='pending'&&<p role="status">Offer pending for {staff.find(s=>s.id===offerState.offer?.workerId)?.name??'assigned worker'} until {offerState.offer.deadline}.</p>}
          {manager&&['Open','Assigned'].includes(visit.status)&&(visit.status==='Open'||offerState.offer?.status==='pending')&&<form onSubmit={event=>{event.preventDefault();submitOffer('offer');}}>
            <fieldset disabled={offerBusy||!!offerPending||!!pending}>
              <legend>{offerState.offer?.status==='pending'?'Replace pending offer':'Offer this visit'}</legend>
              <label htmlFor={`${id}-offer-worker`}>Staff member</label><select id={`${id}-offer-worker`} required value={offerWorker} onChange={event=>setOfferWorker(event.target.value)}>
                <option value="">Choose staff</option>{staff.map(worker=><option key={worker.id} value={worker.id}>{worker.name}</option>)}</select>
              <label htmlFor={`${id}-offer-deadline`}>Response deadline · Vancouver</label>
              <input id={`${id}-offer-deadline`} type="datetime-local" required value={offerDeadline} onChange={event=>setOfferDeadline(event.target.value)}/>
              <p>The deadline must be after now and before the visit. The server checks staff eligibility.</p>
              <button type="submit">{offerState.offer?.status==='pending'?'Replace offer':'Send offer'}</button>
              <button type="button" onClick={()=>{setOfferWorker('');setOfferDeadline('');}}>Discard offer draft</button>
            </fieldset></form>}
          {offerState.offer?.status==='pending'&&visit.status==='Assigned'&&<div>
            {role==='staff'&&<><button type="button" disabled={offerBusy||!!offerPending||!!pending||Date.parse(offerState.offer.deadline)<=Date.now()} onClick={()=>submitOffer('accept_offer')}>Accept offer</button>
              <button type="button" disabled={offerBusy||!!offerPending||!!pending||Date.parse(offerState.offer.deadline)<=Date.now()} onClick={()=>submitOffer('decline_offer')}>Decline offer</button></>}
            {manager&&<><button type="button" disabled={offerBusy||!!offerPending||!!pending||Date.parse(offerState.offer.deadline)>Date.now()} onClick={()=>submitOffer('expire_offer')}>Expire overdue offer</button>
              <button type="button" disabled={offerBusy||!!offerPending||!!pending} onClick={()=>submitOffer('withdraw_offer')}>Withdraw offer for reassignment</button>
              <button type="button" disabled={offerBusy||!!offerPending||!!pending} onClick={()=>submitOffer('cancel_offer')}>Cancel visit and pending offer</button></>}
          </div>}
        </>}
      </section>}
      {manager && visit.status==='Assigned' && !offerState?.offer && <p role="status">Waiting for the assigned worker to confirm this visit. Managers can review or change the assignment; this view does not confirm on the worker’s behalf.</p>}
      {editable && (manager || visit.status==='Assigned'&&(!actor||!fetcher||offerState?.offer===null)) && <form onSubmit={submit} onChange={event=>{if(event?.target && (event.target as HTMLElement).id===`${id}-action`)return;leaveChange.current({dirty:true,pending:!!pending});setDirty(true);}}><fieldset disabled={busy||!!pending||!!offerPending||!!(actor&&fetcher&&!offerState)}>
        <legend>{manager?'Change this visit':'Confirm your assigned visit'}</legend>
        {manager && <><label htmlFor={`${id}-action`}>Action</label><select id={`${id}-action`} value={mode} onChange={event=>setMode(event.target.value as SchedulingCommand['type'])}>
          <option value="reschedule">Reschedule</option>{!actor&&<option value="assign">Assign or reassign staff</option>}
          {(visit.workerId || draft.reasons.unassign.length>0 || mode==='unassign') && (!actor||offerState?.offer===null) && <option value="unassign">{visit.workerId?'Remove assignment':'Remove assignment (retained draft only)'}</option>}<option value="cancel">Cancel visit</option>

        </select></>}
        {mode==='assign' && <><label htmlFor={`${id}-worker`}>Staff member</label><select id={`${id}-worker`} required value={draft.workerId} onChange={event=>setDraft(old=>({...old,workerId:event.target.value}))}>
          <option value="">Choose staff</option>{staff.map(worker=><option key={worker.id} value={worker.id}>{worker.name}</option>)}</select>
          <p>The roster labels staff; it does not establish eligibility. The server checks current service qualification, credentials, availability, overlap and travel rules.</p></>}
        {mode==='reschedule' && <><p>Enter the proposed visit times in Vancouver. Changing the time removes any previous confirmation.</p>
          <label htmlFor={`${id}-start`}>Proposed start · Vancouver</label><input id={`${id}-start`} type="datetime-local" step="0.001" required value={draft.start} onChange={event=>setDraft(old=>({...old,start:event.target.value}))}/>
          <label htmlFor={`${id}-end`}>Proposed end · Vancouver</label><input id={`${id}-end`} type="datetime-local" step="0.001" required value={draft.end} onChange={event=>setDraft(old=>({...old,end:event.target.value}))}/></>}
        {mode==='confirm'?<p>Confirming means you acknowledge this assignment. Only the currently assigned worker can confirm. This records no attendance or worked time.</p>
          :<><label htmlFor={`${id}-reason`}>Operational reason</label><textarea id={`${id}-reason`} required minLength={3} maxLength={500} value={draft.reasons[mode]} onChange={event=>setDraft(old=>({...old,reasons:{...old.reasons,[mode]:event.target.value}}))}/></>}
        {mode==='cancel' && <p>This cancels the visit and preserves its history.</p>}
        {mode==='unassign' && !visit.workerId && <p>There is no current assignment to remove. Review or discard this retained draft.</p>}
        <button type="submit" disabled={mode==='unassign'&&!visit.workerId}>{mode==='confirm'?'Confirm assignment':'Save schedule change'}</button>
        {manager&&<button type="button" onClick={discardActionDraft}>Discard this action's draft</button>}
        {manager&&<p>Discard clears only this action’s unsubmitted edits. It does not cancel a visit, undo a saved change or discard an unresolved request.</p>}
      </fieldset></form>}
      {!editable && <p>This visit is {visit.status.toLowerCase()}. Scheduling changes are unavailable for this status.</p>}
      {manager && <p>Managers can use New shared visit in the schedule to select existing recorded readiness and saved instruction version metadata. Source authoring and instruction content are unavailable here.</p>}
      <p>Drafts stay in memory while this visit remains open. Closing the visit or changing account clears them. Nursing assignment authority is unavailable.</p>
    </>}
  </section>;
}
