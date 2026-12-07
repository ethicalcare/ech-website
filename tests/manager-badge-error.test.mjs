import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import React from 'react';
import {act,create} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:['admin-src/app/shared/ManagerBadges.tsx'],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',plugins:[{name:'react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},a=>({path:pathToFileURL(require.resolve(a.path)).href,external:true}));}}]});
const {ManagerBadges}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
test('gate errors and list errors are distinct from a successful empty scope, and retry works',async()=>{
 let mode='gate-error',root;
 const fetcher=async url=>{if(url.endsWith('fictional-badge'))return mode==='gate-error'?new Response('',{status:503}):Response.json({enabled:true});return mode==='list-error'?new Response('',{status:403}):Response.json({schema:1,items:[]});};
 try{
  await act(async()=>{root=create(React.createElement(ManagerBadges,{fetcher}));});
  assert.match(JSON.stringify(root.toJSON()),/could not be loaded/);assert.doesNotMatch(JSON.stringify(root.toJSON()),/No eligible managers/);
  mode='list-error';await act(async()=>root.root.findByType('button').props.onClick());assert.match(JSON.stringify(root.toJSON()),/could not be loaded/);
  mode='empty';await act(async()=>root.root.findByType('button').props.onClick());assert.match(JSON.stringify(root.toJSON()),/No eligible managers are available/);assert.match(JSON.stringify(root.toJSON()),/Another authorized manager/);
 }finally{if(root)await act(async()=>root.unmount());}
});
