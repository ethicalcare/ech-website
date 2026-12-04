import React,{useEffect,useRef,useState} from 'react';
type Item={id:string;visitId:string;clientId:string;reporterId:string;eventAt:string;description:string;immediateAction:string;status:'open'|'closed';ownerId:string|null;nextAction:string|null;outcome:string|null;version:number;createdAt:string;events:{kind:string;actorId:string;at:string;nextAction?:string;outcome?:string;notification?:string}[]};
export function IncidentWorkspace({actor,role,fetcher=fetch,visitId,active=true}:{actor:string;role:'owner'|'manager'|'staff';fetcher?:typeof fetch;visitId?:string;active?:boolean}){
 const [items,setItems]=useState<Item[]>([]),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [description,setDescription]=useState(''),[immediate,setImmediate]=useState(''),[eventAt,setEventAt]=useState(()=>new Date().toISOString().slice(0,16));
 const [drafts,setDrafts]=useState<Record<string,string>>({}),[pending,setPending]=useState<object|null>(null);
 const manager=role!=='staff';
 const generation=useRef(0),activeRef=useRef(active);activeRef.current=active;
 useEffect(()=>()=>{generation.current++;},[]);
 async function request(body?:object){const query=new URLSearchParams({incidents:'1',...(!body&&visitId?{visit:visitId}:{})});const response=await fetcher('/api/admin/operations?'+query,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:{'x-ech-schedule-actor':actor,'x-ech-schedule-role':role,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});const result=await response.json();if(!response.ok)throw Error(result.error?.message||'Incident unavailable');return result;}
 async function load(){const ticket=++generation.current;setBusy(true);setItems([]);setReady(false);setMessage('');try{
  const data=await request();if(ticket!==generation.current||!activeRef.current)return false;
  if(data.schema!==1||!Array.isArray(data.items))throw Error('Incident inbox could not be verified');
  setItems(data.items);setReady(true);setPending(current=>{if(!current)return null;const command=current as {id:string;operationId:string;action:string};const found=data.items.find((item:Item)=>item.id===command.id);return found&&(command.action==='file'||found.events?.some((event:{operationId?:string})=>event.operationId===command.operationId))?null:current;});return true;
 }catch(e){if(ticket===generation.current&&activeRef.current){setItems([]);setReady(false);setMessage(e instanceof Error?e.message:'Incident inbox unavailable');}return false;}finally{if(ticket===generation.current&&activeRef.current)setBusy(false);}}
 useEffect(()=>{if(active)void load();else{generation.current++;setItems([]);setReady(false);setBusy(false);}},[actor,role,visitId,active]);
 async function commit(body:object){setBusy(true);setPending(body);setMessage('');try{const receipt=await request(body);if(!activeRef.current)return;if(receipt.schema!==1)throw Error('Outcome unknown');if((body as {action?:string}).action==='file'){setDescription('');setImmediate('');}setMessage('Recorded. Reloading current incident state.');await load();}catch(e){if(activeRef.current){setMessage((e instanceof Error?e.message:'Outcome unknown')+' Do not repeat as a new report; reload to reconcile, or retry the retained exact request.');setBusy(false);}}}
 const action=(item:Item,kind:'assign'|'follow_up'|'notify'|'close'|'reopen',field:'nextAction'|'notification'|'outcome')=>{
  const value=drafts[item.id+kind]?.trim()||'';if(!value)return;
  void commit({action:kind,visitId:item.visitId,id:item.id,operationId:crypto.randomUUID(),expectedVersion:item.version,[field]:value});
 };
 return <section className="panel dashboard-card" aria-label={visitId?'Visit incidents':'Incident inbox'}><h3>{visitId?'Visit incidents':'Incident inbox'}</h3>
  <p>For urgent concerns, use ECH’s existing call-first procedure, then log the incident. This inbox is an internal alert, not an emergency response service. Do not send raw reports or automatically notify family. A manager or nurse decides who needs to know and records when and how they notified them.</p>
  <button type="button" disabled={busy} onClick={()=>void load()}>Reload incidents</button>{message&&<p role="status">{message}</p>}{busy&&<p role="status">Verifying incidents…</p>}
  {pending&&<button type="button" disabled={busy} onClick={()=>void commit(pending)}>Retry retained request</button>}
  {role==='staff'&&visitId&&<div aria-label="File an incident"><h4>Report a concern from this visit</h4>
   <label>Event time (UTC) <input type="datetime-local" value={eventAt} onChange={e=>setEventAt(e.target.value)}/></label>
   <label>Factual description <textarea maxLength={2000} value={description} onChange={e=>setDescription(e.target.value)}/></label>
   <label>Immediate action taken <textarea maxLength={2000} value={immediate} onChange={e=>setImmediate(e.target.value)}/></label>
   <button type="button" disabled={busy||!ready||!!pending||!description.trim()||!immediate.trim()||!eventAt} onClick={()=>void commit({action:'file',visitId,id:crypto.randomUUID(),operationId:crypto.randomUUID(),expectedVersion:0,eventAt:new Date(eventAt+'Z').toISOString(),description:description.trim(),immediateAction:immediate.trim()})}>Submit incident to ECH</button></div>}
  {ready&&items.length===0&&<p>No incidents {visitId?'reported for this visit':'in the inbox'}.</p>}
  {ready&&items.map(item=><article key={item.id} className="item"><h4>{item.status==='open'?'Open · internal alert':'Closed'} · visit {item.visitId}</h4>
   {manager&&<><p>Client {item.clientId} · reporter {item.reporterId} · event {item.eventAt}</p><p>{item.description}</p><p>Immediate action: {item.immediateAction}</p>
    <p>Owner: {item.ownerId||'Unassigned'} · next action: {item.nextAction||'Not recorded'} · outcome: {item.outcome||'Pending'}</p>
    {(['assign','follow_up','notify','close','reopen'] as const).filter(kind=>kind==='assign'?item.status==='open':kind==='reopen'?item.status==='closed':item.status==='open'&&item.ownerId===actor).map(kind=>{
     const field=kind==='notify'?'notification':kind==='close'?'outcome':'nextAction';return <div key={kind}><label>{kind==='assign'?'Take ownership and set next action':kind==='follow_up'?'Record follow-up and next action':kind==='notify'?'Who was notified, when, how and what was shared (manager/nurse decision)':kind==='close'?'Outcome and closure': 'Reason for reopening and next action'} <input maxLength={kind==='close'?1000:500} value={drafts[item.id+kind]||''} onChange={e=>setDrafts(current=>({...current,[item.id+kind]:e.target.value}))}/></label> <button type="button" disabled={busy||!!pending||!drafts[item.id+kind]?.trim()} onClick={()=>action(item,kind,field)}>{kind==='assign'?'Pick up':kind==='follow_up'?'Record follow-up':kind==='notify'?'Record notification':kind==='close'?'Close':'Reopen'}</button></div>})}
    <details><summary>Action history</summary><ol>{item.events.map((event,index)=><li key={index}>{event.at} · {event.kind} · {event.actorId} · {event.nextAction||event.outcome||event.notification||''}</li>)}</ol></details></>}
   {!manager&&<p>Submitted {item.createdAt}. ECH manages follow-up privately.</p>}
  </article>)}
 </section>;
}
