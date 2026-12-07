import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({stdin:{contents:"export {SharedScheduleCommands} from './admin-src/app/shared/SharedScheduleCommands.tsx'; export {SharedError} from './admin-src/app/shared/live-model.ts';",resolveDir:fileURLToPath(new URL('..',import.meta.url)),loader:'tsx'},bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'external-react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
const {SharedScheduleCommands,SharedError}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const visit={id:id(1),clientId:id(2),workerId:null,service:'Home support',start:'2099-01-04T20:00:00.000Z',end:'2099-01-04T21:00:00.000Z',status:'Open',revision:3};
for(const mode of ['success','failure','revision','actor'])test(`offer reload ${mode} from superseded context does not publish`,async()=>{
 let resolveReload,rejectReload,confirmed=[],scopeFailures=[],posts=0;
 const client={availability:async()=>({schema:1,enabled:true,membershipRevision:7}),reload:()=>new Promise((resolve,reject)=>{resolveReload=resolve;rejectReload=reject;}),commit:async()=>{throw Error('unexpected commit');}};
 const fetcher=async(url,options)=>{if(options.method==='GET')return Response.json({schema:1,visitId:visit.id,offer:null});posts++;return Response.json({error:{code:'schedule_conflict'}},{status:409});};
 const props={visit,active:true,role:'manager',staff:[{id:id(4),name:'Fictional worker'}],actor:id(9),fetcher,client,onConfirmed:v=>confirmed.push(v),onScopeFailure:c=>scopeFailures.push(c),onStale:()=>{},onLeaveStateChange:()=>{}};
 let root;try{
  await act(async()=>{root=create(React.createElement(SharedScheduleCommands,props));});
  const button=text=>root.root.findAllByType('button').find(b=>b.props.children===text);
  await act(async()=>root.root.findAllByType('select').find(s=>s.props.id.endsWith('-offer-worker')).props.onChange({target:{value:id(4)}}));
  await act(async()=>root.root.findAllByType('input').find(i=>i.props.id?.endsWith('-offer-deadline')).props.onChange({target:{value:'2099-01-04T11:00'}}));
  await act(async()=>root.root.findAllByType('form').find(f=>f.findAllByType('button').some(b=>b.props.children==='Send offer')).props.onSubmit({preventDefault(){}}));
  assert.ok(button('Keep offer draft and reload'));assert.equal(posts,1);
  await act(async()=>{button('Keep offer draft and reload').props.onClick();});assert.equal(typeof resolveReload,'function');
  const changed=mode==='revision'?{visit:{...visit,revision:4}}:mode==='actor'?{actor:id(10)}:{active:false};
  await act(async()=>root.update(React.createElement(SharedScheduleCommands,{...props,...changed})));
  await act(async()=>{if(mode!=='failure')resolveReload(visit);else rejectReload(new SharedError('forbidden','private stale error'));});
  assert.deepEqual(confirmed,[]);assert.deepEqual(scopeFailures,[]);assert.equal(posts,1);
 }finally{if(root)await act(async()=>root.unmount());}
});

for(const scenario of ['retry-during-reload','reload-during-retry','inactive-during-offer-read','role-during-offer-read','actor-during-offer-read','revision-during-offer-read','client-during-offer-read','fetcher-during-offer-read','failed-offer-read-after-context-change','unmount-during-visit-read','unmount-during-offer-read'])test(`offer reload protects ${scenario}`,async()=>{
 let root,resolveVisit,resolveOffer,rejectOffer,rejectRetry,posts=0,gets=0,confirmed=[],leaves=[],bodies=[],scopeFailures=[];
 const client={availability:async()=>({schema:1,enabled:true,membershipRevision:7}),reload:()=>new Promise(resolve=>{resolveVisit=resolve;}),commit:async()=>{throw Error('unexpected commit');}};
 const fetcher=async(url,options)=>{
  if(options.method==='GET'){
   gets++;
   if(gets===2&&scenario.includes('offer-read'))return new Promise((resolve,reject)=>{resolveOffer=resolve;rejectOffer=reject;});
   return Response.json({schema:1,visitId:visit.id,offer:null});
  }
  posts++;bodies.push(options.body);if(posts===1||posts===3)return Response.json({error:{code:'schedule_conflict'}},{status:409});
  if(scenario==='reload-during-retry')return new Promise((_,reject)=>{rejectRetry=reject;});
  throw Error('uncertain retry');
 };
 const props={visit,active:true,role:'manager',staff:[{id:id(4),name:'Fictional worker'}],actor:id(9),fetcher,client,onConfirmed:v=>confirmed.push(v),onScopeFailure:c=>scopeFailures.push(c),onStale:()=>{},onLeaveStateChange:s=>leaves.push(s)};
 try{
  await act(async()=>{root=create(React.createElement(SharedScheduleCommands,props));});
  const button=text=>root.root.findAllByType('button').find(b=>b.props.children===text);
  await act(async()=>root.root.findAllByType('select').find(s=>s.props.id.endsWith('-offer-worker')).props.onChange({target:{value:id(4)}}));
  await act(async()=>root.root.findAllByType('input').find(i=>i.props.id?.endsWith('-offer-deadline')).props.onChange({target:{value:'2099-01-04T11:00'}}));
  await act(async()=>root.root.findAllByType('form').find(f=>f.findAllByType('button').some(b=>b.props.children==='Send offer')).props.onSubmit({preventDefault(){}}));
  const reload=button('Keep offer draft and reload'),retry=button('Retry exact offer request');assert.ok(reload&&retry);
  if(scenario==='retry-during-reload'){
   await act(async()=>{reload.props.onClick();retry.props.onClick();});
   assert.equal(posts,1,'retry cannot send while the reload owns the operation');
   await act(async()=>resolveVisit(visit));
   assert.equal(confirmed.length,1);assert.equal(posts,1);
  }else if(scenario==='reload-during-retry'){
   await act(async()=>{retry.props.onClick();reload.props.onClick();});
   assert.equal(posts,2);assert.equal(resolveVisit,undefined,'reload cannot start while retry owns the operation');
   await act(async()=>rejectRetry(Error('uncertain retry')));
   assert.ok(button('Retry exact offer request'));assert.equal(leaves.at(-1).retained,true);
   assert.equal(button('Keep offer draft and reload'),undefined);
   await act(async()=>button('Retry exact offer request').props.onClick());
   assert.equal(posts,3);assert.equal(bodies[1],bodies[0]);assert.equal(bodies[2],bodies[0]);
   assert.ok(button('Retry exact offer request'));assert.equal(button('Keep offer draft and reload'),undefined);assert.equal(leaves.at(-1).retained,true);
  }else{
   await act(async()=>reload.props.onClick());
   if(scenario==='unmount-during-visit-read'){
    await act(async()=>root.unmount());root=null;await act(async()=>resolveVisit(visit));
    assert.deepEqual(confirmed,[]);assert.deepEqual(scopeFailures,[]);assert.equal(posts,1);return;
   }
   await act(async()=>resolveVisit(visit));assert.equal(typeof resolveOffer,'function');
   const change=scenario.startsWith('role-')?{role:'owner'}:scenario.startsWith('actor-')?{actor:id(10)}:scenario.startsWith('revision-')?{visit:{...visit,revision:4}}:scenario.startsWith('client-')?{client:{...client}}:scenario.startsWith('fetcher-')?{fetcher:(...args)=>fetcher(...args)}:{active:false};
   if(scenario==='unmount-during-offer-read'){await act(async()=>root.unmount());root=null;}
   else await act(async()=>root.update(React.createElement(SharedScheduleCommands,{...props,...change})));
   await act(async()=>{if(scenario==='failed-offer-read-after-context-change')rejectOffer(new SharedError('forbidden','private stale error'));else resolveOffer(Response.json({schema:1,visitId:visit.id,offer:null}));});
   assert.deepEqual(confirmed,[]);assert.deepEqual(scopeFailures,[]);assert.equal(posts,1);assert.equal(leaves.at(-1).retained,true);
  }
 }finally{if(root)await act(async()=>root.unmount());}
});
