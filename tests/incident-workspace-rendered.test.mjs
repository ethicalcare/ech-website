import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import React,{act} from 'react';
import {create} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[new URL('../admin-src/app/shared/IncidentWorkspace.tsx',import.meta.url).pathname],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',plugins:[{name:'react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},x=>({path:pathToFileURL(require.resolve(x.path)).href,external:true}));}}]});
const {IncidentWorkspace}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const id='10000000-0000-4000-8000-000000000001';
const item={id,visitId:id,clientId:id,reporterId:id,eventAt:'2026-12-03T12:00:00Z',description:'Fictional concern',immediateAction:'Called ECH',status:'open',ownerId:null,nextAction:null,outcome:null,version:1,createdAt:'2026-12-03T12:01:00Z',events:[]};
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
test('staff filing uses visit-scoped GET but canonical POST without visit selector',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;const urls=[];let root;
 const fetcher=async(url,options)=>{urls.push([url,options.method]);const q=new URL(url,'https://fictional.invalid').searchParams;
  if(options.method==='GET'){assert.equal(q.get('visit'),id);return Response.json({schema:1,items:[]});}
  assert.equal(q.size,1);assert.equal(q.get('incidents'),'1');assert.equal(JSON.parse(options.body).visitId,id);
  return Response.json({schema:1,id:JSON.parse(options.body).id,operationId:JSON.parse(options.body).operationId,version:1,status:'open'});
 };
 try{
  await act(async()=>{root=create(React.createElement(IncidentWorkspace,{actor:id,role:'staff',visitId:id,fetcher}));});
  const inputs=root.root.findAllByType('textarea');
  await act(async()=>{inputs[0].props.onChange({target:{value:'Fictional concern'}});inputs[1].props.onChange({target:{value:'Called ECH first'}});});
  const submit=root.root.findAllByType('button').find(b=>b.props.children==='Submit incident to ECH');
  assert.equal(submit.props.disabled,false);
  await act(async()=>{submit.props.onClick();});
  assert.equal(urls.filter(([,method])=>method==='POST').length,1);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.IS_REACT_ACT_ENVIRONMENT;}
});

 test('late private inbox response cannot restore details after inactivity or later denial',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 const first=defer(),second=defer();let count=0,root;
 const fetcher=()=>{count++;return count===1?first.promise:second.promise;};
 const props=active=>({actor:id,role:'manager',active,fetcher});
 try{
  await act(async()=>{root=create(React.createElement(IncidentWorkspace,props(true)));});
  await act(async()=>{root.update(React.createElement(IncidentWorkspace,props(false)));});
  await act(async()=>{first.resolve(Response.json({schema:1,items:[item]}));});
  assert.doesNotMatch(JSON.stringify(root.toJSON()),/Fictional concern/);
  await act(async()=>{root.update(React.createElement(IncidentWorkspace,props(true)));});
  await act(async()=>{second.resolve(Response.json({error:{message:'Access denied'}},{status:403}));});
  assert.doesNotMatch(JSON.stringify(root.toJSON()),/Fictional concern/);
  assert.match(JSON.stringify(root.toJSON()),/Access denied/);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.IS_REACT_ACT_ENVIRONMENT;}
});
