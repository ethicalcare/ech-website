import test from 'node:test';
import assert from 'node:assert/strict';
import {submitWorkedHours,decideWorkedHours,submitCorrection,summarizeHours} from '../lib/admin/payroll-hours-ledger.js';
const id=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const staff={id:id(1),role:'staff'},manager={id:id(2),role:'manager'};
const started='2026-11-20T08:00:00.000Z',ended='2026-11-20T09:30:00.000Z';
const submission={id:id(3),visitId:id(4),staffId:staff.id,operationId:id(5),expectedVersion:0,
 actualStart:started,actualEnd:ended,unpaidBreakMinutes:10,submittedAt:'2026-11-20T10:00:00.000Z'};
const decision={operationId:id(6),expectedVersion:1,decision:'approve',approvedPayableMinutes:75,
 decidedAt:'2026-11-20T11:00:00.000Z'};
const report=entries=>summarizeHours(manager,entries,{timeZone:'America/Vancouver'});
test('staff submission and manager decision keep worked and payable distinct, never synthesize billed or wages',()=>{
 const pending=submitWorkedHours(staff,submission);
 assert.equal(report([pending]).daily[0].workedMinutes,90);
 assert.equal(report([pending]).daily[0].approvedPayableMinutes,0);
 const approved=decideWorkedHours(manager,pending,decision);
 assert.equal(pending.versions[0].status,'submitted');
 assert.equal(approved.versions[0].status,'approved');
 assert.deepEqual(report([approved]).daily[0],{staffId:staff.id,date:'2026-11-20',workedMinutes:90,
  approvedPayableMinutes:75,billedMinutes:null,exceptions:[]});
 assert.equal(report([approved]).amountOwed,null);
 assert.equal(report([approved]).amountStatus,'confirmed_ech_pay_rules_missing');
 const withBilling=summarizeHours(manager,[approved],{timeZone:'America/Vancouver',billed:[{id:id(20),staffId:staff.id,date:'2026-11-20',minutes:100}]});
 assert.equal(withBilling.daily[0].billedMinutes,100);
 assert.equal(withBilling.weekly[0].approvedPayableMinutes,75);
 assert.equal(withBilling.monthly[0].workedMinutes,90);
});
test('return requires reason; correction of approved version is separate and never rewrites original',()=>{
 const first=submitWorkedHours(staff,submission);
 assert.throws(()=>decideWorkedHours(manager,first,{...decision,decision:'return',approvedPayableMinutes:undefined}),{code:'reason_required'});
 const returned=decideWorkedHours(manager,first,{operationId:id(7),expectedVersion:1,decision:'return',reason:'Check break',decidedAt:decision.decidedAt});
 const revised=submitWorkedHours(staff,{...submission,operationId:id(8),expectedVersion:1,reason:'Break was shorter',unpaidBreakMinutes:5,submittedAt:'2026-11-20T12:00:00.000Z'},returned);
 assert.equal(revised.versions.length,2);
 assert.equal(returned.versions.length,1);
 assert.throws(()=>decideWorkedHours(staff,revised,{...decision,expectedVersion:2}),{code:'forbidden'});
 assert.throws(()=>decideWorkedHours(manager,revised,decision),{code:'stale_version'});
 const approved=decideWorkedHours(manager,first,decision);
 assert.throws(()=>submitWorkedHours(staff,{...submission,operationId:id(9),expectedVersion:1,reason:'More time'},approved),{code:'correction_required'});
 const correction=submitCorrection(staff,approved,{...submission,id:id(10),originalId:approved.id,operationId:id(11),reason:'Omitted hour',submittedAt:'2026-11-20T12:00:00.000Z'});
 assert.deepEqual(correction.correctionOf,{id:approved.id,version:1});
 assert.equal(approved.versions[0].status,'approved');
 assert.equal(correction.versions[0].status,'submitted');
 assert.deepEqual(report([approved,correction]).daily.map(x=>x.workedMinutes),[90]);
 assert.match(report([approved,correction]).daily[0].exceptions[0],/correction_reconciliation_required/);
 assert.throws(()=>report([correction]),{code:'correction_reconciliation_required'});
 assert.throws(()=>decideWorkedHours(manager,first,{...decision,operationId:id(5)}),{code:'duplicate_operation'});
});
test('overnight local-day and DST transitions split worked minutes without guessing payable allocation',()=>{
 const overnight=submitWorkedHours(staff,{...submission,actualStart:'2026-11-01T06:30:00.000Z',
  actualEnd:'2026-11-01T09:30:00.000Z',submittedAt:'2026-11-01T10:00:00.000Z',unpaidBreakMinutes:0});
 const approved=decideWorkedHours(manager,overnight,{...decision,approvedPayableMinutes:180,decidedAt:'2026-11-01T11:00:00.000Z'});
 const daily=report([approved]).daily;
 assert.deepEqual(daily.map(x=>[x.date,x.workedMinutes,x.approvedPayableMinutes]),[['2026-10-31',30,null],['2026-11-01',150,null]]);
 assert.ok(report([approved]).weekly.every(row=>row.approvedPayableMinutes===null));
 assert.ok(daily.every(x=>x.exceptions[0].startsWith('payable_day_split_unverified')));
 assert.equal(report([approved]).weekly.reduce((sum,row)=>sum+row.workedMinutes,0),180);
 const later=submitWorkedHours(staff,{...submission,id:id(30),visitId:id(31),operationId:id(32),
  actualStart:'2026-11-01T12:00:00.000Z',actualEnd:'2026-11-01T13:00:00.000Z',
  submittedAt:'2026-11-01T14:00:00.000Z',unpaidBreakMinutes:0});
 const laterApproved=decideWorkedHours(manager,later,{...decision,operationId:id(33),approvedPayableMinutes:60,
  decidedAt:'2026-11-01T15:00:00.000Z'});
 for(const ordered of [[approved,laterApproved],[laterApproved,approved]]){
  assert.equal(report(ordered).daily.find(row=>row.date==='2026-11-01').approvedPayableMinutes,null);
  assert.equal(report(ordered).weekly.find(row=>row.periodStart==='2026-10-26').approvedPayableMinutes,null);
 }
});
test('rejects fabricated durations, untrusted roles, stale decisions, duplicates and invalid billing evidence',()=>{
 assert.throws(()=>submitWorkedHours(manager,submission),{code:'forbidden'});
 assert.throws(()=>submitWorkedHours(staff,{...submission,actualEnd:'2026-11-20T09:30:30.000Z'}),{code:'invalid_interval'});
 assert.throws(()=>submitWorkedHours(staff,{...submission,submittedAt:'2099-11-20T10:00:00.000Z'}),{code:'future_work'});
 const pending=submitWorkedHours(staff,submission);
 assert.throws(()=>decideWorkedHours(manager,pending,{...decision,approvedPayableMinutes:90}),{code:'payable_unverified'});
 assert.throws(()=>decideWorkedHours(manager,pending,{...decision,decidedAt:'2099-11-20T11:00:00.000Z'}),{code:'invalid_decision_time'});
 assert.throws(()=>report([pending,pending]),{code:'duplicate_record'});
 assert.throws(()=>summarizeHours(staff,[pending],{timeZone:'UTC'}),{code:'forbidden'});
 assert.throws(()=>summarizeHours(manager,[pending],{timeZone:'Not/AZone'}),{code:'invalid_time_zone'});
 assert.throws(()=>summarizeHours(manager,[pending],{timeZone:'UTC',billed:[{id:id(20),staffId:staff.id,date:'bad',minutes:10}]}),{code:'invalid_billing_evidence'});
 assert.throws(()=>summarizeHours(manager,[pending],{timeZone:'UTC',billed:[{id:id(20),staffId:staff.id,date:'2026-02-31',minutes:10}]}),{code:'invalid_billing_evidence'});
});
