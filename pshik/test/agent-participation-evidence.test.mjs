import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { revisionOf } from '../scripts/agents/analysis.mjs';
import { assessParticipation } from '../scripts/agents/participation-evidence.mjs';

const cases=JSON.parse(await readFile(new URL('../../tests/fixtures/disputes-v1.json',import.meta.url)));
// Test-only records. Neither a badge log nor an appointment exists in the fixtures.
function fixture(subject='duration') {
  const role=subject==='role',s=cases.find(x=>x.id===(role?'D13':'D12'));
  const c={id:'case',address:'wallet',program:0,text:s.text,source:'telegram',topic:'reward',status:'in_review'};
  const a=1704103200, b=a+60*s.minutes, end=a+7200;
  const r={member:'m',address:c.address,program:0,key:'report:0:m',role:1,intervals:[[a,b]],signature:'sig',
    perSession:[b-a],seconds:b-a,amount:s.amount,expected:s.amount,status:'paid',tx:'tx'};
  const revision=revisionOf(c,r);
  const facts={block:41,expected:s.amount,flags:[],roles:{rate:s.rate,registration:{status:'consistent'}},
    payments:{confirmed:true},budget:{reconciled:true,publication:{status:'matched'}}};
  const program={id:0,key:'event',rate:[0,s.rate,8],seats:[0,1,1],sessions:[{start:a,end:b}],dayCap:7200};
  const current={c,r,revision,program,facts,other:[],rates:[s.rate,8]};
  const row={report_id:c.id,revision,member:'m',program:0,event:'event',version:1,revoked:false,replacedBy:null};
  const marks={...row,origin:'gate',id:'visit',intervals:[[a,role?b:end]],role:1};
  const appointment={...row,origin:'roster',id:'shift',role:1,rate:s.rate,valid:[a,b],authority:'organizer'};
  const log=record=>({records:[record],coverage:[a,end],complete:true});
  const visits=log(marks),roles=log(appointment);
  const sources={read:async()=>current,readAttendance:async()=>visits,readAssignment:async()=>roles};
  const claim={c,r,revision,intervals:role?undefined:[[a,end]]};
  const run=()=>assessParticipation({subject,claim,sources,facts});
  return {run,a,b,end,claim,current,program,facts,visits,roles,marks,appointment,sources};
}
for (const topic of ['duration','role']) {
  test(topic+' cannot use claim JSON or registration as independent evidence',async()=>{
    const x=fixture(topic);
    Object.assign(x.claim,{verified:true,attendance:x.visits,assignment:x.roles});
    delete x.sources.readAttendance;
    const out=await x.run();
    assert.equal(out.status,'need_evidence');
    assert.equal(out.paid,5);
  });
  test('synthetic complete '+topic+' history explains the receipt',async()=>{
    const out=await fixture(topic).run();
    assert.equal(out.status,'explained');
    assert.equal(out.breakdown.outside,topic==='duration'?3600:0);
    assert.equal(out.expected,5);
    assert.equal(out.refs.length,topic==='duration'?2:3);
  });
}
for (const [name,subject,status,change] of [
  ['no exit','duration','need_evidence',x=>x.marks.intervals=[[x.a,null]]],
  ['missing period','duration','need_evidence',x=>x.visits.coverage[1]=x.b],
  ['empty log','duration','need_evidence',x=>x.visits.records=[]],
  ['partial log','duration','need_evidence',x=>x.visits.complete=false],
  ['other member','duration','conflict',x=>x.marks.member='n'],
  ['ambiguous visits','duration','conflict',x=>x.visits.records.push({...x.marks,id:'two'})],
  ['unrelated event','duration','conflict',x=>x.marks.event='other'],
  ['replaced','duration','need_evidence',x=>x.marks.replacedBy='new'],
  ['missing disputed period','duration','need_evidence',x=>delete x.claim.intervals],
  ['overlapping shifts','duration','conflict',x=>x.marks.intervals.push([x.a,x.b])],
  ['other payout','duration','conflict',x=>x.current.other.push([x.b-60,x.end])],
  ['time mismatch','duration','conflict',x=>x.marks.intervals[0][0]+=60],
  ['registration only','role','need_evidence',x=>delete x.sources.readAssignment],
  ['appointment revoked','role','need_evidence',x=>x.appointment.revoked=true],
  ['appointment starts too late','role','conflict',x=>x.appointment.valid[0]+=60],
  ['role mismatch','role','conflict',x=>x.marks.role=2],
  ['unpublished rate','role','need_evidence',x=>x.current.rates=[]],
  ['rate mismatch','role','need_evidence',x=>x.appointment.rate=11],
  ['missing receipt','role','need_evidence',x=>x.facts.payments.confirmed=false],
  ['old revision','duration','conflict',x=>x.claim.revision='old'],
  ['correction during read','duration','need_evidence',x=>{
    x.sources.readAttendance=async()=>{x.marks.version++;return x.visits;};
  }],
]) test('synthetic: '+name,async()=>{
  const x=fixture(subject);
  change(x);
  assert.equal((await x.run()).status,status);
});
for (const subject of ['duration','role']) test('synthetic: real '+subject+' shortfall requires correction',async()=>{
  const x=fixture(subject);
  if (subject==='duration') x.program.sessions[0].end=x.end;
  else {
    x.marks.role=x.appointment.role=2;
    x.appointment.rate=8;
  }
  const out=await x.run();
  assert.equal(out.status,'correction_required');
  assert.equal(out.expected,10);
  assert.equal(out.paid,5);
});
