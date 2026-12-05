'use client';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import QRCode from 'qrcode/lib/core/qrcode.js';
// The package's internal JS lacks complete TypeScript declarations; type only the API used here.
const qrEncoder=QRCode as unknown as {create:(value:string,options:{errorCorrectionLevel:'M'})=>{modules:{size:number;get:(row:number,column:number)=>boolean}}};
function BadgeQR({link}:{link:string}){
 try{
  const matrix=qrEncoder.create(link,{errorCorrectionLevel:'M'}).modules;
  const size=matrix.size,quiet=4;
  const path:string[]=[];
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(matrix.get(y,x))path.push(`M${x+quiet} ${y+quiet}h1v1h-1z`);
  return <svg aria-label="Badge QR code" role="img" viewBox={`0 0 ${size+quiet*2} ${size+quiet*2}`} width="256" height="256" shapeRendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d={path.join('')} fill="black"/></svg>;
 }catch{
  return <p role="status">QR code unavailable. Save the badge link securely instead.</p>;
 }
}
type Pending={subject:string;action:'issue'|'revoke';version:number;operationId:string;binding:string;actorBinding:string};
const prefix='fictional-badge-operation:';
const inFlight=new Set<string>();
const listeners=new Set<()=>void>();
const TIMEOUT=15000;
function notify(){for(const listener of listeners)listener();}
function key(op:Pending){return prefix+op.subject+':'+op.operationId;}
function valid(op:any,subject:string):op is Pending{return !!op&&op.subject===subject&&['issue','revoke'].includes(op.action)&&Number.isSafeInteger(op.version)&&op.version>=0&&typeof op.operationId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(op.operationId)&&typeof op.binding==='string'&&/^[0-9a-f]{64}$/.test(op.binding)&&typeof op.actorBinding==='string'&&/^[0-9a-f]{64}$/.test(op.actorBinding)&&Object.keys(op).sort().join(',')==='action,actorBinding,binding,operationId,subject,version';}
// Each operation has its own key: concurrent tabs must never overwrite a receipt.
function load(subject:string):Pending[]{
 const storage=globalThis.window?.localStorage;if(!storage)throw Error('Storage unavailable');const start=prefix+subject+':', result:Pending[]=[];
 for(let i=0;i<storage.length;i++){const name=storage.key(i);if(name?.startsWith(start)){const op=JSON.parse(storage.getItem(name) as string);if(!valid(op,subject)||key(op)!==name)throw Error('Invalid receipt');result.push(op);}}
 return result;
}
export function StaffBadge({id,fetcher}:{id:string;fetcher:typeof fetch}) {
 const [publicOrigin,setPublicOrigin]=useState(''),[actorBinding,setActorBinding]=useState(''),[busy,setBusy]=useState(false);
 const [link,setLink]=useState(''),[shownOp,setShownOp]=useState<Pending|null>(null),[message,setMessage]=useState('');
 const [,refresh]=useState(0);
 const active=useRef<object|null>(null),preflight=useRef<object|null>(null);
 useLayoutEffect(()=>{
  const generation={};active.current=generation;preflight.current=null;
  const update=()=>refresh(value=>value+1);listeners.add(update);
  const changed=(event:StorageEvent)=>{if(event.key===null||event.key.startsWith(prefix+id+':')){setLink('');setShownOp(null);update();}};
  globalThis.window?.addEventListener?.('storage',changed);
  setPublicOrigin('');setActorBinding('');setBusy(false);setLink('');setShownOp(null);setMessage('');
  return()=>{active.current=null;listeners.delete(update);globalThis.window?.removeEventListener?.('storage',changed);};
 },[id,fetcher]);
 useEffect(()=>{const controller=new AbortController();
  void fetcher('/api/admin/fictional-badge',{method:'GET',credentials:'same-origin',cache:'no-store',signal:controller.signal})
   .then(async r=>r.ok?await r.json():null).then(data=>{if(!controller.signal.aborted&&data?.enabled===true&&typeof data.publicOrigin==='string'&&typeof data.actorBinding==='string'&&/^[0-9a-f]{64}$/.test(data.actorBinding)&&typeof window!=='undefined'){const url=new URL(data.publicOrigin);if(url.protocol==='https:'&&url.origin===data.publicOrigin&&url.origin!==window.location.origin){setPublicOrigin(url.origin);setActorBinding(data.actorBinding);}}}).catch(()=>{});
  return()=>controller.abort();
 },[id,fetcher]);
 async function request(body:object){
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([
   (async()=>{const r=await fetcher('/api/admin/fictional-badge',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:controller.signal});if(!r.ok)throw Error('Unconfirmed');return r.json();})(),
   new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Timeout'));},TIMEOUT);})
  ]);}finally{if(timer!==undefined)clearTimeout(timer);}
 }
 async function submit(op:Pending,generation:object){
  const name=key(op);if(active.current!==generation||inFlight.has(name)||op.actorBinding!==actorBinding)return;
  try{if(!load(id).some(item=>key(item)===name&&JSON.stringify(item)===JSON.stringify(op)))throw Error('Missing receipt');}catch{setMessage('Badge storage unavailable. No action was sent.');return;}
  inFlight.add(name);notify();setBusy(true);setLink('');setShownOp(null);setMessage('');
  try {const {actorBinding:_,...payload}=op;const data=await request(payload);
   if(!Number.isSafeInteger(data.version)||data.version<0||!['applied','conflict','superseded'].includes(data.outcome))throw Error('Unconfirmed');
   if(data.outcome==='applied'&&op.action==='issue'&&(typeof data.token!=='string'||!/^[0-9a-f]{64}$/.test(data.token)))throw Error('Unconfirmed');
   if(active.current!==generation)return;
   // Re-read before showing a token; a produced response may have been superseded in transit.
   let current=true;
   if(data.outcome==='applied'&&op.action==='issue'){
    const state=await request({subject:id,action:'read',version:null,operationId:null,binding:actorBinding});
    if(!Number.isSafeInteger(state.version)||state.version<0||typeof state.active!=='boolean')throw Error('Unconfirmed');
    current=state.version===data.version&&state.active;
   }
   if(active.current!==generation)return;
   const stored=load(id);if(!stored.some(item=>key(item)===name&&JSON.stringify(item)===JSON.stringify(op)))throw Error('Missing receipt');
   if(data.outcome==='applied'&&op.action==='issue'&&current){
    setShownOp(op);setLink(publicOrigin+'/fictional-badge/#'+data.token);setMessage('An issue action was applied. This link may have been revoked or replaced; check current status before use. Save it securely, then acknowledge below.');
   }else{
    window.localStorage.removeItem(name);
    if(load(id).some(item=>key(item)===name))throw Error('Receipt not removed');
    notify();
    if(data.outcome==='applied'&&op.action==='revoke')setMessage('A revoke action was applied. The badge may have been replaced since; check current status before use.');
    else setMessage('Badge changed concurrently. Review before trying again.');
   }
  }catch{if(active.current===generation)setMessage('Action unconfirmed. Retrying the same action may complete it if it did not already happen.');}
  finally{inFlight.delete(name);notify();if(active.current===generation)setBusy(false);}
 }
 function acknowledge(){
  const op=shownOp;if(!op||!link||busy||op.actorBinding!==actorBinding||inFlight.has(key(op)))return;
  try{
   const name=key(op);if(!load(id).some(item=>key(item)===name&&JSON.stringify(item)===JSON.stringify(op)))throw Error('Missing receipt');
   window.localStorage.removeItem(name);if(load(id).some(item=>key(item)===name))throw Error('Receipt not removed');
   setLink('');setShownOp(null);setMessage('Saved link acknowledged.');notify();
  }catch{setLink('');setShownOp(null);setMessage('Badge storage unavailable. Acknowledgment was not confirmed; retry the same action.');notify();}
 }
 async function act(action:'issue'|'revoke'){
  const generation=active.current;if(!generation||busy||preflight.current)return;
  try{if(load(id).length)return;}catch{setMessage('Badge storage unavailable. No action was sent.');return;}
  if(!window.confirm(action==='issue'?'Issue a new badge? Any previous badge will stop working.':'Revoke this staff badge?'))return;
  preflight.current=generation;setBusy(true);setLink('');setMessage('');
  try{const state=await request({subject:id,action:'read',version:null,operationId:null,binding:actorBinding});
   if(active.current!==generation)return;
   if(!Number.isSafeInteger(state.version)||state.version<0)throw Error('Unconfirmed');
   if(load(id).length){setMessage('An action is already unconfirmed. Retry the same action.');return;}
   const prepared=await request({subject:id,action:'prepare-'+action,version:state.version,operationId:null,binding:actorBinding});
   if(active.current!==generation)return;
   const op:Pending={...prepared,actorBinding};if(!valid(op,id)||op.action!==action||op.version!==state.version)throw Error('Invalid preparation');
   // Persist only identity before dispatch; storage failure must prevent the write.
   window.localStorage.setItem(key(op),JSON.stringify(op));
   if(!load(id).some(item=>key(item)===key(op)))throw Error('Receipt not saved');
   notify();await submit(op,generation);
  }catch{if(active.current===generation)setMessage('Could not prepare badge action. No action was sent. Check storage and try again.');}
  finally{if(preflight.current===generation)preflight.current=null;if(active.current===generation)setBusy(false);}
 }
 let pending:Pending[]=[],storageError=false;
 try{pending=load(id);}catch{storageError=true;}
 if(!publicOrigin)return null;
 return <section aria-label="Badge management"><h3>Badge management</h3><p>Badge status does not verify identity. Issuing replaces any previous badge.</p>
  <button type="button" disabled={busy||storageError||pending.length>0} onClick={()=>void act('issue')}>Issue or replace badge</button>{' '}
  <button type="button" disabled={busy||storageError||pending.length>0} onClick={()=>void act('revoke')}>Revoke badge</button>
  {storageError&&<p role="status">Badge storage unavailable. Actions are disabled.</p>}
  {pending.map(op=><div key={key(op)}>{op.actorBinding===actorBinding?<><p role="status">{shownOp&&key(shownOp)===key(op)&&link?'Save the link and acknowledge it, or retry the same action to recover it.':`An earlier ${op.action} action needs resolution. Retry the same action to resolve it.`}</p><button type="button" disabled={busy||inFlight.has(key(op))} onClick={()=>{const generation=active.current;if(generation)void submit(op,generation);}}>Retry same action</button></>:<p role="status">An action belongs to another account. Sign in as that account to resolve it.</p>}</div>)}
  {message&&<p role="status">{message}</p>}{link&&<><BadgeQR link={link}/><label>Badge link <input readOnly value={link} onFocus={event=>event.currentTarget.select()}/></label><button type="button" disabled={busy||storageError} onClick={acknowledge}>I saved the link</button></>}
 </section>;
}
