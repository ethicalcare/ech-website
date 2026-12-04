import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';

const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL('../admin-src/app/shared/AdminWorkspace.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'external-react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
const {AdminWorkspace}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));

test('live admin entry never injects preview operations',async()=>{
 const source=await readFile(new URL('../scripts/build-admin.mjs',import.meta.url),'utf8');
 assert.match(source,/React\.createElement\(AdminWorkspace\)/);
 assert.doesNotMatch(source,/localOperations/);
});

test('signed-in roles without schedule reads fail closed, without demo role controls or schedule requests',async()=>{
 const keys=['window','document','requestAnimationFrame','cancelAnimationFrame','localStorage','IS_REACT_ACT_ENVIRONMENT'];
 const old=Object.fromEntries(keys.map(k=>[k,globalThis[k]]));
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 const callbacks=new Map();let frame=0,root;
 const location=new URL('https://fixture.invalid/admin?view=operations');
 const navigate=(state,_unused,target)=>{window.history.state=state;location.href=String(target);};
 globalThis.window=Object.assign(new EventTarget(),{location,history:{state:null,pushState:navigate,replaceState:navigate},setInterval:()=>1,clearInterval(){},scrollTo(){}});
 globalThis.document=Object.assign(new EventTarget(),{visibilityState:'visible',title:''});
 globalThis.localStorage={getItem:()=>null};
 globalThis.requestAnimationFrame=fn=>{callbacks.set(++frame,fn);return frame;};globalThis.cancelAnimationFrame=id=>callbacks.delete(id);
 const drain=async()=>{for(let i=0;i<3;i++)await act(async()=>{for(const [id,fn] of [...callbacks]){callbacks.delete(id);fn();}await new Promise(r=>setImmediate(r));});};
 try{
  for(const role of ['owner','manager','staff']){
   location.searchParams.set('view',role==='staff'?'daily':'operations');
   const requests=[];
   const fetcher=async url=>{requests.push(url);if(url==='/api/admin/session')return Response.json({authenticated:true,principal:{id:'10000000-0000-4000-8000-000000000001',email:'fictional@example.invalid',operationalRole:role,technicalAdmin:false,applicationAdmin:false},capabilities:role==='staff'?['leads.read_assigned']:['leads.read_all'],operationsFeatures:{reads:false,scheduleCommands:false,scheduleRecurrence:false,visitActions:false}});if(url.startsWith('/api/admin/inquiries?')||url.startsWith('/api/admin/partners?'))return Response.json({schema:1,mode:'shared',items:[],nextCursor:null});throw Error('Unexpected request '+url);};
   await act(async()=>{root=create(React.createElement(AdminWorkspace,{fetcher}));});await drain();
   const markup=JSON.stringify(root.toJSON());
   if(role==='staff') assert.match(markup,/assigned care visits aren’t available/);
   else {assert.match(markup,/Schedule unavailable/);assert.match(markup,/No fictional schedule/);}
   const roleControls=root.root.findAllByType('select').filter(node=>/role/i.test(String(node.props['aria-label']||node.props.name||node.props.id||'')));
   assert.equal(roleControls.length,0,'no role selection control');
   assert.equal(root.root.findAllByType('button').filter(node=>/^(owner|manager|staff|switch role)$/i.test(String(node.props['aria-label']||node.props.children||''))).length,0,'no demo role buttons');
   assert.equal(requests.some(url=>new URL(url,'https://fixture.invalid').pathname==='/api/admin/operations'),false);
   await act(async()=>root.unmount());root=undefined;
  }
 }finally{if(root)await act(async()=>root.unmount());for(const [key,value] of Object.entries(old)){if(value===undefined)delete globalThis[key];else globalThis[key]=value;}}
});
