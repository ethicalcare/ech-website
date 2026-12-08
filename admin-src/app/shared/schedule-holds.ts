// Per-mounted-custodian leases prevent a stale sibling from clearing another hold.
export type ScheduleHoldKind='simple'|'clinical'|'creation';
export function createScheduleHolds(){
 const claims=new Map<symbol,{location:string;kinds:Set<ScheduleHoldKind>}>(),listeners=new Set<()=>void>();let version=0;
 const notify=()=>{version++;for(const listener of listeners)listener();};
 return {
  subscribe:(fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};},version:()=>version,
  any:()=>claims.size>0,
  hasOutside:(location:string)=>[...claims.values()].some(claim=>claim.location!==location),
  hasAt:(location:string)=>[...claims.values()].some(claim=>claim.location===location),
  lease:(location:string)=>{const token=Symbol();let live=true;return {
   set:(kind:ScheduleHoldKind,value:boolean)=>{if(!live)return;let claim=claims.get(token);if(value){if(claim?.kinds.has(kind))return;if(!claim){claim={location,kinds:new Set()};claims.set(token,claim);}claim.kinds.add(kind);}else{if(!claim?.kinds.delete(kind))return;if(!claim.kinds.size)claims.delete(token);}notify();},
   close:()=>{if(!live)return;live=false;if(claims.delete(token))notify();},
  };},
 };
}
export type ScheduleHolds=ReturnType<typeof createScheduleHolds>;
