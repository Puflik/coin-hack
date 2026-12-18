import test from 'node:test';
import assert from 'node:assert/strict';
import { revisionOf } from '../scripts/agents/analysis.mjs';
import { assessVenues } from '../scripts/agents/venue-evidence.mjs';

// Synthetic server pair and independent program histories, never loaded by the app.
const hash=i=>'0x'+String(i).padStart(64,'0');
function fixture({overlap=false,same=false,other=false,paid=false}={}) {
  const block={block:42,blockHash:hash(42)};
  const binding={uid:'101',binding_id:'v1'};
  const log={...block,balanced:true,payments:[]};
  const view={...block,me:{address:'owner',memberId:'member'},programs:[]};
  const reviews=[];
  const claims=[0,1].map(i=>{
    const address=other && i?'other':'owner',program=same?0:i;
    const c={id:'claim'+i,topic:'reward',source:'telegram',text:'Две площадки',address,program,status:'in_review'};
    const a=10000+(overlap?1800:3600)*i;
    const r={address,member:'member',key:'report:'+program+':member',program,expected:6,role:1,signature:'signed',
      intervals:[[a,a+3600]],seconds:3600,status:paid?'paid':'pending'};
    const p={id:i,key:'event'+i,title:'Зал '+i,budget:12,left:paid?6:12,open:true,sessions:[{start:a,end:a+3600}]};
    view.programs.push(p);
    const published={status:'matched',reserved:p.budget};
    const facts={block:42,expected:6,flags:[],budget:{available:p.left,reconciled:true,publication:published},
      attendance:{signed_intervals:true},payments:{confirmed:paid}};
    const proofs=[];
    if (paid) {
      r.tx=hash(i+1);
      r.amount=6;
      const row={tx:r.tx,member:r.member,amount:6,program,seconds:3600};
      log.payments.push(row);
      proofs.push({...row});
    }
    reviews.push({published,facts,proofs});
    return {c,r,revision:revisionOf(c,r)};
  });
  const pair={id:'pair',...binding,version:1,revoked:false,address:'owner',
    claims:claims.map(({c,revision})=>({id:c.id,program:c.program,revision}))};
  const sources={claim:async id=>claims.find(x=>x.c.id===id),binding:async()=>binding,
    readPair:async()=>pair,snapshot:async()=>view,rewards:async()=>log,review:async x=>reviews[x.c.program]};
  const run=(inputs=claims)=>assessVenues({claims:inputs,facts:{...binding},sources});
  return {claims,pair,log,view,reviews,sources,run,binding};
}

test('D16: an injected 2 PSH balance is not a real 4 PSH shortfall',async()=>{
  const x=fixture();
  x.view.programs[0].left=2;
  x.reviews[0].facts.budget.available=2;
  const out=await x.run([x.claims[0]]);
  assert.equal(out.status,'ask_venue');
  assert.deepEqual(out.options,[{id:1,title:'Зал 1'}]);
  assert.ok(out.reasons.includes('budget_conflict'));
  assert.ok(!out.programs[0].action);
});
test('synthetic: verified programs can both be unpaid',async()=>{
  const out=await fixture().run();
  assert.equal(out.status,'verified');
  assert.deepEqual(out.programs.map(p=>p.paid),[false,false]);
});
test('synthetic: two independently proven payments form a single assessment',async()=>{
  const out=await fixture({paid:true}).run();
  assert.equal(out.status,'verified');
  assert.deepEqual(out.programs.map(p=>p.tx),[hash(1),hash(2)]);
});
test('synthetic: a real deficit cannot borrow the second reserve',async()=>{
  const x=fixture();
  const prior={member:'earlier',program:0,seconds:6000,amount:10,tx:hash(9)};
  x.log.payments.push(prior);
  x.reviews[0].proofs.push({...prior});
  x.view.programs[0].left=x.reviews[0].facts.budget.available=2;
  x.reviews[0].facts.flags=['budget_shortfall'];
  const out=await x.run();
  assert.equal(out.status,'funding_required');
  assert.equal(out.programs[0].action.missing,4);
  assert.equal(out.programs[0].action.kind,'request_funding_review');
  assert.equal(out.programs[1].left,12);
  assert.equal(x.log.payments.length,1);
});
test('synthetic: closed program requires the actual return event',async()=>{
  const x=fixture({paid:true}),p=x.view.programs[0];
  p.open=false;
  p.left=x.reviews[0].facts.budget.available=0;
  assert.equal((await x.run()).status,'need_evidence');
  x.reviews[0].returned={block:42,blockHash:hash(42),program:0,tx:hash(4),amount:5};
  assert.equal((await x.run()).status,'conflict');
  x.reviews[0].returned.amount=6;
  assert.equal((await x.run()).status,'verified');
});
for (const [name,args,status,change] of [
  ['two zones',{same:true},'conflict'],
  ['one event listed twice',{},'conflict',x=>x.view.programs[1].key=x.view.programs[0].key],
  ['someone else',{other:true},'conflict'],
  ['overlapping shifts',{overlap:true},'conflict'],
  ['no stored link',{},'need_evidence',x=>delete x.sources.readPair],
  ['withdrawn selection',{},'conflict',x=>x.pair.revoked=true],
  ['new Telegram binding',{},'conflict',x=>x.binding.binding_id='v2'],
  ['replaced report',{},'conflict',x=>x.claims[0].r.signature='updated'],
  ['old pair revision',{},'conflict',x=>x.pair.claims[0].revision='old'],
  ['publication pending',{},'need_evidence',x=>x.reviews[1].published.status='pending'],
  ['ledger gap',{paid:true},'need_evidence',x=>x.log.payments.pop()],
  ['receipt mismatch',{paid:true},'conflict',x=>x.log.payments[0].amount++],
  ['repeated payment',{paid:true},'conflict',x=>x.log.payments.push(x.log.payments[0])],
  ['unbalanced audit',{},'conflict',x=>x.log.balanced=false],
  ['different block hash',{},'need_evidence',x=>x.view.blockHash=hash(100)],
  ['chain moves between reads',{},'need_evidence',x=>{
    let n=0;
    x.sources.rewards=async()=>({...x.log,block:42+n++});
  }],
  ['unlinked during check',{},'need_evidence',x=>{
    let n=0;
    x.sources.binding=async()=>n++?null:x.binding;
  }],
]) test('synthetic: '+name,async()=>{
  const x=fixture(args);
  change?.(x);
  assert.equal((await x.run()).status,status);
});
test('duplicate complaint is not a second venue',async()=>{
  const x=fixture();
  assert.equal((await x.run([x.claims[0],x.claims[0]])).status,'conflict');
});
