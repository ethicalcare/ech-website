import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';

const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL('../admin-src/app/shared/SharedScheduleRead.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'external-react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
const {SharedScheduleRead}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const actor='10000000-0000-4000-8000-000000000001',client='20000000-0000-4000-8000-000000000001',visitId='30000000-0000-4000-8000-000000000001',offerId='40000000-0000-4000-8000-000000000001';
const session={authenticated:true,principal:{id:actor,operationalRole:'staff'},capabilities:[],operationsFeatures:{reads:true,scheduleCommands:true,visitActions:false}};
const visit={id:visitId,clientId:client,workerId:actor,service:'Home support',start:'2099-01-04T20:00:00.000Z',end:'2099-01-04T21:00:00.000Z',status:'Assigned',revision:3};

test('staff daily route navigates to a future assigned offer without widening schedule access',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 const calls=[];let root;
 const fetcher=async(url,options)=>{
  calls.push({url,options});
  assert.equal(options.method,'GET');
  assert.equal(options.headers['X-ECH-Schedule-Actor'],actor);
  assert.equal(options.headers['X-ECH-Schedule-Role'],'staff');
  if(url.includes('?scheduling=1')||url.includes('?commands=1'))return Response.json({schema:1,enabled:true,membershipRevision:7});
  if(url.includes('?visitOffer=1&'))return Response.json({schema:1,visitId,offer:{id:offerId,visitId,workerId:actor,deadline:'2099-01-04T19:00:00.000Z',status:'pending'}});
  if(url.includes('?visit='))return Response.json({visitId,revision:3,fields:{},contactAuthority:'unknown',allergyStatus:'unknown'});
  if(url.includes('?report='))return Response.json({schema:1,visitId,visitRevision:3,reportRevision:0,versions:[],reviews:[]});
  const params=new URL(url,'https://fixture.invalid').searchParams;
  assert.equal(params.has('from')&&params.has('to'),true,'only bounded staff schedule reads');
  const from=params.get('from'),to=params.get('to');
  assert.equal(Date.parse(to)-Date.parse(from),24*60*60*1000);
  const included=from<=visit.start&&to>visit.start;
  return Response.json({schema:1,mode:'shared',clients:included?[{id:client,name:'Future fictional client'}]:[],staff:[{id:actor,name:'Fictional worker'}],visits:included?[visit]:[]});
 };
 const button=text=>root.root.findAllByType('button').find(n=>n.props['aria-label']===text||n.props.children===text);
 const date=()=>root.root.findAllByType('input').find(n=>n.props.type==='date');
 const scheduleCalls=()=>calls.filter(c=>new URL(c.url,'https://fixture.invalid').searchParams.has('from'));
 const text=node=>typeof node==='string'?node:Array.isArray(node)?node.map(text).join(''):node?.children?text(node.children):'';
 try{
  await act(async()=>{root=create(React.createElement(SharedScheduleRead,{session,fetcher,todayOnly:true}));});
  const original=date().props.value;
  assert.notEqual(original,'2099-01-04');
  assert.match(text(root.toJSON()),/No assigned visits to work on today/);
  assert.equal(button('Accept offer'),undefined);
  await act(async()=>date().props.onChange({currentTarget:{value:'2099-01-03'}}));
  assert.equal(date().props.value,'2099-01-03');
  await act(async()=>button('Next day').props.onClick());
  assert.equal(date().props.value,'2099-01-04');
  assert.match(JSON.stringify(root.toJSON()),/Future fictional client/);
  assert.equal(scheduleCalls().length,3);
  assert.equal(button('New shared visit'),undefined);
  await act(async()=>button('Reload assigned visits').props.onClick());
  assert.equal(date().props.value,'2099-01-04','reload preserves the selected future day');
  assert.equal(scheduleCalls().length,4);
  await act(async()=>root.root.findAllByType('button').find(n=>n.props['aria-label']==='Open assigned visit for Future fictional client').props.onClick({currentTarget:{isConnected:true,disabled:false,focus(){}}}));
  assert.ok(button('Accept offer'),'future offer is actionable through the staff visit route');
  assert.equal(button('Accept offer').props.disabled,false);
  assert.ok(button('Decline offer'));
  assert.equal(button('Send offer'),undefined,'staff never receives manager offer controls');
  await act(async()=>button('Close visit details').props.onClick());
  await act(async()=>button('Today').props.onClick());
  assert.equal(date().props.value,original);
  assert.doesNotMatch(JSON.stringify(root.toJSON()),/Future fictional client/);
 }finally{if(root)await act(async()=>root.unmount());}
});
