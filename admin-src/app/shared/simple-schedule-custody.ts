// Memory-only custody, owned by AdminWorkspace rather than the keyed calendar.
export type SimpleMutation={action:'create'|'edit'|'cancel';operationId:string;id:string;revision:number;workerId?:string;client?:string;service?:string;start?:string;end?:string};
export type SimpleForm={id:string|null;revision:number;workerId:string;client:string;service:string;start:string;end:string};
export type SimpleWork={form:SimpleForm|null;pending:SimpleMutation|null;busy:boolean;completed:boolean};
const empty:SimpleWork=Object.freeze({form:null,pending:null,busy:false,completed:false});
export const simpleWorkKey=(actor:string,role:string)=>JSON.stringify([actor,role]);
export function createSimpleScheduleCustody(){
 const entries=new Map<string,SimpleWork>(),listeners=new Set<()=>void>();let version=0;
 const publish=()=>{version++;for(const listener of listeners)listener();};
 return {
  subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},
  version:()=>version,
  get:(key:string)=>entries.get(key)??empty,
  hasAny:()=>[...entries.values()].some(work=>!!(work.form||work.pending)),
  blocked:(key:string)=>[...entries].some(([other,work])=>other!==key&&!!(work.form||work.pending)),
  update:(key:string,fn:(old:SimpleWork)=>SimpleWork)=>{const old=entries.get(key)??empty,next=fn(old);if(next===old)return;if(next.form||next.pending||next.completed)entries.set(key,Object.freeze({...next,form:next.form?Object.freeze({...next.form}):null,pending:next.pending?Object.freeze({...next.pending}):null}));else entries.delete(key);publish();},
 };
}
export type SimpleCustody=ReturnType<typeof createSimpleScheduleCustody>;
