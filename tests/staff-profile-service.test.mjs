import test from 'node:test';import assert from 'node:assert/strict';
import {readStaffProfile,readStaffProfilePending,changeStaffProfile} from '../lib/admin/staff-profile-service.js';
const id='11111111-1111-4111-8111-111111111111';const manager={member:{active:true,application_admin:true},config:{base:'https://example.test',key:'fixture'},token:'fixture'};
const staff={...manager,member:{active:true,user_id:id,operational_role:'staff'}};
test('normal save uses current storage version and confirmed readback',async()=>{
 let state={storageVersion:1,profile:{id,name:'Test',revision:1,availability:'Weekdays'}};const calls=[];
 const fetcher=async(url,options)=>{const body=JSON.parse(options.body);calls.push(body);if(url.endsWith('_write')){state={storageVersion:2,profile:{...state.profile,...body.p_changes,revision:2}};return Response.json({storageVersion:2,status:'saved'});}return Response.json(state);};
 const result=await changeStaffProfile(manager,{action:'save',id,expectedRevision:1,changes:{availability:'Monday'}},fetcher);
 assert.equal(result.profile.availability,'Monday');assert.equal(calls[1].p_action,'admin_saved');assert.equal(calls[1].p_expected_version,1);
});
test('staff submits all sections once without management fields in readback',async()=>{
 const state={storageVersion:3,profile:{id,name:'Test',revision:2,payGrade:'PRIVATE',hourlyRate:'SECRET',performance:'PRIVATE'}};let write;
 const fetcher=async(url,options)=>{if(url.endsWith('_write')){write=JSON.parse(options.body);return Response.json({storageVersion:4,status:'pending_review'});}return Response.json(state);};
 const result=await changeStaffProfile(staff,{action:'save',id,expectedRevision:2,changes:{availability:'Tuesday',credentials:[{id:'first-aid',name:'First aid',expiresOn:null}]}},fetcher);
 assert.equal(result.status,'pending_review');assert.equal(write.p_action,'submitted');assert.equal(write.p_changes.credentials.length,1);
 const view=await readStaffProfile(staff,id,fetcher);assert.equal(view.profile.management,undefined);assert.doesNotMatch(JSON.stringify(view),/PRIVATE|SECRET/);
});
test('management resolves a pending profile before verifying saved credentials',async()=>{
 let writes=0;const fetcher=async url=>{if(url.endsWith('_write'))writes++;return Response.json({storageVersion:2,profile:{id,revision:1},pending:{id:'33333333-3333-4333-8333-333333333333'}});};
 await assert.rejects(changeStaffProfile(manager,{action:'verify',id,credentialId:'first-aid'},fetcher),/Resolve the pending profile/);assert.equal(writes,0);
});
test('pending discovery uses the scoped read and sends only a boolean to management',async()=>{
 const snapshot={storageVersion:2,profile:{id,revision:1,payGrade:'PRIVATE'},pending:{id:'33333333-3333-4333-8333-333333333333',changes:{availability:'PRIVATE'}}};
 let state=snapshot,calls=0;
 const fetcher=async(url,options)=>{calls++;assert.match(url,/ech_staff_profile_store_read$/);assert.deepEqual(JSON.parse(options.body),{p_staff:id});return Response.json(state);};
 await assert.rejects(readStaffProfilePending(staff,id,fetcher),/Only management/);assert.equal(calls,0);
 assert.deepEqual(await readStaffProfilePending(manager,id,fetcher),{schema:1,pending:true});
 state={...snapshot,pending:null};
 assert.deepEqual(await readStaffProfilePending(manager,id,fetcher),{schema:1,pending:false});
 state=null;assert.deepEqual(await readStaffProfilePending(manager,id,fetcher),{schema:1,pending:false});
 state={...snapshot,pending:undefined};
 await assert.rejects(readStaffProfilePending(manager,id,fetcher),/could not be confirmed/);
});
test('pending discovery propagates current scope denial instead of reporting no pending',async()=>{
 const delegated={...manager,member:{active:true,operational_role:'manager',delegated_user_admin:true}};
 const fetcher=async(url,options)=>{
  assert.match(url,/ech_staff_profile_store_read$/);assert.deepEqual(JSON.parse(options.body),{p_staff:id});
  return Response.json({code:'PT403',message:'forbidden'},{status:403});
 };
 await assert.rejects(readStaffProfilePending(delegated,id,fetcher),{status:403});
});
test('decline verifies the scoped manager receipt and does not disclose conflicts to staff',async()=>{
 const submissionId='33333333-3333-4333-8333-333333333333',visitId='44444444-4444-4444-8444-444444444444';
 let state={storageVersion:2,profile:{id,name:'Fictional staff',revision:1},pending:{id:submissionId,submittedAt:'2027-01-01',changes:{vacationStart:'2027-01-02'},conflicts:[{visitId,status:'Confirmed',start:'2027-01-02T18:00:00.000Z'}]}};const calls=[];
 const fetcher=async(url,options)=>{const body=JSON.parse(options.body);calls.push({url,body});if(url.endsWith('_decline')){state={...state,storageVersion:3,pending:null};return Response.json({status:'declined',storageVersion:3,submissionId});}return Response.json(state);};
 assert.equal((await readStaffProfile(manager,id,fetcher)).pending.conflicts[0].visitId,visitId);
 assert.equal((await readStaffProfile(staff,id,fetcher)).pending.conflicts,undefined);
 await assert.rejects(changeStaffProfile(staff,{action:'decline',id,submissionId},fetcher),{status:403});
 const result=await changeStaffProfile(manager,{action:'decline',id,submissionId},fetcher);
 assert.equal(result.status,'declined');assert.equal(result.profile.revision,1);assert.equal(result.pending,null);
 assert.deepEqual(calls.find(call=>call.url.endsWith('_decline')).body,{p_staff:id,p_expected_version:2,p_submission:submissionId});
});
