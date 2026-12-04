'use client';
import './shared-visit-details.css';
import {VisitTaskWorkflow} from './VisitTaskWorkflow';
import {StaffVisitWorkflow} from './StaffVisitWorkflow';
import {VisitAttendance} from './VisitAttendance';
import {useCallback} from 'react';
import {scheduleLabel} from './schedule-window';
import type {VisitLeaveState} from './SharedVisitActions';
import {createCompletedTaskHistoryClient} from './completed-task-history-client';
import {SharedVisitReport} from './SharedVisitReport';
import {IncidentWorkspace} from './IncidentWorkspace';
import {createVisitReportClient} from './visit-report-client';
import {createWorkHoursClient} from './work-hours-client';
import {useEffect,useMemo,useState,useRef,useLayoutEffect} from 'react';
import {createVisitDetailClient,type VisitDetail} from './visit-detail-client';
import type {ScheduleIdentity,ScheduleVisit} from './schedule-client';

// Parent keys this view by account/role/feature scope and visit revision.
export function SharedVisitRead({actor,role,visit,clientName,fetcher,onClose,onVerificationFailure,active=true,staff=[],schedulingEnabled=false,actionsEnabled=false,onConfirmed,onLeaveStateChange,tasksEnabled=false,attendanceEnabled=false,incidentsEnabled=false,scope=""}:{tasksEnabled?:boolean;attendanceEnabled?:boolean;incidentsEnabled?:boolean;scope?:string;actor:string;role:'owner'|'manager'|'staff';visit:ScheduleVisit;clientName?:string;fetcher:typeof fetch;onClose:()=>void;onVerificationFailure?:()=>void;active?:boolean;staff?:ScheduleIdentity[];schedulingEnabled?:boolean;actionsEnabled?:boolean;onConfirmed?:(visit:ScheduleVisit)=>void;onLeaveStateChange?:(state:VisitLeaveState)=>void}){
 const loadCompletedHistory=useMemo(()=>createCompletedTaskHistoryClient(fetcher,actor,role),[fetcher,actor,role]);
 const heading=useRef<HTMLHeadingElement|null>(null);
 const focused=useRef(false);
 useLayoutEffect(()=>{if(active&&!focused.current&&heading.current){heading.current.focus();focused.current=true;}},[active]);
 const [leave,setLeave]=useState<VisitLeaveState>({dirty:false,pending:false});
 const [workflowLeave,setWorkflowLeave]=useState<VisitLeaveState>({dirty:false,pending:false});
 const [taskLeave,setTaskLeave]=useState<VisitLeaveState>({dirty:false,pending:false});
 const leaveChanged=useCallback((value:VisitLeaveState)=>setWorkflowLeave(value),[]);
 useEffect(()=>{const value={dirty:workflowLeave.dirty||taskLeave.dirty,pending:workflowLeave.pending||taskLeave.pending,retained:workflowLeave.retained||taskLeave.retained};setLeave(value);onLeaveStateChange?.(value);},[workflowLeave,taskLeave,onLeaveStateChange]);
 const scopeFailed=useCallback(()=>onVerificationFailure?.(),[onVerificationFailure]);
 const saved=useCallback((current:ScheduleVisit)=>onConfirmed?.(current),[onConfirmed]);
 const [reportOpen,setReportOpen]=useState(false);
 const [reportVersion,setReportVersion]=useState<number|null>(null);
 // A disposable preview runner opts its HTML into hours testing. This only
 // controls display; the separately injected server port checks all authority.
 const workHours=useMemo(()=>typeof document!=='undefined'&&document.documentElement?.dataset?.echWorkHoursPreview==='true'
  ?createWorkHoursClient(fetcher,actor,role):undefined,[fetcher,actor,role]);
 const loadReport=useMemo(()=>createVisitReportClient(fetcher,actor,role),[fetcher,actor,role]);
 const [retry,setRetry]=useState(0);
 const key=JSON.stringify([actor,role,visit.id,visit.revision,retry,active]);
 const [state,setState]=useState<{key:string;detail?:VisitDetail;error?:string}>({key:''});
 const detailGeneration=useRef(0);
 const detailController=useRef<AbortController|null>(null);
 const load=useMemo(()=>createVisitDetailClient(fetcher,actor,role),[fetcher,actor,role]);
 useEffect(()=>{
  const generation=++detailGeneration.current;const controller=new AbortController();detailController.current?.abort();detailController.current=controller;setState({key});
  if(!active)return()=>{detailGeneration.current++;controller.abort();};
  void load(visit.id,visit.revision,controller.signal).then(detail=>{if(generation===detailGeneration.current&&!controller.signal.aborted)setState({key,detail});}).catch(()=>{if(generation===detailGeneration.current&&!controller.signal.aborted)setState({key,error:'Visit details could not be verified. Reload the schedule if this visit has changed.'});});
  return()=>{detailGeneration.current++;controller.abort();};
 },[load,visit.id,visit.revision,key,active]);
 const reconciled=useCallback((current:ScheduleVisit)=>{setRetry(value=>value+1);onConfirmed?.(current);},[onConfirmed]);
 const reconciliationFailed=useCallback(()=>{detailGeneration.current++;detailController.current?.abort();setState({key,error:'Current visit details could not be verified. Your report draft is retained.'});setReportOpen(false);setReportVersion(null);},[key]);
 const visible=state.key===key?state:undefined,detail=visible?.detail;
 const showDetails=active&&detail&&!leave.pending&&!leave.retained;
 const labels={address:'Address',unit:'Unit',entry:'Entry instructions',preferences:'Visit preferences'} as const;
 return <section className="panel dashboard-card shared-visit-details" aria-label="Selected visit details">
  <header className="shared-visit-details__heading"><h3 ref={heading} tabIndex={-1}>Selected visit details</h3>
  <button type="button" disabled={leave.pending} onClick={onClose}>Close visit details</button></header>
  <p>Read-only details for the selected visit revision.</p><button type="button" disabled={leave.dirty||leave.pending||leave.retained} onClick={()=>setRetry(value=>value+1)}>Reload visit details</button>
  {!detail&&!visible?.error&&<p role="status">Loading visit details…</p>}
  {visible?.error&&<p role="alert">{visible.error}</p>}
  {showDetails&&<>
   {active&&<section aria-label="Selected visit assignment"><h4>Scheduled visit responsibility</h4><dl>
    <dt>Client</dt><dd>{clientName??'Name unavailable'}</dd>
    <dt>Assigned worker</dt><dd>{visit.workerId===null?'Unassigned':staff.find(person=>person.id===visit.workerId)?.name||'Assigned worker name unavailable'}</dd>
    <dt>Scheduled service</dt><dd>{visit.service}</dd>
    <dt>Scheduled time · Vancouver</dt><dd><time dateTime={visit.start}>{scheduleLabel(visit.start)}</time> – <time dateTime={visit.end}>{scheduleLabel(visit.end)}</time></dd>
    <dt>Visit status</dt><dd>{visit.status}</dd>
    {role!=='staff'&&(visit.status==='Assigned'||visit.status==='Confirmed')&&<>
     <dt>Worker confirmation</dt><dd>{visit.status==='Assigned'?'Waiting for the assigned worker':'Confirmed by the assigned worker'}</dd>
    </>}
   </dl><p>This is the scheduled assignment, not report authorship, verified attendance or approval of worked time.</p></section>}
   <dl>{Object.entries(labels).map(([field,label])=><div key={field}><dt>{label}</dt><dd>{detail.fields[field as keyof typeof labels]||'Not provided'}</dd></div>)}</dl>
   {detail.fields.contact&&<section aria-label="Visit logistics contact"><h4>Visit logistics contact</h4><p>{detail.fields.contact.name}</p><p>{detail.fields.contact.phone||'Phone not provided'}</p></section>}
   {attendanceEnabled&&<VisitAttendance key={"attendance:"+key} visit={visit} actor={actor} role={role} fetcher={fetcher}/>}
   <p>Contact authority is unknown. Do not infer consent or decision-making authority.</p><p>Allergy status is unknown. Absence of information does not mean no allergies.</p>
   {incidentsEnabled&&role==='staff'&&<IncidentWorkspace key={'incidents:'+key} actor={actor} role={role} visitId={visit.id} fetcher={fetcher} active={active}/>}
   <button type="button" aria-expanded={reportOpen} onClick={()=>{if(!reportOpen)setReportVersion(null);setReportOpen(!reportOpen);}}>{reportOpen?'Hide report history':'View report history'}</button>
   {reportOpen&&<SharedVisitReport key={"report:"+key} showReportedElapsed={role==='owner'||role==='manager'} workHours={visit.status==='Completed'?workHours:undefined} careReviewTarget={visit.status==='Completed'&&actionsEnabled&&(role==='owner'||role==='manager')?'care-report-actions-'+visit.id:undefined} visitId={visit.id} visitRevision={visit.revision} load={loadReport} loadCompletedHistory={visit.status==='Completed'?loadCompletedHistory:undefined} onVerificationFailure={()=>{setState({key,error:"Visit access could not be verified. Reload the schedule."});setReportOpen(false);setReportVersion(null);onVerificationFailure?.();}} selectedVersion={reportVersion} onSelectedVersionChange={setReportVersion}/>}
  </>}
  {(detail||leave.dirty||leave.pending||leave.retained)&&<StaffVisitWorkflow visit={visit} actor={actor} role={role} staff={staff} fetcher={fetcher} active={active&&!taskLeave.dirty&&!taskLeave.pending} schedulingEnabled={schedulingEnabled} actionsEnabled={actionsEnabled} onConfirmed={saved} onReconciled={reconciled} onReconciliationFailure={reconciliationFailed} onScopeFailure={scopeFailed} onLeaveStateChange={leaveChanged}/>}
  {(detail||leave.dirty||leave.pending||leave.retained)&&tasksEnabled&&<VisitTaskWorkflow enabled scope={scope} actor={actor} role={role} visit={visit} fetcher={fetcher} active={active&&!!detail} blocked={!!(workflowLeave.dirty||workflowLeave.pending||workflowLeave.retained)} onLeave={setTaskLeave} onFailure={scopeFailed}/>}
 </section>;
}
