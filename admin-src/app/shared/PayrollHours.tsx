import React,{useEffect,useState} from 'react';
import {summarizeHours} from '../../../lib/admin/payroll-hours-ledger.js';

type Entry={id:string;visitId:string;staffId:string;workerName:string;version:number;status:'submitted'|'returned'|'approved';actualStart:string;actualEnd:string;unpaidBreakMinutes:number;approvedPayableMinutes:number|null;submittedAt:string;events:unknown[]};
type ResponseData={schema:number;entries:Entry[];billedMinutes:null;amountOwed:null;amountStatus:string};
const today=()=>new Date().toISOString().slice(0,10);
const localMinute=(s:string)=>new Date(s).toISOString().slice(0,16);
const toStamp=(s:string)=>{const value=new Date(s+'Z');if(!Number.isFinite(value.getTime())||value.getUTCSeconds()!==0)return '';return value.toISOString();};
export function PayrollHours({actor,role,fetcher=fetch,active}:{actor:string;role:'staff'|'manager'|'owner';fetcher?:typeof fetch;active:boolean}){
 const [day,setDay]=useState(today);const [data,setData]=useState<ResponseData|null>(null);
 const [visits,setVisits]=useState<{id:string;workerId:string|null;status:string;start:string;end:string}[]>([]);
 const [visitId,setVisitId]=useState('');const [start,setStart]=useState('');const [end,setEnd]=useState('');const [breaks,setBreaks]=useState(0);
 const [payable,setPayable]=useState(0);const [reason,setReason]=useState('');const [busy,setBusy]=useState(false);const [message,setMessage]=useState('');
 const manager=role!=='staff';
 const windowFrom=new Date(day+'T00:00:00.000Z');const windowTo=new Date(windowFrom.getTime()+31*86400000);
 const from=windowFrom.toISOString(),to=windowTo.toISOString();
 async function request(url:string,body?:object){const response=await fetcher(url,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:{'x-ech-schedule-actor':actor,'x-ech-schedule-role':role,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw Error(result.error?.message||'Hours unavailable');return result;}
 async function load(){setBusy(true);setMessage('');try{
   const q=new URLSearchParams({payrollHours:'1',from,to});const next=await request('/api/admin/operations?'+q) as ResponseData;
   if(next.schema!==1||!Array.isArray(next.entries))throw Error('Hours could not be verified');setData(next);
   if(!manager){const calendar=await request('/api/admin/operations?'+new URLSearchParams({from,to}));setVisits((calendar.visits||[]).filter((v:any)=>v.workerId && ['Confirmed','In progress','Completed'].includes(v.status)));}
  }catch(e){setData(null);setVisits([]);setMessage(e instanceof Error?e.message:'Hours unavailable');}finally{setBusy(false);}}
 useEffect(()=>{if(active)void load();else {setData(null);setVisits([]);setVisitId('');}},[active,actor,role,day]);
 const chosen=data?.entries.find(e=>e.visitId===visitId);
 const selectedVisit=visits.find(v=>v.id===visitId);
 async function save(action:'submit'|'approve'|'return',target=visitId,minutes=payable){
  if(!target)return;const current=data?.entries.find(e=>e.visitId===target);
  const command=action==='submit'?{action,visitId:target,operationId:crypto.randomUUID(),expectedVersion:current?.version??0,
    actualStart:toStamp(start),actualEnd:toStamp(end),unpaidBreakMinutes:breaks,...(current?{reason}:{})}:action==='approve'?{action,visitId:target,
      operationId:crypto.randomUUID(),expectedVersion:current?.version,approvedPayableMinutes:minutes}:
      {action,visitId:target,operationId:crypto.randomUUID(),expectedVersion:current?.version,reason};
  setBusy(true);setMessage('');try{await request('/api/admin/operations?payrollHours=1',command);setMessage('Decision recorded. Reloaded current hours.');await load();}
  catch(e){setMessage((e instanceof Error?e.message:'Hours outcome unknown')+' Reload current hours before attempting another action.');}finally{setBusy(false);}
 }
 const summary=manager&&data?(()=>{try{return summarizeHours({id:actor,role},data.entries.map(e=>({id:e.id,staffId:e.staffId,visitId:e.visitId,versions:[{version:e.version,status:e.status,actualStart:e.actualStart,actualEnd:e.actualEnd,workedMinutes:(Date.parse(e.actualEnd)-Date.parse(e.actualStart))/60000,unpaidBreakMinutes:e.unpaidBreakMinutes,approvedPayableMinutes:e.approvedPayableMinutes}],events:e.events})),{timeZone:'America/Vancouver'} as any);}catch{return null;}})():null;
 return <section className="panel dashboard-card" aria-label="Payroll hours"><h2>Worked hours</h2><p>Worked time is staff-reported evidence, not attendance or a visit report. Approval is bound to the exact submitted version. Approved entries are immutable; discrepancies require separate manual reconciliation, not a second automatic entry. No pay amount, payroll run, export or billing action is available.</p>
  <label>Window starts (UTC date) <input type="date" value={day} onChange={e=>setDay(e.target.value)}/></label> <button type="button" disabled={busy} onClick={()=>void load()}>Reload hours</button>
  {message&&<p role="status">{message}</p>}{busy&&<p role="status">Verifying hours…</p>}
  {data&&<><p>Hours billed to clients: not connected to a verified billing ledger. Amount owed: unavailable — confirmed ECH pay rules missing.</p>
   {role==='staff'&&<><label>Assigned visit <select value={visitId} onChange={e=>{setVisitId(e.target.value);const v=visits.find(x=>x.id===e.target.value);if(v){setStart(localMinute(v.start));setEnd(localMinute(v.end));}}}><option value="">Choose a visit</option>{visits.map(v=><option key={v.id} value={v.id}>{v.start.slice(0,16)} · {v.id}</option>)}</select></label>
    {selectedVisit&&(chosen?.status==='returned'||!chosen)&&<div><p>{chosen?'Returned hours: correct and resubmit; original decision remains in audit history.':'Record actual time only after work finishes.'}</p>
     <label>Actual start (UTC) <input type="datetime-local" value={start} onChange={e=>setStart(e.target.value)}/></label>
     <label>Actual end (UTC) <input type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)}/></label>
     <label>Unpaid break (minutes) <input type="number" min="0" value={breaks} onChange={e=>setBreaks(Number(e.target.value))}/></label>
     {chosen&&<label>Why were the returned hours changed? <input maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>}
     <button type="button" disabled={busy||!toStamp(start)||!toStamp(end)||Boolean(chosen&&!reason.trim())} onClick={()=>void save('submit')}>Submit worked hours</button></div>}
    {chosen&&<p>Version {chosen.version} · {chosen.status} · {chosen.actualStart} to {chosen.actualEnd} · unpaid break {chosen.unpaidBreakMinutes} minutes.</p>}</>}
   {manager&&<><h3>Submitted hours and decisions</h3>{data.entries.length===0&&<p>No submitted hours in this window.</p>}
    {data.entries.map(e=><div key={e.id} className="item"><strong>{e.workerName}</strong> · visit {e.visitId} · version {e.version} · {e.status}
      <p>{e.actualStart}–{e.actualEnd} UTC · worked {(Date.parse(e.actualEnd)-Date.parse(e.actualStart))/60000} minutes · break {e.unpaidBreakMinutes} minutes · approved payable {e.approvedPayableMinutes??'not approved'} minutes.</p>
      {e.status==='submitted'&&<><label>Approved payable minutes <input type="number" min="0" max={(Date.parse(e.actualEnd)-Date.parse(e.actualStart))/60000-e.unpaidBreakMinutes} value={visitId===e.visitId?payable:0} onChange={event=>{setVisitId(e.visitId);setPayable(Number(event.target.value));}}/></label>
       <button disabled={busy} onClick={()=>void save('approve',e.visitId,visitId===e.visitId?payable:0)}>Approve exact version</button>
       <label>Return reason <input maxLength={500} value={visitId===e.visitId?reason:''} onChange={event=>{setVisitId(e.visitId);setReason(event.target.value);}}/></label>
       <button disabled={busy||visitId!==e.visitId||!reason.trim()} onClick={()=>void save('return',e.visitId)}>Return for correction</button></>}
      <details><summary>Decision history</summary><pre>{JSON.stringify(e.events,null,2)}</pre></details></div>)}
    <h3>Daily, weekly and monthly totals</h3><p>Only complete entries inside the selected UTC window are included. Overnight payable allocation is withheld without verified break intervals; not zero.</p>{summary?(['daily','weekly','monthly'] as const).map(period=><div key={period}><h4>{period}</h4><table><thead><tr><th>Staff</th><th>Period</th><th>Worked min</th><th>Approved payable min</th><th>Client billed</th><th>Exceptions</th></tr></thead><tbody>{summary[period].map((row:any)=><tr key={row.staffId+':'+(row.date||row.periodStart)}><td>{row.staffId}</td><td>{row.date||row.periodStart}</td><td>{row.workedMinutes}</td><td>{row.approvedPayableMinutes??'Unverified'}</td><td>{row.billedMinutes??'Unverified'}</td><td>{row.exceptions.join(', ')||'None'}</td></tr>)}</tbody></table></div>):<p role="alert">Hours summary could not be verified.</p>}</>}
  </>}
 </section>;
}
