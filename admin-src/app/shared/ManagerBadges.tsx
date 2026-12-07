'use client';
import {useEffect,useState} from 'react';
import {StaffBadge} from './StaffBadge';
type Manager={userId:string;displayName:string};
// Badge-only discovery: never open or initialize a staff profile for a manager.
export function ManagerBadges({fetcher}:{fetcher:typeof fetch}){
 const [rows,setRows]=useState<Manager[]|null>(null),[selected,setSelected]=useState('');
 const [error,setError]=useState(''),[attempt,retry]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();let current=true;
  setRows(null);setSelected('');setError('');
  void (async()=>{
   try{
    const gate=await fetcher('/api/admin/fictional-badge',{method:'GET',credentials:'same-origin',cache:'no-store',signal:controller.signal});
    if(gate.status===404)return;
    if(!gate.ok||(await gate.json())?.enabled!==true)throw Error();
    const response=await fetcher('/api/admin/memberships',{method:'GET',credentials:'same-origin',cache:'no-store',signal:controller.signal});
    if(!response.ok)throw Error();
    const data=await response.json();if(data?.schema!==1||!Array.isArray(data.items))throw Error();
    const eligible=data.items.filter((m:any)=>m&&m.active===true&&m.operationalRole==='manager'&&m.applicationAdmin===false&&m.technicalAdmin===false&&typeof m.displayName==='string'&&typeof m.userId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(m.userId)).map((m:any)=>({userId:m.userId,displayName:m.displayName}));
    if(current)setRows(eligible);
   }catch{if(current)setError('Manager badges could not be loaded. Check access and try again.');}
  })();
  return()=>{current=false;controller.abort();};
 },[fetcher,attempt]);
 if(error)return <section aria-label="Manager badge management"><h3>Manager badges</h3><p role="status">{error}</p><button type="button" onClick={()=>retry(value=>value+1)}>Retry manager badges</button></section>;
 if(!rows)return null;
 const person=rows.find(row=>row.userId===selected);
 return <section aria-label="Manager badge management"><h3>Manager badges</h3>
  {person?<><button type="button" onClick={()=>setSelected('')}>Back to manager badges</button><h4>{person.displayName}</h4><StaffBadge key={person.userId} id={person.userId} fetcher={fetcher}/></>:<><p>Your own account may not appear. Another authorized manager can manage your badge.</p>{rows.map(row=><button className="task-row" key={row.userId} type="button" onClick={()=>setSelected(row.userId)}>{row.displayName}</button>)}{rows.length===0&&<p>No eligible managers are available in your account scope.</p>}</>}
 </section>;
}
