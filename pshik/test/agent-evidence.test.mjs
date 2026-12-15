import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnose } from '../scripts/agents/evidence.mjs';

function data() {
  const receipt = {id:'one', amount:8, seconds:7200};
  return {block:5, balanced:true, subject:'missing',
    program:{role:1,rate:5,open:true,left:2,paid:true,calculated:10},
    record:{role:1,status:'paid',seconds:7200,sessions:[7200],validTime:true,receipt,expected:10},
    ledger:[receipt],receipts:[{...receipt,basisMatches:true}]};
}

test('amount signal is withheld for conflicting sources and ambiguous rows',()=>{
  const input=data();
  assert.equal(diagnose(input).expectedMinusRecorded,2);
  for (const change of [
    d=>d.balanced=false, d=>d.record.sessions=[60], d=>d.program.role=2, d=>d.program.rate=0,
    d=>d.receipts[0].basisMatches=false, d=>d.ledger[0].id='', d=>d.receipts[0].seconds=30,
    d=>d.ledger.push(d.ledger[0]), d=>d.program.calculated=5, d=>d.ledger[0].amount=NaN,
  ]) {
    const d=data();
    change(d);
    const result=diagnose(d);
    assert.ok(result.flags.length>1);
    assert.equal(result.expectedMinusRecorded,undefined);
    assert.notEqual(result.next,'verify_adjustment');
  }
});

test('one program never proves two separate claims and never authorizes payment',()=>{
  const d=data();
  d.record.status='pending';
  d.program.paid=false;
  d.record.receipt=null;
  d.receipts=d.ledger=[];
  assert.equal(diagnose(d).budget.shortfall,8);
  d.program.left=10;
  assert.equal(diagnose(d).next,'verify_authorization');
  d.subject='duration';
  assert.equal(diagnose(d).next,'verify_attendance');
  d.subject='amount';
  assert.equal(diagnose(d).next,'verify_assignment');
});

test('wallet credits must match unique reward transactions in both directions',()=>{
  const d=data();
  assert.equal(diagnose(d).payments.credits.status,'unavailable');
  d.credits=[{id:'one',amount:8}];
  assert.deepEqual(diagnose(d).payments.credits,{status:'matched',count:1});
  assert.equal(diagnose(d).expectedMinusRecorded,2);
  for (const credits of [[],[{id:'one',amount:9}], [{id:'wrong',amount:8}],
    [...d.credits,...d.credits], [...d.credits,{id:'two',amount:8}]]) {
    const findings=diagnose({...d,credits});
    assert.equal(findings.payments.credits.status,'conflict');
    assert.equal(findings.next,'verify_wallet_credits');
    assert.equal(findings.expectedMinusRecorded,undefined);
  }
  d.record.receipt.amount=10;
  d.ledger.push({id:'two',amount:10,seconds:7200});
  d.receipts=d.ledger.map(r=>({...r,basisMatches:true}));
  d.credits=[{id:'two',amount:10},{id:'one',amount:10}];
  assert.equal(diagnose(d).payments.credits.status,'matched');
  assert.equal(diagnose(d).next,'verify_reversal_or_separate_basis');
});

test('registration histories distinguish missing pages, withdrawal, and contradictory assignments',()=>{
  const d=data();
  const last = {action:'enroll',role:1};
  const prior = {action:'enroll',role:2};
  const exit = {action:'withdraw',role:0};
  for (const [coverage,events,expected] of [
    ['recent',[],'outside_window'], ['from_genesis',[],'conflict'],
    ['recent',[exit,last],'consistent'], ['from_genesis',[exit,last],'conflict'],
    ['from_genesis',[prior,exit,last],'consistent'],['recent',[prior,last],'conflict'],
    ['recent',[last,exit],'conflict'],['recent',[prior],'conflict'],
    ['recent',[{action:'enroll',role:0}],'unavailable'],
  ]) {
    const findings=diagnose({...d,registration:{coverage,events}});
    assert.equal(findings.roles.registration.status,expected);
    if (expected==='conflict') {
      assert.equal(findings.next,'verify_registration');
      assert.equal(findings.expectedMinusRecorded,undefined);
    }
  }
});

test('D12 explains overlapping marks, excluded gaps and cap once, without changing the engine total', async()=>{
  const {explainAttendance} = await import('../scripts/agents/evidence.mjs');
  const visits = [[200,850],[30,250],[10,100]];
  const sessions = [{start:50,end:200},{start:300,end:850},{start:40,end:80}];
  const actual = {paidIntervals:[[40,80,2],[80,200,0],[300,740,1]],total:600};
  assert.deepEqual(explainAttendance(visits,sessions,actual),{
    submitted:960,overlap:120,outside:130,capped:110,credited:600,spans:[[40,200],[300,740]],more:false,
  });
  for (const invalid of [{...actual,total:599},{paidIntervals:[[1,601]],total:600},
    {paidIntervals:[[40,100],[80,200]],total:180},{paidIntervals:[[50,650]],total:600}])
    assert.equal(explainAttendance(visits,sessions,invalid),undefined);
  assert.equal(explainAttendance([[0,1.5]],sessions,actual),undefined);
  assert.equal(explainAttendance(visits,[{}],actual),undefined);
  const split = [[0,20],[30,40],[50,60],[70,80]];
  const many = explainAttendance(split,[{start:0,end:90}],{paidIntervals:split,total:50});
  assert.equal(many.more,true);
  assert.deepEqual(many.spans,split.slice(0,3));
});

test('document requests require one isolated problem and omit ledger identifiers',async()=>{
  const {documentRequest}=await import('../scripts/agents/evidence.mjs');
  const facts=diagnose(data());
  facts.attendance.signed_intervals=true;
  assert.deepEqual(documentRequest(facts),{kind:'adjustment',expected:10,recorded:8});
  assert.equal(documentRequest({...facts,expectedMinusRecorded:3}),undefined);
  assert.equal(documentRequest({...facts,attendance:{}}),undefined);
  assert.equal(documentRequest({...facts,flags:['amount_conflict','projection_conflict']}),undefined);
  facts.flags=['distinct_transactions'];
  const row={id:'hidden',amount:10,seconds:7200};
  facts.payments.rows=[row,row];
  assert.equal(documentRequest(facts),undefined);
  facts.payments.rows[1]={...row,id:'other'};
  assert.deepEqual(documentRequest(facts),{kind:'grounds',count:2,amount:10});
  facts.flags=['budget_shortfall'];
  facts.payments.rows=[];
  facts.budget={available:3,open:true,shortfall:7};
  assert.deepEqual(documentRequest(facts),{kind:'funding',expected:10,available:3});
  facts.budget.open=false;
  assert.equal(documentRequest(facts),undefined);
});
