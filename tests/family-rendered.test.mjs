import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';

const require=createRequire(import.meta.url);
async function component(name){
 const result=await build({entryPoints:[fileURLToPath(new URL(`../admin-src/app/shared/${name}.tsx`,import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'external-react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
 return (await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64')))[name];
}
const [FamilyPortal,FamilyInbox]=await Promise.all([component('FamilyPortal'),component('FamilyInbox')]);
const A='10000000-0000-4000-8000-000000000001',B='10000000-0000-4000-8000-000000000002',ACTOR='10000000-0000-4000-8000-000000000003';
const visit={id:'fictional-visit',startAt:'2027-04-02T10:00:00Z',endAt:'2027-04-02T11:00:00Z',service:'Fictional companionship',status:'Confirmed'};
const request={id:'fictional-request',kind:'extra_visit',message:'Please arrange a fictional visit',status:'received',createdAt:'2027-04-01T10:00:00Z',resolution:null};
const client=(id,displayName,extras={})=>({id,displayName,visits:[],requests:[],summaries:[],hasMoreVisits:false,hasMoreRequests:false,hasMoreSummaries:false,...extras});
const projection=(clients)=>({authenticated:true,schema:1,clients});
const response=data=>Response.json(data);
const view=root=>JSON.stringify(root.toJSON());
const text=node=>typeof node==='string'?node:node.children?.map(text).join('')??'';
const button=(root,label)=>root.root.findAllByType('button').find(node=>text(node)===label);
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
async function mount(Component,props){globalThis.IS_REACT_ACT_ENVIRONMENT=true;let root;await act(async()=>{root=create(React.createElement(Component,props));});return root;}
async function dispose(root){await act(async()=>root.unmount());}
const change=async(node,value)=>act(async()=>node.props.onChange({target:{value}}));
const submit=async(node)=>act(async()=>node.props.onSubmit({preventDefault(){}}));

test('family rendered projection isolates selected client and displays only approved family fields',async()=>{
 const calls=[];const fetcher=async(path,options)=>{calls.push({path,options});return response(projection([
  client(A,'Fictional Alder',{visits:[visit],requests:[request],summaries:[{visitId:visit.id,text:'Approved fictional update',approvedAt:'2027-04-03T10:00:00Z'}]}),
  client(B,'Fictional Birch',{requests:[{...request,id:'second-request',message:'Birch-only fictional message',status:'resolved',resolution:'Fictional reply'}]})
 ]));};
 const root=await mount(FamilyPortal,{fetcher});
 try{
  assert.equal(calls[0].path,'/api/family/portal');assert.equal(calls[0].options.credentials,'same-origin');
  assert.match(view(root),/Fictional companionship/);assert.match(view(root),/Approved fictional update/);assert.match(view(root),/Please arrange a fictional visit/);
  assert.doesNotMatch(view(root),/Birch-only fictional message|Fictional reply|raw care notes|incident detail/);
  const selector=root.root.findAllByType('select').find(n=>n.props.value===A);assert.ok(selector,'selected client control');
  await change(selector,B);
  assert.match(view(root),/Birch-only fictional message|Fictional reply/);
  assert.doesNotMatch(view(root),/Please arrange a fictional visit|Approved fictional update|Fictional companionship/);
 }finally{await dispose(root);}
});

test('unknown family request keeps its original identity, client and draft through refresh before retry',async()=>{
 const held=deferred(),sent=[];let reads=0;
 const fetcher=async(path,options)=>{if(options.method==='POST'){sent.push(JSON.parse(options.body));return sent.length===1?held.promise:response(projection([client(A,'Fictional Alder',{requests:[{...request,id:sent[0].requestId,message:sent[0].message}]}),client(B,'Fictional Birch')]));}reads++;return response(projection([client(A,'Fictional Alder'),client(B,'Fictional Birch')]));};
 const root=await mount(FamilyPortal,{fetcher});
 try{
  const textarea=root.root.findAllByType('textarea')[0];assert.ok(textarea,'request message');
  await change(textarea,'Fictional extra visit please');
  const form=root.root.findAllByType('form').find(n=>n.findAllByType('textarea').includes(textarea));assert.ok(form,'request form');
  let pending;await act(async()=>{pending=form.props.onSubmit({preventDefault(){}});});
  assert.equal(sent.length,1);assert.deepEqual(Object.keys(sent[0]).sort(),['action','clientId','kind','message','requestId']);
  assert.equal(sent[0].clientId,A);assert.equal(sent[0].message,'Fictional extra visit please');assert.match(sent[0].requestId,/^[0-9a-f-]{36}$/);
  await act(async()=>{held.reject(Error('Network confirmation lost'));await pending;});
  assert.match(view(root),/outcome may be unknown/);
  assert.equal(root.root.findAllByType('textarea')[0].props.value,'Fictional extra visit please');
  assert.equal(root.root.findAllByType('select').find(n=>n.props.value===A).props.disabled,true,'cannot move unconfirmed request to another client');
  const refresh=root.root.findAllByType('button').find(n=>/Refresh/.test(text(n)));assert.ok(refresh,'refresh control');
  await act(async()=>refresh.props.onClick());
  assert.ok(reads>=2);assert.equal(root.root.findAllByType('select').find(n=>n.props.value===A).props.disabled,true);
  assert.equal(root.root.findAllByType('textarea')[0].props.value,'Fictional extra visit please');
  // A deliberate retry is the exact same request, never a new ID or a different client.
  await submit(root.root.findAllByType('form').find(n=>n.findAllByType('textarea').length));
  assert.deepEqual(sent[1],sent[0]);
 }finally{await dispose(root);}
});

test('late family request response cannot restore a revoked refreshed view',async()=>{
 const held=deferred(),posts=[];let reads=0;
 const fetcher=async(_path,options={})=>{if(options.method==='POST'){posts.push(JSON.parse(options.body));return held.promise;}reads++;return reads===1?response(projection([client(A,'Fictional Alder')])):response({authenticated:false,siteKey:'fictional-site-key'});};
 const root=await mount(FamilyPortal,{fetcher});
 try{
  await change(root.root.findAllByType('textarea')[0],'Fictional request');
  let pending;await act(async()=>{pending=root.root.findAllByType('form').find(n=>n.findAllByType('textarea').length).props.onSubmit({preventDefault(){}});});
  assert.equal(posts.length,1);
  await act(async()=>button(root,'Refresh information').props.onClick());
  assert.match(view(root),/Family sign in|Sign in/);assert.doesNotMatch(view(root),/Fictional Alder/);
  await act(async()=>{held.resolve(response(projection([client(A,'Fictional Alder',{requests:[request]})])));await pending;});
  assert.doesNotMatch(view(root),/Fictional Alder|Please arrange a fictional visit|Request saved/);
  assert.equal(posts.length,1);
 }finally{await dispose(root);}
});

test('late login cannot restore family access after a newer access check',async()=>{
 const held=deferred();let reads=0;
 const fetcher=async(_path,options={})=>{if(options.method==='POST')return held.promise;reads++;return response({authenticated:false,siteKey:'fictional-site-key'});};
 const root=await mount(FamilyPortal,{fetcher});
 try{
  let pending;await act(async()=>{pending=root.root.findAllByType('form')[0].props.onSubmit({preventDefault(){}});});
  await act(async()=>button(root,'Retry access check').props.onClick());
  await act(async()=>{held.resolve(response(projection([client(A,'Fictional Alder')])));await pending;});
  assert.equal(reads,2);assert.doesNotMatch(view(root),/Fictional Alder|Signed in\./);
 }finally{await dispose(root);}
});

test('manager inbox does not show stale read after role deactivation or actor change',async()=>{
 const old=deferred(),calls=[];
 const fetcher=async(path,options)=>{calls.push(options.headers);if(calls.length===1)return old.promise;return response({schema:1,items:[],hasMore:false});};
 let root=await mount(FamilyInbox,{actor:ACTOR,role:'manager',active:true,fetcher});
 try{
  await act(async()=>root.update(React.createElement(FamilyInbox,{actor:ACTOR,role:'staff',active:false,fetcher})));
  await act(async()=>old.resolve(response({schema:1,items:[{...request,clientId:A,ownerId:null,version:1}],hasMore:false})));
  assert.doesNotMatch(view(root),/Please arrange a fictional visit|Claim/);
  await act(async()=>root.update(React.createElement(FamilyInbox,{actor:B,role:'manager',active:true,fetcher})));
  assert.equal(calls.at(-1)['x-ech-schedule-actor'],B);assert.doesNotMatch(view(root),/Please arrange a fictional visit/);
 }finally{await dispose(root);}
});

test('family refresh reconciles an uncertain request already present without posting it again',async()=>{
 const held=deferred(),posts=[];let reads=0;
 const fetcher=async(path,options)=>{
  if(options.method==='POST'){posts.push(JSON.parse(options.body));return held.promise;}
  reads++;return response(projection([client(A,'Fictional Alder',{requests:reads>1?[{...request,id:posts[0].requestId,message:posts[0].message,status:'being_handled'}]:[]})]));
 };
 const root=await mount(FamilyPortal,{fetcher});
 try{
  await change(root.root.findAllByType('textarea')[0],'Fictional request awaiting confirmation');
  let pending;await act(async()=>{pending=root.root.findAllByType('form').find(n=>n.findAllByType('textarea').length).props.onSubmit({preventDefault(){}});});
  await act(async()=>{held.reject(Error('Lost confirmation'));await pending;});
  const refresh=root.root.findAllByType('button').find(n=>/Refresh/.test(text(n)));
  await act(async()=>refresh.props.onClick());
  assert.match(view(root),/being_handled|Request found in current status/);
  assert.equal(root.root.findAllByType('textarea')[0].props.value,'');
  assert.equal(root.root.findAllByType('select').find(n=>n.props.value===A).props.disabled,false);
  assert.equal(posts.length,1,'observed request is not blindly sent again');
 }finally{await dispose(root);}
});

test('late inbox refresh for former actor cannot restore old request after actor switch',async()=>{
 const stale=deferred();let reads=0;
 const fetcher=async()=>{reads++;if(reads===2)return stale.promise;return response({schema:1,items:reads===1?[{...request,clientId:A,ownerId:null,version:1}]:[],hasMore:false});};
 const root=await mount(FamilyInbox,{actor:ACTOR,role:'manager',active:true,fetcher});
 try{
  assert.match(view(root),/Please arrange a fictional visit/);
  await act(async()=>button(root,'Refresh family inbox').props.onClick());
  assert.doesNotMatch(view(root),/Please arrange a fictional visit/);
  await act(async()=>root.update(React.createElement(FamilyInbox,{actor:B,role:'manager',active:true,fetcher})));
  await act(async()=>stale.resolve(response({schema:1,items:[{...request,clientId:A,ownerId:null,version:1}],hasMore:false})));
  assert.equal(reads,3);assert.doesNotMatch(view(root),/Please arrange a fictional visit/);
 }finally{await dispose(root);}
});

test('family and manager load more append by identity and reload resets pages',async()=>{
 const familyPaths=[];let first=true;
 const familyFetcher=async path=>{familyPaths.push(path);if(path.includes('offset=50'))return response(projection([client(A,'Alder',{visits:[visit,{...visit,id:'later-visit',service:'Later fictional visit'}],hasMoreVisits:false})]));return response(projection([client(A,'Alder',{visits:[visit],hasMoreVisits:first})]));};
 const family=await mount(FamilyPortal,{fetcher:familyFetcher});
 try{
  await act(async()=>button(family,'Load more family information').props.onClick());
  assert.equal(familyPaths[1],'/api/family/portal?offset=50');assert.equal(view(family).split('Later fictional visit').length,2);assert.equal(view(family).split('Fictional companionship').length,2);
  assert.equal(button(family,'Load more family information'),undefined);
  first=false;await act(async()=>button(family,'Refresh information').props.onClick());
  assert.doesNotMatch(view(family),/Later fictional visit/);
 }finally{await dispose(family);}
 const paths=[],item={...request,clientId:A,ownerId:null,version:1};
 const inboxFetcher=async path=>{paths.push(path);return response(path.includes('offset=50')?{schema:1,items:[item,{...item,id:'later-request',message:'Later fictional request'}],hasMore:false}:{schema:1,items:[item],hasMore:true});};
 const inbox=await mount(FamilyInbox,{actor:ACTOR,role:'manager',active:true,fetcher:inboxFetcher});
 try{
  await act(async()=>button(inbox,'Load more family requests').props.onClick());
  assert.equal(paths[1],'/api/admin/operations?family=1&offset=50');assert.equal(view(inbox).split('Please arrange a fictional visit').length,2);
  assert.match(view(inbox),/Later fictional request/);assert.equal(button(inbox,'Load more family requests'),undefined);
  await act(async()=>button(inbox,'Refresh family inbox').props.onClick());assert.doesNotMatch(view(inbox),/Later fictional request/);
 }finally{await dispose(inbox);}
});

test('late pagination responses cannot overwrite refreshed or switched views',async()=>{
 const familyHeld=deferred();let familyReads=0;
 const familyFetcher=async path=>{familyReads++;return path.includes('offset=50')?familyHeld.promise:response(projection([client(A,'Alder',{hasMoreVisits:true}) ,client(B,'Birch')]));};
 const family=await mount(FamilyPortal,{fetcher:familyFetcher});
 try{
  let pending;await act(async()=>{pending=button(family,'Load more family information').props.onClick();});
  await change(family.root.findAllByType('select').find(n=>n.props.value===A),B);
  await act(async()=>{familyHeld.resolve(response(projection([client(A,'Alder',{visits:[visit],hasMoreVisits:false}),client(B,'Birch')])));await pending;});
  assert.doesNotMatch(view(family),/Fictional companionship/);
  await change(family.root.findAllByType('select').find(n=>n.props.value===B),A);
  assert.doesNotMatch(view(family),/Fictional companionship/);
 }finally{await dispose(family);}
 const held=deferred();let calls=0;
 const inboxFetcher=async path=>{calls++;return path.includes('offset=50')?held.promise:response({schema:1,items:[],hasMore:true});};
 const inbox=await mount(FamilyInbox,{actor:ACTOR,role:'manager',active:true,fetcher:inboxFetcher});
 try{
  let pending;await act(async()=>{pending=button(inbox,'Load more family requests').props.onClick();});
  await act(async()=>button(inbox,'Refresh family inbox').props.onClick());
  await act(async()=>{held.resolve(response({schema:1,items:[{...request,clientId:A,ownerId:null,version:1}],hasMore:false}));await pending;});
  assert.doesNotMatch(view(inbox),/Please arrange a fictional visit/);
 }finally{await dispose(inbox);}
});

 test('manager inbox claim and resolve render confirmed statuses and send versioned commands',async()=>{
 let item={...request,clientId:A,ownerId:null,version:1},posts=[];
 const fetcher=async(path,options)=>{
  assert.equal(path,'/api/admin/operations?family=1');assert.equal(options.credentials,'same-origin');
  assert.equal(options.headers['x-ech-schedule-actor'],ACTOR);
  if(options.method==='POST'){
   const body=JSON.parse(options.body);posts.push(body);
   if(body.action==='claim')item={...item,status:'being_handled',ownerId:ACTOR,version:2};
   if(body.action==='resolve')item={...item,status:'resolved',resolution:body.resolution,version:3};
  }
  return response({schema:1,items:[item],hasMore:false});
 };
 const root=await mount(FamilyInbox,{actor:ACTOR,role:'manager',active:true,fetcher});
 try{
  assert.match(view(root),/received/);assert.ok(button(root,'Claim'));
  await act(async()=>button(root,'Claim').props.onClick());
  assert.equal(posts[0].expectedVersion,1);assert.match(posts[0].operationId,/^[0-9a-f-]{36}$/);
  assert.match(view(root),/being_handled/);assert.equal(button(root,'Claim'),undefined);
  const resolution=root.root.findAllByType('textarea').find(n=>n.props.maxLength===1000);assert.ok(resolution);
  await change(resolution,'Fictional resolution');
  await act(async()=>button(root,'Resolve').props.onClick());
  assert.equal(posts[1].expectedVersion,2);assert.equal(posts[1].resolution,'Fictional resolution');
  assert.match(view(root),/resolved|Fictional resolution/);assert.equal(button(root,'Resolve'),undefined);
 }finally{await dispose(root);}
});
