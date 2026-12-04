import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';

const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL('../admin-src/app/shared/SharedScheduleCreate.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'external-react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
const {SharedScheduleCreate}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const clientId='20000000-0000-4000-8000-000000000001',workerId='30000000-0000-4000-8000-000000000001';
const source={clientId,clientName:'Fictional reviewed client',service:'Home support',area:'Fixture area',instructionsVersion:4,instructionsSavedAt:'2026-11-01T17:00:00.000000Z',confirmedAt:'2026-11-01T17:00:00.000000Z',inquiryId:'40000000-0000-4000-8000-000000000001',inquiryRevision:2,sourceToken:'a'.repeat(64)};

for(const recurring of [false,true])test(`${recurring?'recurring':'single'} signed-in creation is Open before the selected-visit offer`,async()=>{
 const saved={window:globalThis.window,document:globalThis.document};
 globalThis.window=new EventTarget();globalThis.document=Object.assign(new EventTarget(),{visibilityState:'visible'});
 let root;const calls=[];
 const availability=async()=>({schema:1,enabled:true,membershipRevision:7});
 const client={availability,sources:async()=>[source],drafts:{recover:async()=>null},commit:async(command)=>{calls.push(command);throw Error('response lost');},recurrence:{availability,commit:async(command)=>{calls.push(command);throw Error('response lost');}}};
 const field=suffix=>root.root.findAll(n=>n.props.id?.endsWith('-'+suffix)&&['input','select'].includes(n.type))[0];
 const change=async(suffix,value)=>act(async()=>field(suffix).props.onChange({target:{value}}));
 try{
  await act(async()=>{root=create(React.createElement(SharedScheduleCreate,{client,staff:[{id:workerId,name:'Fictional worker'}],allowRecurrence:recurring,onScopeFailure:()=>assert.fail('unexpected scope change'),onConfirmed:()=>assert.fail('unexpected confirmation'),onPendingChange(){}}));});
  assert.equal(field('worker'),undefined,'roster must not expose a creation-time assignment');
  assert.match(JSON.stringify(root.toJSON()),/open the selected visit and use Offer this visit to choose staff and a response deadline/);
  await change('source',clientId);await change('start','2026-11-20T10:00');await change('end','2026-11-20T11:00');
  if(recurring)await change('repeat','daily');
  await act(async()=>root.root.findByType('form').props.onSubmit({preventDefault(){}}));
  assert.equal(calls.length,1);assert.equal(calls[0].command.type,recurring?'createSeries':'create');
  assert.equal(calls[0].command.workerId,null,'never send direct assignment from signed-in creation');
  assert.deepEqual(calls[0].command.source,source,'retain exact reviewed client source');
  assert.equal(calls[0].command.clientId,clientId);
  assert.match(JSON.stringify(root.toJSON()),/exact request/);
  const retry=root.root.findAllByType('button').find(b=>b.props.children==='Retry exact creation request');
  await act(async()=>retry.props.onClick());
  assert.deepEqual(calls[1],calls[0],'unknown receipt retries the same reserved creation');
 }finally{if(root)await act(async()=>root.unmount());globalThis.window=saved.window;globalThis.document=saved.document;}
});
