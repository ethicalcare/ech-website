import {useCallback,useEffect,useRef,useState,useSyncExternalStore,type FormEvent} from 'react';
import {createSimpleScheduleCustody,simpleWorkKey,type SimpleCustody,type SimpleForm,type SimpleMutation} from './simple-schedule-custody';
import {readJson,requestOptions} from './session';
import {reportLocalTime,reportUtcTime} from './visit-time';
import {scheduleDay,scheduleLabel} from './schedule-window';
import {addCalendarDays,calendarDays,calendarWeekday,calendarWeekdays,focusedCalendarWindow} from './schedule-calendar';

type Worker={id:string;name:string};
type Item={id:string;workerId:string;client:string;service:string;start:string;end:string;revision:number};
type Mutation=SimpleMutation;
type Form=SimpleForm;
const blank=():Form=>({id:null,revision:0,workerId:'',client:'',service:'',start:'',end:''});
export function SimpleSchedule({actor,role,fetcher,active,onHold,custody,allowRecovery=true,canDispatch}:{actor:string;role:'owner'|'manager'|'staff';fetcher:typeof fetch;active:boolean;onHold:(held:boolean)=>void;custody?:SimpleCustody;allowRecovery?:boolean;canDispatch?:(actor:string,role:'owner'|'manager'|'staff')=>boolean}){
 const [localCustody]=useState(createSimpleScheduleCustody);const owner=custody??localCustody;const key=simpleWorkKey(actor,role);
 const work=useSyncExternalStore(owner.subscribe,()=>owner.get(key),()=>owner.get(key));const {form,pending,busy}=work;
 const setForm=(value:Form|null|((old:Form|null)=>Form|null))=>owner.update(key,old=>{const form=typeof value==='function'?value(old.form):value;return {...old,form,completed:form?false:old.completed};});
 const [day,setDay]=useState(()=>scheduleDay(new Date().toISOString()));
 const [data,setData]=useState<{items:Item[];workers:Worker[];canWrite:boolean}|null>(null),[loading,setLoading]=useState(false),[disabled,setDisabled]=useState(false),[message,setMessage]=useState(''),[conflict,setConflict]=useState(false);
 const generation=useRef(0),mounted=useRef(false);const manager=role!=='staff';
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const headers={'Accept':'application/json','X-ECH-Schedule-Actor':actor,'X-ECH-Schedule-Role':role};
 const load=useCallback(async()=>{
  const version=++generation.current;setLoading(true);setData(null);
  try{const window=focusedCalendarWindow(day,'week');const q=new URLSearchParams({simpleSchedule:'1',from:window.from,to:window.to});const r=await fetcher('/api/admin/operations?'+q,{...requestOptions(),headers});if(r.status===405){if(version===generation.current)setDisabled(true);return;}if(!r.ok)throw new Error();const data=await readJson(r,500000) as {schema?:unknown;items?:unknown;workers?:unknown;canWrite?:unknown};if(data.schema!==1||!Array.isArray(data.items)||!Array.isArray(data.workers)||typeof data.canWrite!=='boolean'||role==='staff'&&data.canWrite)throw new Error();if(version===generation.current){setData({items:data.items as Item[],workers:data.workers as Worker[],canWrite:data.canWrite});setMessage('');}}
  catch{if(version===generation.current)setMessage('Simple schedule could not be loaded. Check access and retry.');}
  finally{if(version===generation.current)setLoading(false);}
 },[day,actor,role,fetcher]);
 useEffect(()=>{if(active)void load();return()=>{generation.current++;};},[active,load]);
 async function execute(command:Mutation){
  const current=owner.get(key);if(canDispatch&&!canDispatch(actor,role)){setMessage('Account access is being checked. No request was sent.');return;}if(!active||current.busy||owner.blocked(key)||(current.pending&&current.pending.operationId!==command.operationId))return;
  owner.update(key,old=>({...old,pending:old.pending??Object.freeze({...command}),busy:true}));const retained=owner.get(key).pending!;onHold(true);setMessage('Saving schedule…');
  try{const r=await fetcher('/api/admin/operations?simpleSchedule=1',{...requestOptions(),method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(retained)});if(!r.ok)throw new Error();const value=await readJson(r,4096) as {schema?:unknown;id?:unknown;revision?:unknown;cancelled?:unknown};if(value.schema!==1||value.id!==retained.id||value.revision!==retained.revision+1||value.cancelled!==(retained.action==='cancel'))throw new Error();
   owner.update(key,old=>old.pending?.operationId===command.operationId?{form:null,pending:null,busy:false,completed:true}:old);onHold(false);if(mounted.current)await load();
  }catch{owner.update(key,old=>old.pending?.operationId===command.operationId?{...old,busy:false}:old);setMessage('The result is unconfirmed. Retry this exact request; do not create another item. This work is held only in memory and is lost if the page reloads or tab closes.');}
 }
 function submit(e:FormEvent){e.preventDefault();const current=owner.get(key),form=current.form;if(!form||current.busy||current.pending||conflict||owner.blocked(key))return;try{
  const start=reportUtcTime(form.start),end=reportUtcTime(form.end);if(start>=end||Date.parse(end)-Date.parse(start)>86400000||!form.workerId||!form.client.trim()||!form.service.trim())throw Error();
  void execute({action:form.id?'edit':'create',operationId:crypto.randomUUID(),id:form.id??crypto.randomUUID(),revision:form.revision,workerId:form.workerId,client:form.client.trim(),service:form.service.trim(),start,end});
 }catch{setMessage('Select staff, enter both labels and valid Vancouver times (maximum 24 hours).');}}
 const change=(field:keyof Form,value:string)=>{const current=owner.get(key);if(current.pending||current.busy||owner.blocked(key))return;onHold(true);setForm(old=>old?{...old,[field]:value}:old);};
 const close=()=>{const current=owner.get(key);if(current.pending||current.busy)return;if(current.form&&!window.confirm('Discard unsaved schedule changes?'))return;setForm(null);setConflict(false);onHold(false);};
 if(owner.blocked(key)||!allowRecovery&&(form||pending||work.completed))return <section><p role="status">Schedule work is retained in this tab but is unavailable for the current account or role. It is held only in memory.</p></section>;
 if(disabled&&!pending&&!form)return null;
 if(!active)return <section><p>Simple schedule hidden while access is checked.</p></section>;
 return <section className="panel simple-schedule" aria-label="Simple schedule calendar"><h2>Simple schedule</h2>
  <p>Appointments only. This schedule does not verify clinical readiness, qualifications, availability, travel, or attendance. Staff see only their own items.</p>
  {work.completed&&<p role="status">The previous schedule request was confirmed. <button type="button" onClick={()=>owner.update(key,old=>({...old,completed:false}))}>Dismiss</button></p>}
  {(message||pending&&!busy)&&<p role="status">{message||'The result is unconfirmed. Retry this exact request; do not create another item. This work is held only in memory and is lost if the page reloads or tab closes.'}</p>}{pending&&<button disabled={busy} onClick={()=>void execute(pending)}>Retry exact schedule request</button>}
  <div className="simple-schedule__controls"><label>First day (Vancouver) <input type="date" value={day} disabled={!!pending||!!form} onChange={e=>{const next=e.currentTarget.value;try{addCalendarDays(next,0);setDay(next);}catch{/* Wait for a valid date. */}}}/></label>
   <button type="button" disabled={!!pending||!!form} onClick={()=>setDay(d=>addCalendarDays(d,-7))}>Previous 7 days</button><button type="button" disabled={!!pending||!!form} onClick={()=>setDay(d=>addCalendarDays(d,7))}>Next 7 days</button>
   <button type="button" disabled={busy} onClick={()=>void load()}>Reload</button>{manager&&data?.canWrite&&!form&&<button type="button" disabled={!!pending||!data} onClick={()=>{onHold(true);setForm(blank());}}>Add appointment</button>}</div>
  {loading&&<p role="status">Loading simple schedule…</p>}
  {data&&<p className="simple-schedule__scroll-hint">Scroll across the calendar to see all seven days.</p>}
  {data&&<div className="shared-schedule-calendar" data-view="week" role="region" tabIndex={0} aria-label="Simple schedule seven-day calendar"><div className="shared-schedule-calendar__days" style={{'--calendar-columns':7} as import('react').CSSProperties}>{calendarDays(day,'week').map(date=>{
   const from=reportUtcTime(date+'T00:00'),to=reportUtcTime(addCalendarDays(date,1)+'T00:00');const items=data.items.filter(i=>i.start<to&&i.end>from);
   return <section className="shared-schedule-calendar__day" key={date}><h3><span>{calendarWeekdays[calendarWeekday(date)]}</span><br/>{date}</h3>{items.length===0&&<p className="shared-schedule-calendar__empty">No appointments</p>}<ul>{items.map(i=><li key={i.id}><strong>{i.client}</strong><p>{i.service}</p><p>{scheduleLabel(i.start)} – {scheduleLabel(i.end)}</p>{manager&&<><p>{data.workers.find(w=>w.id===i.workerId)?.name??'Staff account unavailable'}</p><button type="button" disabled={!data.canWrite||!!pending||!!form} onClick={()=>{onHold(true);setForm({id:i.id,revision:i.revision,workerId:i.workerId,client:i.client,service:i.service,start:reportLocalTime(i.start),end:reportLocalTime(i.end)});}}>Edit</button><button type="button" disabled={!data.canWrite||!!pending||!!form} onClick={()=>{if(window.confirm('Cancel this appointment? Its history will be retained.'))void execute({action:'cancel',operationId:crypto.randomUUID(),id:i.id,revision:i.revision});}}>Cancel</button></>}</li>)}</ul></section>;
  })}</div></div>}
  {manager&&form&&<form className="simple-schedule__form" onSubmit={submit}><fieldset disabled={busy||!!pending}><legend>{form.id?'Edit appointment':'Add appointment'}</legend>
   <label>Staff <select value={form.workerId} required onChange={e=>change('workerId',e.currentTarget.value)}><option value="">Choose staff</option>{data?.workers.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}</select></label>{data?.workers.length===0&&<p>No active staff accounts are available. An existing active staff account is required.</p>}
   <label>Client label <input required maxLength={120} value={form.client} onChange={e=>change('client',e.currentTarget.value)}/></label><label>Service label <input required maxLength={120} value={form.service} onChange={e=>change('service',e.currentTarget.value)}/></label>
   <label>Start · Vancouver <input type="datetime-local" step="0.001" required value={form.start} onChange={e=>change('start',e.currentTarget.value)}/></label><label>End · Vancouver <input type="datetime-local" step="0.001" required value={form.end} onChange={e=>change('end',e.currentTarget.value)}/></label>
   {conflict&&<div><p>Review the current appointment before applying your draft. If it is no longer in this window, discard the draft.</p>{data?.items.filter(i=>i.id===form.id).map(i=><div key={i.id}><p>Current: {i.client} · {i.service} · {scheduleLabel(i.start)} – {scheduleLabel(i.end)} · {data.workers.find(w=>w.id===i.workerId)?.name??'Staff account unavailable'}</p><button type="button" onClick={()=>{setForm({...form,revision:i.revision});setConflict(false);setMessage('Review your draft and save when ready.');}}>Use latest version for this draft</button></div>)}</div>}
   <button type="submit" disabled={conflict}>Save appointment</button><button type="button" onClick={close}>Discard</button></fieldset></form>}
 </section>;
}