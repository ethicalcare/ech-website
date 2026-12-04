import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[new URL('../admin-src/app/shared/StaffBadge.tsx',import.meta.url).pathname],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',plugins:[{name:'react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},a=>({path:pathToFileURL(require.resolve(a.path)).href,external:true}));}}]});
const {StaffBadge}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const id='11111111-1111-4111-8111-111111111111';
test('badge controls default off and issue/revoke selected profile only when enabled',async()=>{
 let root,enabled=false,lost=true,version=0;const calls=[];
 const fetcher=async(url,opts)=>{calls.push([url,opts]);if(opts.method==='GET')return enabled?Response.json({enabled:true}):new Response('',{status:404});const data=JSON.parse(opts.body);assert.equal(data.subject,id);if(data.action==='read')return Response.json({version,active:false});if(data.action==='issue'&&lost){lost=false;version++;throw Error('lost reply');}if(data.action==='issue')return Response.json({outcome:'applied',version,token:'a'.repeat(64)});version++;return Response.json({outcome:'applied',version});};
 globalThis.window={confirm:()=>true,location:{origin:'https://example.invalid'}};
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});assert.equal(root.toJSON(),null);
  await act(async()=>root.unmount());enabled=true;
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  const button=text=>root.root.findAllByType('button').find(b=>b.props.children===text);
  await act(async()=>button('Issue or replace badge').props.onClick());
  assert.equal(button('Issue or replace badge').props.disabled,true);
  assert.match(JSON.stringify(root.toJSON()),/Action unconfirmed/);
  await act(async()=>button('Retry same action').props.onClick());
  assert.equal(root.root.findByType('input').props.value,'https://example.invalid/fictional-badge/#'+'a'.repeat(64));
  await act(async()=>button('Revoke badge').props.onClick());assert.equal(root.root.findAllByType('input').length,0);
  assert.match(JSON.stringify(root.toJSON()),/Badge revoked/);const posts=calls.filter(([,o])=>o.method==='POST').map(([,o])=>JSON.parse(o.body));assert.deepEqual(posts.map(x=>x.action),['read','issue','issue','read','revoke']);assert.deepEqual(posts[1],posts[2]);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});
