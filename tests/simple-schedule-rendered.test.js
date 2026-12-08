import {test} from 'node:test';import assert from 'node:assert/strict';import React from 'react';import {create,act} from 'react-test-renderer';import {build} from 'esbuild';import {createRequire} from 'node:module';import {fileURLToPath,pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url);const result=await build({entryPoints:[fileURLToPath(new URL('../admin-src/app/shared/SimpleSchedule.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',plugins:[{name:'react-external',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},a=>({path:pathToFileURL(require.resolve(a.path)).href,external:true}));}}]});
const {SimpleSchedule}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
test('manager creates and sees the appointment',async()=>{
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;const old=globalThis.window;globalThis.window={confirm:()=>true};const worker='20000000-0000-4000-8000-000000000002';let rows=[],root;const posts=[];
 const fetcher=async(url,options)=>{if(options.method==='POST'){const p=JSON.parse(options.body);posts.push(p);rows=[{id:p.id,workerId:p.workerId,client:p.client,service:p.service,start:p.start,end:p.end,revision:1}];return Response.json({schema:1,id:p.id,revision:1,cancelled:false});}return Response.json({schema:1,items:rows,workers:[{id:worker,name:'Fictional staff'}],canWrite:true});};
 try{await act(async()=>{root=create(React.createElement(SimpleSchedule,{actor:'10000000-0000-4000-8000-000000000001',role:'manager',fetcher,active:true,onHold(){}}));});
  const button=t=>root.root.findAllByType('button').find(x=>x.props.children===t);await act(async()=>button('Add appointment').props.onClick());
  const select=root.root.findByType('select');await act(async()=>select.props.onChange({currentTarget:{value:worker}}));
  let inputs=root.root.findAllByType('input');const labels=inputs.filter(x=>x.props.type!=='date'&&x.props.type!=='datetime-local');await act(async()=>labels[0].props.onChange({currentTarget:{value:'Fictional client'}}));await act(async()=>labels[1].props.onChange({currentTarget:{value:'Support'}}));
  inputs=root.root.findAllByType('input').filter(x=>x.props.type==='datetime-local');await act(async()=>inputs[0].props.onChange({currentTarget:{value:'2026-12-09T09:00'}}));await act(async()=>inputs[1].props.onChange({currentTarget:{value:'2026-12-09T10:00'}}));
  await act(async()=>root.root.findByType('form').props.onSubmit({preventDefault(){}}));assert.equal(posts.length,1);assert.equal(posts[0].workerId,worker);assert.equal(posts[0].client,'Fictional client');assert.equal(posts[0].action,'create');
  await act(async()=>root.root.findAllByType('input').find(x=>x.props.type==='date').props.onChange({currentTarget:{value:'2026-12-09'}}));assert.match(JSON.stringify(root.toJSON()),/Fictional client/);
 }finally{if(root)await act(async()=>root.unmount());globalThis.window=old;}
});
