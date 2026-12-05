import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {onRequest as middleware} from '../functions/_middleware.js';
import React from 'react';
import jsQR from 'jsqr';
import {create,act} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[new URL('../admin-src/app/shared/StaffBadge.tsx',import.meta.url).pathname],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',plugins:[{name:'react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},a=>({path:pathToFileURL(require.resolve(a.path)).href,external:true}));}}]});
const loaded=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const actor='1'.repeat(64), signature='2'.repeat(64);
function adapted(Component){return function Badge(props){const fetcher=React.useMemo(()=>async(url,opts)=>{if(opts.method==='GET'){const r=await props.fetcher(url,opts);if(!r.ok)return r;return Response.json({...await r.json(),actorBinding:actor});}const body=JSON.parse(opts.body);if(body.action.startsWith('prepare-'))return Response.json({subject:body.subject,action:body.action.slice(8),version:body.version,operationId:crypto.randomUUID(),binding:signature});return props.fetcher(url,opts);},[props.fetcher]);return React.createElement(Component,{...props,fetcher});};}
const StaffBadge=adapted(loaded.StaffBadge);
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const id='11111111-1111-4111-8111-111111111111';
const storage=()=>{const data=new Map();return {get length(){return data.size;},key:i=>[...data.keys()][i]??null,getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};};
const makeWindow=()=>({confirm:()=>true,location:{origin:'https://example.invalid'},localStorage:storage()});
test('real component prepares before dispatch and retries the database operation unchanged',async()=>{
 let root,lost=true;const calls=[],operationId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';globalThis.window=makeWindow();
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid',actorBinding:actor});const body=JSON.parse(opts.body);calls.push(body);if(body.action==='read')return Response.json({version:lost?3:4,active:!lost});if(body.action==='prepare-issue')return Response.json({subject:id,action:'issue',version:3,operationId,binding:signature});if(lost){lost=false;throw Error('lost response');}return Response.json({outcome:'applied',version:4,token:'a'.repeat(64)});};
 try{await act(async()=>{root=create(React.createElement(loaded.StaffBadge,{id,fetcher}));});await act(async()=>root.root.findAllByType('button')[0].props.onClick());assert.deepEqual(calls.map(x=>x.action),['read','prepare-issue','issue']);assert.equal(calls[1].operationId,null);assert.equal(calls[1].version,3);assert.equal(calls[2].operationId,operationId);await act(async()=>root.root.findAllByType('button').find(b=>b.props.children==='Retry same action').props.onClick());assert.deepEqual(calls[2],calls[3]);assert.equal(window.localStorage.length,1);}finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});
test('badge controls default off and issue/revoke selected profile only when enabled',async()=>{
 let root,enabled=false,lost=true,version=0;const calls=[];
 const fetcher=async(url,opts)=>{calls.push([url,opts]);if(opts.method==='GET')return enabled?Response.json({enabled:true,publicOrigin:'https://public.example.invalid'}):new Response('',{status:404});const data=JSON.parse(opts.body);assert.equal(data.subject,id);if(data.action==='read')return Response.json({version,active:version>0});if(data.action==='issue'&&lost){lost=false;version++;throw Error('lost reply');}if(data.action==='issue')return Response.json({outcome:'applied',version,token:'a'.repeat(64)});version++;return Response.json({outcome:'applied',version});};
 globalThis.window=makeWindow();
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});assert.equal(root.toJSON(),null);
  await act(async()=>root.unmount());enabled=true;
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  const button=text=>root.root.findAllByType('button').find(b=>b.props.children===text);
  await act(async()=>button('Issue or replace badge').props.onClick());
  assert.equal(button('Issue or replace badge').props.disabled,true);
  assert.match(JSON.stringify(root.toJSON()),/Action unconfirmed/);
  await act(async()=>button('Retry same action').props.onClick());
  assert.equal(root.root.findByType('input').props.value,'https://public.example.invalid/fictional-badge/#'+'a'.repeat(64));
  const svg=root.root.findByProps({'aria-label':'Badge QR code'});
  const n=Number(svg.props.viewBox.split(' ')[2]), scale=4, width=n*scale;
  const pixels=new Uint8ClampedArray(width*width*4).fill(255);
  const path=svg.findByType('path').props.d;
  for(const match of path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)){const x=Number(match[1])*scale,y=Number(match[2])*scale;for(let dy=0;dy<scale;dy++)for(let dx=0;dx<scale;dx++){const at=((y+dy)*width+x+dx)*4;pixels[at]=pixels[at+1]=pixels[at+2]=0;}}
  assert.equal(jsQR(pixels,width,width)?.data,root.root.findByType('input').props.value);
  await act(async()=>button('I saved the link').props.onClick());assert.equal(window.localStorage.length,0);
  assert.equal(root.root.findAllByProps({'aria-label':'Badge QR code'}).length,0);
  await act(async()=>button('Revoke badge').props.onClick());assert.equal(root.root.findAllByType('input').length,0);
  assert.match(JSON.stringify(root.toJSON()),/revoke action was applied/);const posts=calls.filter(([,o])=>o.method==='POST').map(([,o])=>JSON.parse(o.body));assert.deepEqual(posts.map(x=>x.action),['read','issue','issue','read','read','revoke']);assert.deepEqual(posts[1],posts[2]);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('emitted badge link reaches public middleware but is rejected on the admin host',async()=>{
 let root,version=0;const token='a'.repeat(64),publicOrigin='https://public.example.invalid',adminOrigin='https://admin.example.invalid';
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin});const op=JSON.parse(opts.body);if(op.action==='read')return Response.json({version,active:version>0});version=1;return Response.json({outcome:'applied',version,token});};
 globalThis.window=makeWindow();
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>root.root.findAllByType('button')[0].props.onClick());
  const emitted=root.root.findByType('input').props.value,link=new URL(emitted);
  assert.equal(link.origin,publicOrigin);assert.equal(link.hash,'#'+token);
  // Browsers do not send URL fragments in HTTP requests.
  link.hash='';let nextCalls=0;
  const dispatch=url=>middleware({request:new Request(url),env:{ADMIN_ORIGIN:adminOrigin},next:async()=>{nextCalls++;return new Response('public asset',{status:200});}});
  const publicResponse=await dispatch(link);assert.equal(publicResponse.status,200);assert.equal(await publicResponse.text(),'public asset');assert.equal(nextCalls,1);
  link.host=new URL(adminOrigin).host;
  const adminResponse=await dispatch(link);assert.equal(adminResponse.status,404);assert.equal(nextCalls,1);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
test('departed preflight cannot dispatch a write',async()=>{
 const read=deferred(),calls=[];let root;
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const body=JSON.parse(opts.body);calls.push(body);return read.promise;};
 globalThis.window=makeWindow();
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>{root.root.findAllByType('button')[0].props.onClick();});
  await act(async()=>root.unmount());root=null;
  await act(async()=>{read.resolve(Response.json({version:0}));await read.promise;});
  assert.deepEqual(calls.map(x=>x.action),['read']);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});
test('late issue success after navigation preserves identity without exposing token',async()=>{
 const issue=deferred(),calls=[];let root,first=true;
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const body=JSON.parse(opts.body);calls.push(body);if(body.action==='read')return Response.json({version:first?0:1,active:!first});if(first){first=false;return issue.promise;}return Response.json({outcome:'applied',version:1,token:'b'.repeat(64)});};
 globalThis.window=makeWindow();
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>{root.root.findAllByType('button')[0].props.onClick();});
  await act(async()=>root.unmount());
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  const button=text=>root.root.findAllByType('button').find(b=>b.props.children===text);
  assert.equal(button('Retry same action').props.disabled,true);
  await act(async()=>{issue.resolve(Response.json({outcome:'applied',version:1,token:'a'.repeat(64)}));await issue.promise;});
  assert.equal(root.root.findAllByType('input').length,0);
  assert.equal(button('Issue or replace badge').props.disabled,true);
  assert.equal(button('Retry same action').props.disabled,false);
  await act(async()=>button('Retry same action').props.onClick());
  assert.deepEqual(calls[1],calls[2]);
  assert.equal(root.root.findByType('input').props.value,'https://public.example.invalid/fictional-badge/#'+'b'.repeat(64));
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('receipt survives a fresh module and retry uses exact original operation without storing token',async()=>{
 let root;const calls=[];let lost=true;
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const op=JSON.parse(opts.body);calls.push(op);if(op.action==='read')return Response.json({version:lost?7:8,active:!lost});if(lost){lost=false;throw Error('lost');}return Response.json({outcome:'applied',version:8,token:'c'.repeat(64)});};
 globalThis.window=makeWindow();
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>root.root.findAllByType('button')[0].props.onClick());
  const saved=window.localStorage.getItem(window.localStorage.key(0));assert.deepEqual(JSON.parse(saved),{...calls[1],actorBinding:actor});assert.doesNotMatch(saved,/token|cccc/);
  await act(async()=>root.unmount());
  const fresh=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text+'\n// fresh reload').toString('base64'));
  const FreshBadge=adapted(fresh.StaffBadge);await act(async()=>{root=create(React.createElement(FreshBadge,{id,fetcher}));});
  const buttons=root.root.findAllByType('button');assert.equal(buttons[0].props.disabled,true);
  await act(async()=>buttons.find(b=>b.props.children==='Retry same action').props.onClick());
  assert.deepEqual(calls[1],calls[2]);assert.equal(window.localStorage.length,1);assert.match(root.root.findByType('input').props.value,/cccc/);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('successful issue survives reload until explicit saved-link acknowledgment',async()=>{
 let root,version=0;const calls=[];globalThis.window=makeWindow();
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const op=JSON.parse(opts.body);calls.push(op);if(op.action==='read')return Response.json({version,active:version>0});version=1;return Response.json({outcome:'applied',version:1,token:'e'.repeat(64)});};
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});await act(async()=>root.root.findAllByType('button')[0].props.onClick());
  const receipt=window.localStorage.getItem(window.localStorage.key(0));assert.equal(window.localStorage.length,1);assert.doesNotMatch(receipt,/token|eeee/);assert.equal(root.root.findAllByType('button')[0].props.disabled,true);
  await act(async()=>root.unmount());await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});assert.equal(root.root.findAllByType('input').length,0);
  await act(async()=>root.root.findAllByType('button').find(b=>b.props.children==='Retry same action').props.onClick());assert.deepEqual(calls[1],calls[3]);assert.match(root.root.findByType('input').props.value,/eeee/);assert.equal(window.localStorage.getItem(window.localStorage.key(0)),receipt);
  await act(async()=>root.root.findAllByType('button').find(b=>b.props.children==='I saved the link').props.onClick());assert.equal(window.localStorage.length,0);assert.equal(root.root.findAllByType('input').length,0);assert.equal(root.root.findAllByType('button')[0].props.disabled,false);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('timeout permits retry of the same operation and ignores late success',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let root,first=true;const late=deferred(),calls=[];
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const op=JSON.parse(opts.body);calls.push(op);if(op.action==='read')return Response.json({version:first?4:5,active:!first});if(first){first=false;return late.promise;}return Response.json({outcome:'applied',version:5,token:'d'.repeat(64)});};
 globalThis.window=makeWindow();
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>root.root.findAllByType('button')[0].props.onClick());
  await act(async()=>{t.mock.timers.tick(15000);});
  const retry=root.root.findAllByType('button').find(b=>b.props.children==='Retry same action');assert.equal(retry.props.disabled,false);
  await act(async()=>retry.props.onClick());assert.deepEqual(calls[1],calls[2]);
  await act(async()=>{late.resolve(Response.json({outcome:'applied',version:5,token:'e'.repeat(64)}));await late.promise;});
  assert.match(root.root.findByType('input').props.value,/dddd/);assert.doesNotMatch(JSON.stringify(root.toJSON()),/eeee/);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;t.mock.timers.reset();}
});

test('superseded late applied response is not displayed',async()=>{
 let root;const late=deferred();let reads=0;
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const op=JSON.parse(opts.body);if(op.action==='read')return Response.json({version:reads++?12:10,active:true});return late.promise;};
 globalThis.window=makeWindow();
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>root.root.findAllByType('button')[0].props.onClick());
  await act(async()=>{late.resolve(Response.json({outcome:'applied',version:11,token:'f'.repeat(64)}));await late.promise;});
  assert.equal(root.root.findAllByType('input').length,0);assert.match(JSON.stringify(root.toJSON()),/changed concurrently/);assert.equal(window.localStorage.length,0);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('storage exceptions fail closed before dispatch and during recovery',async()=>{
 let root;const calls=[];const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});calls.push(JSON.parse(opts.body));return Response.json({version:0,active:false});};
 globalThis.window=makeWindow();window.localStorage.setItem=()=>{throw Error('quota');};
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>root.root.findAllByType('button')[0].props.onClick());
  assert.deepEqual(calls.map(x=>x.action),['read']);assert.match(JSON.stringify(root.toJSON()),/No action was sent/);
  await act(async()=>root.unmount());Object.defineProperty(window,'localStorage',{get(){throw Error('blocked');}});
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  assert.equal(root.root.findAllByType('button')[0].props.disabled,true);assert.match(JSON.stringify(root.toJSON()),/storage unavailable/);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('other-tab storage events reveal all distinct receipts and block new actions',async()=>{
 let root,listener;const calls=[];
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const op=JSON.parse(opts.body);calls.push(op);return Response.json({outcome:'conflict',version:10});};
 globalThis.window=makeWindow();window.addEventListener=(name,cb)=>{if(name==='storage')listener=cb;};window.removeEventListener=()=>{};
 const op1={subject:id,action:'issue',version:3,operationId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',binding:signature,actorBinding:actor};
 const op2={subject:id,action:'revoke',version:4,operationId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',binding:signature,actorBinding:actor};
 const key=op=>'fictional-badge-operation:'+id+':'+op.operationId;
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>{window.localStorage.setItem(key(op1),JSON.stringify(op1));window.localStorage.setItem(key(op2),JSON.stringify(op2));listener({key:key(op1)});});
  let buttons=root.root.findAllByType('button');assert.equal(buttons[0].props.disabled,true);assert.equal(buttons.filter(b=>b.props.children==='Retry same action').length,2);
  await act(async()=>buttons.filter(b=>b.props.children==='Retry same action')[0].props.onClick());
  const {actorBinding:_,...payload1}=op1,{actorBinding:__,...payload2}=op2;
  assert.deepEqual(calls,[payload1]);assert.equal(window.localStorage.length,1);buttons=root.root.findAllByType('button');assert.equal(buttons[0].props.disabled,true);
  await act(async()=>buttons.find(b=>b.props.children==='Retry same action').props.onClick());assert.deepEqual(calls,[payload1,payload2]);assert.equal(window.localStorage.length,0);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('windowless render remains hidden without throwing',async()=>{
 delete globalThis.window;let root;try{await act(async()=>{root=create(React.createElement(loaded.StaffBadge,{id,fetcher:async()=>Response.json({enabled:true,publicOrigin:'https://public.example.invalid',actorBinding:actor})}));});assert.equal(root.toJSON(),null);}finally{if(root)await act(async()=>root.unmount());}
});

test('a different account cannot retry a stored operation',async()=>{
 let root;globalThis.window=makeWindow();const op={subject:id,action:'issue',version:0,operationId:crypto.randomUUID(),binding:signature,actorBinding:'3'.repeat(64)};window.localStorage.setItem('fictional-badge-operation:'+id+':'+op.operationId,JSON.stringify(op));
 try{await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher:async()=>Response.json({enabled:true,publicOrigin:'https://public.example.invalid'})}));});assert.match(JSON.stringify(root.toJSON()),/another account/);assert.equal(root.root.findAllByType('button').filter(b=>b.props.children==='Retry same action').length,0);assert.equal(root.root.findAllByType('button')[0].props.disabled,true);}finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('delayed read and revoke results are described as historical',async()=>{
 let root,reads=0;const late=deferred();globalThis.window=makeWindow();
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const body=JSON.parse(opts.body);if(body.action==='read'){reads++;return reads===1?Response.json({version:0,active:false}):reads===2?late.promise:Response.json({version:1,active:true});}if(body.action==='issue')return Response.json({outcome:'applied',version:1,token:'a'.repeat(64)});return Response.json({outcome:'applied',version:2});};
 try{await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});await act(async()=>root.root.findAllByType('button')[0].props.onClick());await act(async()=>{late.resolve(Response.json({version:1,active:true}));await late.promise;});assert.match(JSON.stringify(root.toJSON()),/may have been revoked or replaced; check current status before use/);await act(async()=>root.root.findAllByType('button').find(b=>b.props.children==='I saved the link').props.onClick());await act(async()=>root.root.findAllByType('button')[1].props.onClick());assert.match(JSON.stringify(root.toJSON()),/revoke action was applied/);assert.doesNotMatch(JSON.stringify(root.toJSON()),/Badge revoked/);}finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('QR encoder failure preserves link and acknowledgment without disclosing error',async()=>{
 const entry=new URL('../admin-src/app/shared/StaffBadge.tsx',import.meta.url).pathname;
 const result=await build({entryPoints:[entry],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',plugins:[{name:'failing-qr',setup(b){b.onResolve({filter:/^qrcode\/lib\/core\/qrcode\.js$/},()=>({path:'qr',namespace:'failure'}));b.onLoad({filter:/.*/,namespace:'failure'},()=>({contents:"export default {create(link) {throw new Error('encoder secret '+link)}}",loader:'js'}));b.onResolve({filter:/^react(?:\/.*)?$/},a=>({path:pathToFileURL(require.resolve(a.path)).href,external:true}));}}]});
 const module=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
 const BrokenBadge=adapted(module.StaffBadge);let root,reads=0;const errors=[],originalError=console.error;
 const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const body=JSON.parse(opts.body);if(body.action==='read')return Response.json({version:reads++?1:0,active:reads>1});return Response.json({outcome:'applied',version:1,token:'a'.repeat(64)});};
 globalThis.window=makeWindow();console.error=(...args)=>errors.push(args.map(String).join(' '));
 try{
  await act(async()=>{root=create(React.createElement(BrokenBadge,{id,fetcher}));});
  await act(async()=>root.root.findAllByType('button')[0].props.onClick());
  assert.equal(root.root.findByType('input').props.value,'https://public.example.invalid/fictional-badge/#'+'a'.repeat(64));
  const visible=JSON.stringify(root.toJSON());assert.match(visible,/QR code unavailable/);assert.doesNotMatch(visible,/encoder secret/);assert.equal(window.localStorage.length,1);
  await act(async()=>root.root.findAllByType('button').find(b=>b.props.children==='I saved the link').props.onClick());
  assert.equal(window.localStorage.length,0);assert.equal(root.root.findAllByType('input').length,0);assert.doesNotMatch(errors.join(' '),/encoder secret|a{64}/);
 }finally{console.error=originalError;if(root)await act(async()=>root.unmount());delete globalThis.window;}
});

test('failed acknowledgment retains receipt and hides the link',async()=>{
 let root;let reads=0;const fetcher=async(_,opts)=>{if(opts.method==='GET')return Response.json({enabled:true,publicOrigin:'https://public.example.invalid'});const op=JSON.parse(opts.body);if(op.action==='read')return Response.json({version:reads++?1:0,active:reads>1});return Response.json({outcome:'applied',version:1,token:'a'.repeat(64)});};
 globalThis.window=makeWindow();window.localStorage.removeItem=()=>{throw Error('blocked');};
 try{
  await act(async()=>{root=create(React.createElement(StaffBadge,{id,fetcher}));});
  await act(async()=>root.root.findAllByType('button')[0].props.onClick());
  assert.equal(root.root.findAllByType('input').length,1);await act(async()=>root.root.findAllByType('button').find(b=>b.props.children==='I saved the link').props.onClick());assert.equal(root.root.findAllByType('input').length,0);assert.equal(window.localStorage.length,1);assert.match(JSON.stringify(root.toJSON()),/Acknowledgment was not confirmed/);assert.equal(root.root.findAllByType('button')[0].props.disabled,true);
 }finally{if(root)await act(async()=>root.unmount());delete globalThis.window;}
});
