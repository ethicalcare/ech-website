'use client';
import {useEffect,useState} from 'react';
type Pending={subject:string;action:'issue'|'revoke';version:number;operationId:string};
// Receipts are retried with the same operation identity; tokens stay in memory.
export function StaffBadge({id,fetcher}:{id:string;fetcher:typeof fetch}) {
 const [enabled,setEnabled]=useState(false),[busy,setBusy]=useState(false);
 const [link,setLink]=useState(''),[message,setMessage]=useState('');
 const [pending,setPending]=useState<Pending|null>(null);
 useEffect(()=>{const controller=new AbortController();setEnabled(false);setLink('');setMessage('');setPending(null);
  void fetcher('/api/admin/fictional-badge',{method:'GET',credentials:'same-origin',cache:'no-store',signal:controller.signal})
   .then(async r=>r.ok?await r.json():null).then(data=>{if(!controller.signal.aborted&&data?.enabled===true)setEnabled(true);}).catch(()=>{});
  return()=>controller.abort();
 },[id,fetcher]);
 async function request(body:object){const r=await fetcher('/api/admin/fictional-badge',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error('Unconfirmed');return r.json();}
 async function submit(op:Pending){
  setBusy(true);setLink('');setMessage('');setPending(op);
  try {const data=await request(op);
   if(!Number.isSafeInteger(data.version)||!['applied','conflict','superseded'].includes(data.outcome))throw Error('Unconfirmed');
   if(data.outcome==='applied'&&op.action==='issue'){
    if(typeof data.token!=='string'||!/^[0-9a-f]{64}$/.test(data.token))throw Error('Unconfirmed');
    setLink(window.location.origin+'/fictional-badge/#'+data.token);setMessage('Badge issued. Save the link securely.');
   }else if(data.outcome==='applied')setMessage('Badge revoked.');
   else setMessage('Badge changed concurrently. Review before trying again.');
   setPending(null);
  }catch{setMessage('Action unconfirmed. Retrying the same action may complete it if it did not already happen.');}finally{setBusy(false);}
 }
 async function act(action:'issue'|'revoke'){
  if(!window.confirm(action==='issue'?'Issue a new badge? Any previous badge will stop working.':'Revoke this staff badge?'))return;
  setBusy(true);setLink('');setMessage('');
  try{const state=await request({subject:id,action:'read',version:null,operationId:null});if(!Number.isSafeInteger(state.version)||state.version<0)throw Error('Unconfirmed');await submit({subject:id,action,version:state.version,operationId:crypto.randomUUID()});}
  catch{setMessage('Could not read badge state. No action was sent.');}finally{setBusy(false);}
 }
 if(!enabled)return null;
 return <section aria-label="Badge management"><h3>Badge management</h3><p>Badge status does not verify identity. Issuing replaces any previous badge.</p>
  <button type="button" disabled={busy||!!pending} onClick={()=>void act('issue')}>Issue or replace badge</button>{' '}
  <button type="button" disabled={busy||!!pending} onClick={()=>void act('revoke')}>Revoke badge</button>
  {pending&&<button type="button" disabled={busy} onClick={()=>void submit(pending)}>Retry same action</button>}
  {message&&<p role="status">{message}</p>}{link&&<label>Badge link <input readOnly value={link} onFocus={event=>event.currentTarget.select()}/></label>}
 </section>;
}
