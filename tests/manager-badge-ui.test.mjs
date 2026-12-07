import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import React from 'react';
import {act,create} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const result=await build({entryPoints:['admin-src/app/shared/ManagerBadges.tsx'],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',plugins:[{name:'react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},a=>({path:pathToFileURL(require.resolve(a.path)).href,external:true}));}}]});
const {ManagerBadges}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const id='33333333-3333-4333-8333-333333333333',other='44444444-4444-4444-8444-444444444444',op='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const storage=()=>{const data=new Map();return {get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)}};
test('badge-only manager chooser stays gated and dispatches the selected subject without profile calls',async()=>{
 let enabled=false,root;const calls=[];const signature='2'.repeat(64),actor='1'.repeat(64);
 globalThis.window={confirm:()=>true,location:{origin:'https://admin.example.invalid'},localStorage:storage()};
 const fetcher=async(url,options)=>{calls.push([url,options]);
  if(url.endsWith('memberships'))return Response.json({schema:1,items:[{userId:id,displayName:'Fictional manager',active:true,operationalRole:'manager',applicationAdmin:false,technicalAdmin:false,delegatedUserAdmin:true},{userId:other,displayName:'Excluded admin',active:true,operationalRole:'manager',applicationAdmin:true,technicalAdmin:false}]});
  if(options.method==='GET')return enabled?Response.json({enabled:true,publicOrigin:'https://public.example.invalid',actorBinding:actor}):new Response('',{status:404});
  const b=JSON.parse(options.body);assert.equal(b.subject,id);
  if(b.action==='read')return Response.json({version:0,active:false});
  if(b.action==='prepare-issue')return Response.json({subject:id,action:'issue',version:0,operationId:op,binding:signature});
  assert.equal(b.action,'issue');return Response.json({outcome:'conflict',version:1});
 };
 try{
  await act(async()=>{root=create(React.createElement(ManagerBadges,{fetcher}));});assert.equal(root.toJSON(),null);assert.equal(calls.some(([u])=>u.endsWith('memberships')),false);
  await act(async()=>root.unmount());enabled=true;
  await act(async()=>{root=create(React.createElement(ManagerBadges,{fetcher}));});
  assert.doesNotMatch(JSON.stringify(root.toJSON()),/Excluded admin/);
  await act(async()=>root.root.findAllByType('button').find(x=>x.props.children==='Fictional manager').props.onClick());
  await act(async()=>root.root.findAllByType('button').find(x=>x.props.children==='Issue or replace badge').props.onClick());
  assert.deepEqual(calls.filter(([u,o])=>o.method==='POST').map(([,o])=>JSON.parse(o.body).action),['read','prepare-issue','issue']);
  assert.equal(calls.some(([u])=>u.includes('staff-profile')),false);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});
