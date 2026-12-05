'use client';
import {useEffect,useRef,useState} from 'react';
import {reportLocalTime,reportUtcTime} from './visit-time';

type Kind='available'|'unavailable';
type Employment='unclassified'|'full_time'|'part_time'|'casual';
type Window={start:string;end:string;kind:Kind;originalStart?:string;originalEnd?:string};
type Conflict={visitId:string;status:string;start:string;end:string;reason:'unavailable_overlap'|'missing_available_coverage'};
type View={version:number;employmentType:Employment;windows:Window[];conflicts:Conflict[]|null};
const employment:Employment[]=['unclassified','full_time','part_time','casual'];
const instant=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
function parse(data:unknown,manager:boolean,id:string):View {
 if(!data||typeof data!=='object')throw Error('Invalid future availability response.');
 const row=data as Record<string,unknown>;
 if(row.schema!==1||row.id!==id||!Number.isSafeInteger(row.version)||(row.version as number)<0||!employment.includes(row.employmentType as Employment)||!Array.isArray(row.windows)||row.windows.length>100||!row.windows.every((w:Window)=>w&&instant(w.start)&&instant(w.end)&&w.start<w.end&&['available','unavailable'].includes(w.kind))||
   (manager? !Array.isArray(row.conflicts)||!row.conflicts.every((c:Conflict)=>c&&typeof c.visitId==='string'&&typeof c.status==='string'&&instant(c.start)&&instant(c.end)&&['unavailable_overlap','missing_available_coverage'].includes(c.reason)) : row.conflicts!==undefined))throw Error('Invalid future availability response.');
 return {...row,conflicts:manager?row.conflicts:null} as View;
}
const local=(view:View)=>view.windows.map(w=>({...w,originalStart:w.start,originalEnd:w.end,start:reportLocalTime(w.start).slice(0,16),end:reportLocalTime(w.end).slice(0,16)}));
const draftInstant=(value:string,original?:string)=>original&&reportLocalTime(original).slice(0,16)===value?original:reportUtcTime(value);
export function StaffFutureAvailability({id,manager,fetcher=fetch}:{id:string;manager:boolean;fetcher?:typeof fetch}){
 const [saved,setSaved]=useState<View>();const [draft,setDraft]=useState<Window[]>([]);const [classification,setClassification]=useState<Employment>('unclassified');
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[message,setMessage]=useState('');
 const [inspection,setInspection]=useState<View>();const generation=useRef(0);
 const [history,setHistory]=useState<Window[]>([]);const [historyCursor,setHistoryCursor]=useState<{cutoff:string;after:string;version:number}|null>(null);const [historyLoaded,setHistoryLoaded]=useState(false);const [historyBusy,setHistoryBusy]=useState(false);
 async function request(body?:unknown,signal?:AbortSignal){
  const response=await fetcher('/api/admin/staff-profile'+(body===undefined?'?id='+encodeURIComponent(id)+'&view=futureAvailability':''),{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',signal,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const data=await response.json();if(!response.ok)throw Error(data?.error?.message||'Future availability request failed.');return data;
 }
 useEffect(()=>{
  const epoch=++generation.current,controller=new AbortController();setLoading(true);setSaved(undefined);setDraft([]);setClassification('unclassified');setMessage('');setUncertain(false);setInspection(undefined);setHistory([]);setHistoryCursor(null);setHistoryLoaded(false);setHistoryBusy(false);
  void request(undefined,controller.signal).then(data=>{const view=parse(data,manager,id);if(generation.current===epoch&&!controller.signal.aborted){setSaved(view);setDraft(local(view));setClassification(view.employmentType);setLoading(false);}}).catch(e=>{if(generation.current===epoch&&!controller.signal.aborted){setMessage(e instanceof Error?e.message:'Future availability could not be loaded.');setLoading(false);}});
  return()=>{controller.abort();generation.current++;};
 },[id,manager,fetcher]);
 function validate():Window[]{
  if(draft.length>100)throw Error('Use no more than 100 windows.');
  const windows=draft.map(w=>({start:draftInstant(w.start,w.originalStart),end:draftInstant(w.end,w.originalEnd),kind:w.kind}));
  const now=Date.now();let previous='';
  for(const w of windows){if(!['available','unavailable'].includes(w.kind)||Date.parse(w.start)<now||w.start>=w.end||Date.parse(w.end)-Date.parse(w.start)>366*86400000||previous&&w.start<previous)throw Error('Enter future, ordered, non-overlapping windows no longer than 366 days.');previous=w.end;}
  return windows;
 }
 async function save(event:React.FormEvent){event.preventDefault();if(!saved||busy||historyBusy||uncertain)return;
  let windows:Window[];try{windows=validate();}catch(e){setMessage(e instanceof Error?e.message:'Check the windows.');return;}
  if(JSON.stringify(windows)===JSON.stringify(saved.windows)&&classification===saved.employmentType){setMessage('No changes to save.');return;}
  const epoch=generation.current;setBusy(true);setMessage('');setInspection(undefined);
  try{
   const receipt=await request({action:'futureAvailability',id,expectedVersion:saved.version,employmentType:manager?classification:saved.employmentType,windows});
   if(receipt?.schema!==1||receipt.id!==id||receipt.status!=='saved'||receipt.version!==saved.version+1)throw Error('Save receipt could not be confirmed.');
   if(generation.current!==epoch)return;
   const confirmed=parse(receipt,manager,id);
   setSaved(confirmed);setDraft(local(confirmed));setHistory([]);setHistoryCursor(null);setHistoryLoaded(false);setMessage('Future availability saved.');
   // A separate read shows manager conflicts without replacing any edits made meanwhile.
   try{const latest=parse(await request(),manager,id);if(generation.current===epoch&&latest.version===receipt.version)setSaved(latest);}catch{if(generation.current===epoch)setMessage('Saved, but conflicts could not be refreshed.');}
  }catch{if(generation.current===epoch){setUncertain(true);setMessage('Save could not be confirmed. Your draft is retained. Refresh the screen or inspect the saved state before taking another action.');}}
  finally{if(generation.current===epoch)setBusy(false);}
 }
 async function inspect(){if(busy)return;const epoch=generation.current;setBusy(true);setInspection(undefined);
  try{const latest=parse(await request(),manager,id);if(generation.current===epoch){setInspection(latest);setMessage('Saved snapshot inspected. Your draft has not been replaced.');}}
  catch{if(generation.current===epoch)setMessage('Saved state could not be inspected. Your draft is retained.');}
  finally{if(generation.current===epoch)setBusy(false);}
 }
 async function loadHistory(){
  if(historyBusy||busy)return;const epoch=generation.current;setHistoryBusy(true);
  try{
   const params=new URLSearchParams({id,view:'futureAvailabilityHistory'});
   if(historyCursor){params.set('cutoff',historyCursor.cutoff);params.set('after',historyCursor.after);params.set('version',String(historyCursor.version));}
   const response=await fetcher('/api/admin/staff-profile?'+params.toString(),{method:'GET',credentials:'same-origin',cache:'no-store'});
   const page=await response.json();
   if(!response.ok||page?.schema!==2||page.id!==id||!Number.isSafeInteger(page.version)||typeof page.cutoff!=='string'||!Array.isArray(page.history)||page.history.length>100||!page.history.every((w:Window)=>w&&typeof w.start==='string'&&typeof w.end==='string'&&Number.isFinite(Date.parse(w.start))&&Number.isFinite(Date.parse(w.end))&&['available','unavailable'].includes(w.kind))||!(page.nextAfter===null||typeof page.nextAfter==='string')||(historyCursor&&(page.version!==historyCursor.version||page.cutoff!==historyCursor.cutoff)))throw Error('Availability history changed or could not be loaded. Refresh and try again.');
   if(generation.current===epoch){setHistory(previous=>[...previous,...page.history]);setHistoryCursor(page.nextAfter===null?null:{cutoff:page.cutoff,after:page.nextAfter,version:page.version});setHistoryLoaded(true);}
  }catch(e){if(generation.current===epoch){setHistory([]);setHistoryCursor(null);setHistoryLoaded(false);setMessage(e instanceof Error?e.message:'History could not be loaded. Refresh and try again.');}}
  finally{if(generation.current===epoch)setHistoryBusy(false);}
 }
 return <section className="staff-profile-group" aria-label="Future availability"><h3>Future availability</h3><p>Planning windows do not change committed visits or approved vacation dates. Times are Vancouver local time.</p>
  {loading?<p role="status">Loading future availability…</p>:saved?<>
   <form onSubmit={save} aria-label="Future availability form"><fieldset disabled={busy||uncertain}>
    {manager&&<label>Employment classification <select aria-label="Employment classification" value={classification} onChange={e=>setClassification(e.target.value as Employment)}>{employment.map(type=><option key={type} value={type}>{type.replaceAll('_',' ')}</option>)}</select></label>}
    {draft.map((w,index)=><div key={index} className="staff-profile-pair" role="group" aria-label={`Future window ${index+1}`}>
     <label>Start (Vancouver)<input aria-label={`Future window ${index+1} start`} type="datetime-local" value={w.start} onChange={e=>setDraft(draft.map((row,i)=>i===index?{...row,start:e.target.value}:row))}/></label>
     <label>End (Vancouver)<input aria-label={`Future window ${index+1} end`} type="datetime-local" value={w.end} onChange={e=>setDraft(draft.map((row,i)=>i===index?{...row,end:e.target.value}:row))}/></label>
     <label>Window type <select aria-label={`Future window ${index+1} type`} value={w.kind} onChange={e=>setDraft(draft.map((row,i)=>i===index?{...row,kind:e.target.value as Kind}:row))}><option value="available">Available</option><option value="unavailable">Unavailable</option></select></label>
     <button type="button" onClick={()=>setDraft(draft.filter((_,i)=>i!==index))}>Remove window {index+1}</button>
    </div>)}
    <button type="button" disabled={draft.length>=100} onClick={()=>setDraft([...draft,{start:'',end:'',kind:'available'}])}>Add future window</button>
    <button type="submit">{busy?'Saving…':'Save future availability'}</button>
   </fieldset></form>
   {uncertain&&<><button type="button" disabled={busy} onClick={()=>void inspect()}>Inspect saved availability</button>{inspection&&<><p>Saved version {inspection.version}; {inspection.windows.length} saved windows. This snapshot does not identify which request wrote them.</p><button type="button" disabled={busy} onClick={()=>{setSaved(inspection);setDraft(local(inspection));setClassification(inspection.employmentType);setUncertain(false);setInspection(undefined);setMessage('Draft replaced with inspected saved state.');}}>Discard draft and use inspected state</button></>}</>}
   <section aria-label="Availability history"><h4>Availability history</h4>{history.length>0&&<ul>{history.map(w=><li key={w.start}>{reportLocalTime(w.start)}–{reportLocalTime(w.end)} Vancouver: {w.kind}</li>)}</ul>}{(!historyLoaded||historyCursor)&&<button type="button" disabled={historyBusy||busy} onClick={()=>void loadHistory()}>{historyBusy?'Loading…':historyLoaded?'Load more history':'View history'}</button>}{historyLoaded&&!historyCursor&&history.length===0&&<p>No history reported.</p>}</section>
   {manager&&<section aria-label="Future availability conflicts"><h4>Committed visit conflicts</h4>{saved.conflicts?.length?<ul>{saved.conflicts.map(c=><li key={c.visitId}>{c.status} visit {c.visitId}: {reportLocalTime(c.start)}–{reportLocalTime(c.end)} Vancouver. {c.reason==='unavailable_overlap'?'Overlaps an unavailable window.':'Casual staff has no available window covering this visit.'} Arrange coverage separately; this does not change the visit.</li>)}</ul>:<p>No conflicts reported.</p>}</section>}
  </>:<button type="button" onClick={()=>{const epoch=++generation.current;setLoading(true);setMessage('');void request().then(data=>{const view=parse(data,manager,id);if(generation.current===epoch){setSaved(view);setDraft(local(view));setClassification(view.employmentType);setLoading(false);}}).catch(e=>{if(generation.current===epoch){setMessage(e instanceof Error?e.message:'Could not load.');setLoading(false);}});}}>Retry future availability</button>}
  {message&&<p role="status">{message}</p>}
 </section>;
}
