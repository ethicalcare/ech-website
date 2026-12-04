import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL('../admin-src/app/shared/StaffProfiles.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'external-react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
const {StaffProfiles}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const A='10000000-0000-4000-8000-000000000001',B='10000000-0000-4000-8000-000000000002',M='10000000-0000-4000-8000-000000000003';
const profile=id=>({id,revision:1,name:'Fictional staff',workerType:'care_aide',availability:'Original',vacationStart:'',vacationEnd:'',credentials:[],management:{payGrade:'private grade',hourlyRate:'private rate',performance:'private notes'}});
const session=(id,manager=false)=>({authenticated:true,principal:{id,operationalRole:manager?'owner':'staff',applicationAdmin:manager},capabilities:manager?['users.manage']:[]});
const text=node=>typeof node==='string'?node:node.children?.map(text).join('')??'';
const button=(root,label)=>root.root.findAllByType('button').find(n=>text(n)===label);
const field=(root,label)=>root.root.findAllByProps({'aria-label':label})[0];
const read=(id,manager,version=0,windows=[],conflicts=[])=>({schema:1,id,version,employmentType:'unclassified',windows,...(manager?{conflicts}:{})});
const window={start:'2027-01-02T17:00:00.000Z',end:'2027-01-02T19:00:00.000Z',kind:'unavailable'};
function fixture({manager=false,failSave=false,failRefresh=false}={}){
 const requests=[];let version=0,windows=[],release;
 const hold=new Promise(resolve=>{release=resolve;});
 const fetcher=async(path,opts)=>{
  const url=new URL(path,'https://fixture.invalid');const body=opts.body&&JSON.parse(opts.body);
  requests.push({path,method:opts.method,body,credentials:opts.credentials});
  if(url.pathname.endsWith('/memberships'))return Response.json({items:[A,B].map(userId=>({userId,displayName:userId===A?'Fictional A':'Fictional B',active:true,operationalRole:'staff'}))});
  if(url.searchParams.get('view')==='pending')return Response.json({schema:1,pending:false});
  if(url.searchParams.get('view')==='futureAvailability'){
   if(failRefresh&&version>0)throw Error('Read failed after save');
   return Response.json(read(url.searchParams.get('id'),manager,version,windows,manager&&windows.length?[{visitId:'10000000-0000-4000-8000-000000000004',status:'Confirmed',start:window.start,end:window.end,reason:'unavailable_overlap'}]:[]));
  }
  if(body?.action==='futureAvailability'){
   if(failSave){await hold;throw Error('Network confirmation lost');}
   version++;windows=body.windows;return Response.json({...read(body.id,manager,version,windows,manager&&windows.length?[{visitId:'10000000-0000-4000-8000-000000000004',status:'Confirmed',start:window.start,end:window.end,reason:'unavailable_overlap'}]:[]),status:'saved'});
  }
  if(body?.action==='save')return Response.json({schema:1,status:'saved',profile:{...profile(A),revision:2},pending:null});
  return Response.json({schema:1,profile:manager?profile(url.searchParams.get('id')):((({management,...rest})=>rest)(profile(A))),pending:null});
 };
 return {fetcher,requests,release};
}

test('staff writes own Vancouver windows with strict UTC precision, without management or profile draft loss',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;const f=fixture();let root;
 try{
  await act(async()=>{root=create(React.createElement(StaffProfiles,{session:session(A),fetcher:f.fetcher}));});
  assert.equal(f.requests.find(r=>r.path.includes('futureAvailability')).path,`/api/admin/staff-profile?id=${A}&view=futureAvailability`);
  assert.doesNotMatch(JSON.stringify(root.toJSON()),/private grade|private rate|private notes|Employment classification|Committed visit conflicts/);
  await act(async()=>field(root,'Availability').props.onChange({target:{value:'Unsaved profile draft'}}));
  await act(async()=>button(root,'Add future window').props.onClick());
  await act(async()=>field(root,'Future window 1 start').props.onChange({target:{value:'2027-01-02T10:00'}}));
  await act(async()=>field(root,'Future window 1 end').props.onChange({target:{value:'2027-01-02T12:00'}}));
  await act(async()=>field(root,'Future window 1 type').props.onChange({target:{value:'unavailable'}}));
  await act(async()=>{await root.root.findAllByType('form').find(n=>n.props['aria-label']==='Future availability form').props.onSubmit({preventDefault(){}});});
  assert.deepEqual(f.requests.find(r=>r.body?.action==='futureAvailability').body,{action:'futureAvailability',id:A,expectedVersion:0,employmentType:'unclassified',windows:[window]});
  assert.equal(field(root,'Availability').props.value,'Unsaved profile draft');
  assert.doesNotMatch(JSON.stringify(root.toJSON()),/10000000-0000-4000-8000-000000000004|Committed visit conflicts/);
 }finally{if(root)await act(async()=>root.unmount());}
});

test('manager classifies and sees committed conflicts without changing visits; failed save retains draft and blocks blind retry',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;const f=fixture({manager:true,failSave:true});let root;
 try{
  await act(async()=>{root=create(React.createElement(StaffProfiles,{session:session(M,true),fetcher:f.fetcher}));});
  await act(async()=>button(root,'Fictional A').props.onClick());
  await act(async()=>field(root,'Employment classification').props.onChange({target:{value:'part_time'}}));
  await act(async()=>button(root,'Add future window').props.onClick());
  await act(async()=>field(root,'Future window 1 start').props.onChange({target:{value:'2027-01-02T10:00'}}));
  await act(async()=>field(root,'Future window 1 end').props.onChange({target:{value:'2027-01-02T12:00'}}));
  let pending;await act(async()=>{pending=root.root.findAllByType('form').find(n=>n.props['aria-label']==='Future availability form').props.onSubmit({preventDefault(){}});});
  assert.equal(f.requests.find(r=>r.body?.action==='futureAvailability').body.employmentType,'part_time');
  await act(async()=>{f.release();await pending;});
  assert.equal(field(root,'Future window 1 start').props.value,'2027-01-02T10:00');
  assert.equal(root.root.findAllByType('fieldset').find(n=>n.parent?.props['aria-label']==='Future availability form').props.disabled,true);
  assert.ok(button(root,'Inspect saved availability'));
  await act(async()=>button(root,'Inspect saved availability').props.onClick());
  assert.equal(field(root,'Future window 1 start').props.value,'2027-01-02T10:00');
  await act(async()=>button(root,'Back to staff list').props.onClick());
  await act(async()=>button(root,'Fictional B').props.onClick());
  assert.equal(field(root,'Employment classification').props.value,'unclassified');
 }finally{f.release();if(root)await act(async()=>root.unmount());}
});

test('manager keeps confirmed conflict reasons when optional refresh fails after save',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;const f=fixture({manager:true,failRefresh:true});let root;
 try{
  await act(async()=>{root=create(React.createElement(StaffProfiles,{session:session(M,true),fetcher:f.fetcher}));});
  await act(async()=>button(root,'Fictional A').props.onClick());
  await act(async()=>button(root,'Add future window').props.onClick());
  await act(async()=>field(root,'Future window 1 start').props.onChange({target:{value:'2027-01-02T10:00'}}));
  await act(async()=>field(root,'Future window 1 end').props.onChange({target:{value:'2027-01-02T12:00'}}));
  await act(async()=>field(root,'Future window 1 type').props.onChange({target:{value:'unavailable'}}));
  await act(async()=>{await root.root.findAllByType('form').find(n=>n.props['aria-label']==='Future availability form').props.onSubmit({preventDefault(){}});});
  const markup=JSON.stringify(root.toJSON());
  assert.match(markup,/Saved, but conflicts could not be refreshed/);
  assert.match(markup,/Overlaps an unavailable window/);
  assert.match(markup,/10000000-0000-4000-8000-000000000004/);
 }finally{if(root)await act(async()=>root.unmount());}
});
test('manager conflict display uses authenticated read and retains selected profile editor',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;const f=fixture({manager:true});let root;
 try{
  await act(async()=>{root=create(React.createElement(StaffProfiles,{session:session(M,true),fetcher:f.fetcher}));});
  await act(async()=>button(root,'Fictional A').props.onClick());
  await act(async()=>button(root,'Add future window').props.onClick());
  await act(async()=>field(root,'Future window 1 start').props.onChange({target:{value:'2027-01-02T10:00'}}));
  await act(async()=>field(root,'Future window 1 end').props.onChange({target:{value:'2027-01-02T12:00'}}));
  await act(async()=>field(root,'Future window 1 type').props.onChange({target:{value:'unavailable'}}));
  await act(async()=>{await root.root.findAllByType('form').find(n=>n.props['aria-label']==='Future availability form').props.onSubmit({preventDefault(){}});});
  assert.match(JSON.stringify(root.toJSON()),/10000000-0000-4000-8000-000000000004/);
  assert.match(JSON.stringify(root.toJSON()),/Overlaps an unavailable window/);
  assert.equal(field(root,'Availability').props.value,'Original');
 }finally{if(root)await act(async()=>root.unmount());}
});
