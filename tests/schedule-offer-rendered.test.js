import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import React from 'react';
import {create,act} from 'react-test-renderer';
const require=createRequire(import.meta.url);
const bundle=await build({entryPoints:[fileURLToPath(new URL('../admin-src/app/shared/SharedScheduleCommands.tsx',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',jsx:'automatic',loader:{'.css':'empty'},plugins:[{name:'external-react',setup(b){b.onResolve({filter:/^react(?:\/.*)?$/},args=>({path:pathToFileURL(require.resolve(args.path)).href,external:true}));}}]});
const {SharedScheduleCommands}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const visit=(status='Open',revision=3,workerId=null)=>({id:id(1),clientId:id(2),workerId,service:'Home support',start:'2099-01-04T20:00:00.000Z',end:'2099-01-04T21:00:00.000Z',status,revision});
const offer=(revision=3)=>({schema:1,visitId:id(1),revision,offer:{id:id(11),workerId:id(4),deadline:'2099-01-04T19:00:00.000Z',status:'pending'}});
async function mount({role='manager',initial=visit(),snapshot={schema:1,visitId:id(1),revision:3,offer:null},transport=async()=>{throw Error('unexpected POST');}}={}){
  const calls=[],changes=[],leaves=[];
  const fetcher=async(url,options)=>{
    calls.push({url,options});
    if(url.includes('?visitOffer=1&')&&options.method==='GET')return Response.json({schema:1,visitId:snapshot.visitId,offer:snapshot.offer&&{...snapshot.offer,visitId:snapshot.visitId}});
    if(url==='/api/admin/operations?visitOffer=1')return transport(JSON.parse(options.body),calls);
    throw Error('unexpected '+url);
  };
  const client={availability:async()=>({schema:1,enabled:true,membershipRevision:7}),reload:async()=>initial,commit:async()=>{throw Error('legacy write must not run');}};
  const props={visit:initial,active:true,role,staff:[{id:id(4),name:'Alex'}],actor:id(9),fetcher,client,onConfirmed:v=>changes.push(v),onScopeFailure:()=>{},onStale:()=>{},onLeaveStateChange:v=>leaves.push(v)};
  let root;await act(async()=>{root=create(React.createElement(SharedScheduleCommands,props));});
  const button=text=>root.root.findAllByType('button').find(b=>b.props.children===text);
  return {root,button,calls,changes,leaves,props};
}
test('manager sends a scoped schema-2 offer with Vancouver deadline, no direct assign',async()=>{
  const ctx=await mount({transport:async request=>{
    assert.deepEqual(Object.keys(request).sort(),['command','membershipRevision','operationId','schema','visitId','visitRevision']);
    assert.deepEqual(request.command,{type:'offer',workerId:id(4),deadline:'2099-01-04T18:00:00.000Z'});
    assert.equal(request.schema,1);assert.equal(request.visitId,id(1));assert.equal(request.visitRevision,3);assert.equal(request.membershipRevision,7);
    throw Error('lost acknowledgement');
  }});
  try{
    assert.equal(ctx.calls[0].url,`/api/admin/operations?visitOffer=1&visitId=${id(1)}&membershipRevision=7`);
    assert.equal(ctx.root.root.findAllByType('option').some(n=>n.props.value==='assign'),false);
    const selects=ctx.root.root.findAllByType('select');
    await act(async()=>selects.find(s=>s.props.id.endsWith('-offer-worker')).props.onChange({target:{value:id(4)}}));
    await act(async()=>ctx.root.root.findAllByType('input').find(i=>i.props.type==='datetime-local'&&i.props.id.endsWith('-offer-deadline')).props.onChange({target:{value:'2099-01-04T11:00'}}));
    await act(async()=>ctx.root.root.findAllByType('form').find(f=>f.props.onSubmit&&f.findAllByType('button').some(b=>b.props.children==='Send offer')).props.onSubmit({preventDefault(){}}));
    assert.ok(ctx.button('Retry exact offer request'));assert.ok(ctx.leaves.at(-1).retained);
    const first=ctx.calls.find(c=>c.options.method==='POST').options.body;
    await act(async()=>ctx.button('Retry exact offer request').props.onClick());
    assert.equal(ctx.calls.filter(c=>c.options.method==='POST').length,2);
    assert.equal(ctx.calls.filter(c=>c.options.method==='POST')[1].options.body,first);
    assert.equal(ctx.button('Keep offer draft and reload'),undefined,'later transport rejection must not permit discard');
  }finally{await act(async()=>ctx.root.unmount());}
});
test('staff pending offer gates legacy confirm and uses accept/decline identity',async()=>{
  const sent=[];const ctx=await mount({role:'staff',initial:visit('Assigned',3,id(4)),snapshot:offer(),transport:async req=>{sent.push(req);throw Error('unknown');}});
  try{
    assert.equal(ctx.root.root.findAllByType('form').length,0);
    assert.ok(ctx.button('Accept offer'));assert.ok(ctx.button('Decline offer'));
    await act(async()=>ctx.button('Decline offer').props.onClick());
    assert.deepEqual(sent[0].command,{type:'decline_offer',offerId:id(11)});
    assert.equal(ctx.button('Accept offer')?.props.disabled,true,'no competing action while request retained');
  }finally{await act(async()=>ctx.root.unmount());}
});
test('expiry action sends the pending offer identity only after its deadline',async()=>{
  const expired={...offer(),offer:{...offer().offer,deadline:'2001-01-01T00:00:00.000Z'}};
  const sent=[];const ctx=await mount({initial:visit('Assigned',3,id(4)),snapshot:expired,transport:async req=>{sent.push(req);throw Error('unknown');}});
  try{
    assert.equal(ctx.button('Expire overdue offer').props.disabled,false);
    await act(async()=>ctx.button('Expire overdue offer').props.onClick());
    assert.deepEqual(sent[0].command,{type:'expire_offer',offerId:id(11)});
    assert.equal(ctx.button('Retry exact offer request')!==undefined,true);
  }finally{await act(async()=>ctx.root.unmount());}
});

test('manager re-offer form replaces a pending offer rather than exposing legacy assignment',async()=>{
  const ctx=await mount({snapshot:offer(),initial:visit('Assigned',3,id(4))});
  try{
    assert.ok(ctx.button('Replace offer'));
    assert.equal(ctx.root.root.findAllByType('option').some(option=>option.props.value==='assign'),false);
    assert.equal(ctx.root.root.findAllByType('option').some(option=>option.props.value==='unassign'),false);
  }finally{await act(async()=>ctx.root.unmount());}
});

test('legacy unoffered assignment remains staff-confirmable; manager cannot expire early',async()=>{
  const pending=await mount({snapshot:offer(),initial:visit('Assigned',3,id(4))});
  try{assert.equal(pending.button('Expire overdue offer').props.disabled,true);}finally{await act(async()=>pending.root.unmount());}
  const legacy=await mount({role:'staff',initial:visit('Assigned',3,id(4))});
  try{assert.ok(legacy.root.root.findAllByType('button').some(b=>b.props.children==='Confirm assignment'));assert.equal(legacy.button('Accept offer'),undefined);}finally{await act(async()=>legacy.root.unmount());}
});
