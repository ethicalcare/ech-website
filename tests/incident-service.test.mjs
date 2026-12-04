import test from 'node:test';
import assert from 'node:assert/strict';
import {incidentService} from '../lib/admin/incident-service.js';
const actor='10000000-0000-4000-8000-000000000001',visit='20000000-0000-4000-8000-000000000001',id='30000000-0000-4000-8000-000000000001',operation='40000000-0000-4000-8000-000000000001';
const current=role=>({member:{user_id:actor,operational_role:role,revision:1,active:true},principal:{id:actor,operationalRole:role},config:{base:'https://fictional.supabase.co',key:'fictional-public-key'},token:'fictional-token'});
const env={ECH_INCIDENTS_ENABLED:'true',ECH_HOSTED_OPERATIONS_READS:'true',ECH_HOSTED_OPERATIONS_WRITES:'true'};
const request=(role,query='incidents=1',method='GET')=>new Request('https://example.invalid/api/admin/operations?'+query,{method,headers:{'x-ech-schedule-actor':actor,'x-ech-schedule-role':role}});
test('incident adapter defaults off and never makes a provider request',async()=>{
 let called=false;const upstream=()=>{called=true;throw Error('unexpected');};
 await assert.rejects(incidentService(current('manager'),request('manager'),null,{},upstream),e=>e.status===404);
 assert.equal(called,false);
});
test('manager inbox uses current role, membership and bearer session without family transport',async()=>{
 const upstream=async(url,options)=>{
  assert.equal(url,'https://fictional.supabase.co/rest/v1/rpc/ech_incident_command');
  assert.equal(options.redirect,'manual');assert.equal(options.headers.Authorization,'Bearer fictional-token');
  assert.deepEqual(JSON.parse(options.body),{p_action:'inbox',p_payload:{},p_role:'manager',p_membership_revision:1});
  return Response.json({schema:1,items:[{id,visitId:visit,clientId:id,reporterId:actor,eventAt:'2026-12-03T12:00:00.000Z',description:'Fictional concern',immediateAction:'Called ECH',status:'open',version:1,createdAt:'2026-12-03T12:01:00Z',events:[]}]});
 };
 const result=await incidentService(current('manager'),request('manager'),null,env,upstream);
 assert.equal(result.items.length,1);
 await assert.rejects(incidentService(current('staff'),request('staff'),null,env,upstream),e=>e.status===403);
});
test('file binds exact ID, role and action and rejects forged result',async()=>{
 const body={action:'file',visitId:visit,id,operationId:operation,expectedVersion:0,eventAt:'2026-12-03T12:00:00.000Z',description:'Fictional concern',immediateAction:'Called ECH'};
 const upstream=async(url,options)=>{assert.equal(JSON.parse(options.body).p_payload.id,id);return Response.json({schema:1,id,operationId:operation,status:'open',version:1});};
 assert.equal((await incidentService(current('staff'),request('staff','incidents=1','POST'),body,env,upstream)).id,id);
 await assert.rejects(incidentService(current('manager'),request('manager','incidents=1','POST'),body,env,upstream),e=>e.status===400);
 await assert.rejects(incidentService(current('staff'),request('staff','incidents=1','POST'),body,env,async()=>Response.json({schema:1,id:visit,operationId:operation,status:'open',version:1})),e=>e.status===503);
});
