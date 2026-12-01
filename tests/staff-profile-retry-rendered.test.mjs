import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[new URL('../admin-src/app/shared/StaffProfiles.tsx',import.meta.url).pathname],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',plugins:[{name:'react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},a=>({path:pathToFileURL(require.resolve(a.path)).href,external:true}));}}]});
const {StaffProfiles}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const worker='11111111-1111-4111-8111-111111111111';
const session={authenticated:true,principal:{id:'44444444-4444-4444-8444-444444444444',operationalRole:'manager',applicationAdmin:true,technicalAdmin:false},capabilities:['users.manage']};
test('manager can retry a failed profile read without leaving the selected profile',async()=>{
 let root; const requests=[]; let detailReads=0;
 const fetcher=async(url,options)=>{
  requests.push([url,options.method]);
  if(url==='/api/admin/memberships')return Response.json({schema:1,items:[{userId:worker,displayName:'Fictional worker',active:true,operationalRole:'staff'}]});
  if(url.includes('view=pending'))return Response.json({schema:1,pending:false});
  assert.equal(url,'/api/admin/staff-profile?id='+worker);
  if(++detailReads===1)return Response.json({error:{message:'Profile unavailable',code:'unavailable'}},{status:503});
  return Response.json({schema:1,profile:{id:worker,name:'Fictional worker',revision:1,workerType:'care_aide',availability:'Weekdays',vacationStart:'',vacationEnd:'',credentials:[]},pending:null});
 };
 try {
  await act(async()=>{root=create(React.createElement(StaffProfiles,{session,fetcher}));});
  await act(async()=>root.root.findByProps({className:'task-row'}).props.onClick());
  assert.match(JSON.stringify(root.toJSON()),/Profile unavailable/);
  const retry=root.root.findAllByType('button').find(button=>button.props.children==='Retry loading profile');
  assert.ok(retry,'failed profile read should offer retry');
  await act(async()=>retry.props.onClick());
  assert.match(JSON.stringify(root.toJSON()),/Weekdays/);
  assert.equal(detailReads,2);
  assert.ok(requests.every(([,method])=>method==='GET'));
 } finally { if(root)await act(async()=>root.unmount()); }
});

test('late retry cannot replace another selected profile',async()=>{
 const other='22222222-2222-4222-8222-222222222222'; let root,release,reads=0; const requests=[];
 const profile=id=>Response.json({schema:1,profile:{id,name:id===worker?'First fictional worker':'Second fictional worker',revision:1,workerType:'care_aide',availability:'Weekdays',vacationStart:'',vacationEnd:'',credentials:[]},pending:null});
 const fetcher=async(url,options)=>{
  requests.push([url,options.method]);
  if(url==='/api/admin/memberships')return Response.json({schema:1,items:[{userId:worker,displayName:'First worker',active:true,operationalRole:'staff'},{userId:other,displayName:'Second worker',active:true,operationalRole:'staff'}]});
  if(url.includes('view=pending'))return Response.json({schema:1,pending:false});
  if(url.endsWith(worker)){if(++reads===1)return Response.json({error:{message:'Unavailable'}},{status:503});return new Promise(resolve=>{release=()=>resolve(profile(worker));});}
  assert.ok(url.endsWith(other)); return profile(other);
 };
 const button=text=>root.root.findAllByType('button').find(item=>item.props.children===text);
 try{
  await act(async()=>{root=create(React.createElement(StaffProfiles,{session,fetcher}));});
  await act(async()=>root.root.findAllByProps({className:'task-row'})[0].props.onClick());
  await act(async()=>button('Retry loading profile').props.onClick());
  assert.match(JSON.stringify(root.toJSON()),/Loading staff profile/);
  await act(async()=>button('Back to staff list').props.onClick());
  await act(async()=>root.root.findAllByProps({className:'task-row'})[1].props.onClick());
  await act(async()=>release());
  assert.match(JSON.stringify(root.toJSON()),/Second fictional worker/);
  assert.doesNotMatch(JSON.stringify(root.toJSON()),/First fictional worker/);
  assert.ok(requests.every(([,method])=>method==='GET'));
 }finally{if(root)await act(async()=>root.unmount());}
});
