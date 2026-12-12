// End-to-end decisions. No admin calls after filing. The only settlement
// adapter in this test is a write-counted in-memory ledger.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {integration} from '../pshik/scripts/integration.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
async function load(name, digest) {
  const raw = (await readFile(new URL('./fixtures/'+name+'.json',import.meta.url),'utf8')).replaceAll('\r\n','\n');
  assert.equal(hash(raw),digest);
  return JSON.parse(raw);
}
const plan = await load('autonomy-v2','fd50689fca3b8b30565027b2a4db0c75ab0b7343bc7693e0f9f417377ea1671b');
const samples = await load(plan.base,plan.base_sha256);
assert.deepEqual([...plan.prior_receipt,...plan.below_minimum,...plan.pay_only_with_prior_authorization,
  ...plan.must_stay_open].sort(),samples.map(s=>s.id));

const replies = await load('autonomy-replies-v1','c942481636fb135140797ad814060ff0053ce1f76b2cd9ed4e97382262f3597a');
// Optional additional source. The original snapshots, labels and default
// four runs are unchanged. This simulates the adapter, not EVM validation.
const withLedger = process.argv.includes('--ledger');
const extra = withLedger ? await load('autonomy-ledger-v1','d997cac8a81ccbf04232102fade20f4d865557b9e4d768e2fde0a5c8a7ffc3d6') : [];
async function replay(sample, preauthorized, withReplies) {
  const projection = extra.find(row=>row.id===sample.id);
  const followup = withReplies && replies.find(r=>r.id===sample.id);
  const data = new Map();
  const store = {get:k=>data.get(k),set:(k,v)=>data.set(k,v),del:k=>data.delete(k),
    keys:p=>[...data.keys()].filter(k=>k.startsWith(p)),transaction:fn=>fn(store)};
  const seconds = sample.minutes * 60;
  const tx = index => '0x'+hash(sample.id+':'+index);
  const evidence = 'synthetic-digest';
  const rewards = sample.receipts.map((amount,i)=>({program:0,amount,tx:tx(i),evidence,
    seconds:(sample.receiptMinutes ?? sample.minutes)*60}));
  const paid = sample.recordedPaid ?? rewards.length > 0;
  const report = {key:'report:0:m',program:0,member:'m',address:'student',role:1,signature:'signed',
    intervals:[[0,seconds]],perSession:[seconds],seconds,expected:sample.amount,status:paid?'paid':'pending',
    ...(paid ? {amount:sample.receipts[0] ?? sample.amount,tx:tx(0),evidence} : {})};
  store.set(report.key,report);
  store.set('admin:operator',true);
  const program = {rate:[0,sample.rate],open:true,left:sample.budget ?? 1000,my:{role:1,paid},
    sessions:[{start:0,end:21600}]};
  const prior = preauthorized && plan.confirmed_before_filing.includes(sample.id);
  let attempts = 0;
  const net = {
    snapshot: async()=>({me:{memberId:'m',active:true},rewards,programs:[program]}),
    operator: async(action,{key})=>{
      attempts++;
      assert.ok(prior && (plan.pay_only_with_prior_authorization.includes(sample.id) || followup?.allow_payment_with_prior_authorization));
      assert.equal(action,'settle');
      assert.equal(key,report.key);
      assert.equal(rewards.length,0);
      program.my.paid=true;
      program.left-=sample.amount;
      const receipt={program:0,seconds,amount:sample.amount,tx:tx(0),evidence};
      rewards.push(receipt);
      return Object.assign(report,receipt,{status:'paid'});
    },
  };
  if (projection) {
    report.block=3;
    net.readRewardProof=async()=>{
      if (projection.ledger.length!==1) return;
      const [row]=projection.ledger;
      return {program:0,tx:tx(row.transaction),amount:row.amount,seconds:row.minutes*60,
        evidence,block:3,blockHash:'0x'+hash(sample.id+':block')};
    };
  }
  const env = {PSH_ARBITER_URL:'http://unused.invalid',PSH_ARBITER_AUTO_MAX_PSH:preauthorized?'21':'0'};
  const core = integration({store,net,seed:{programs:[{}]},env});
  if (prior) {
    const issuer=await core.adminCall('operator','confirmReport',{key:report.key,
      authorization:{signature:report.signature,amount:report.expected}});
    assert.equal(issuer.status,'awaiting_approval');
    assert.equal(attempts,0);
  }
  const submit=()=>core.submitReport('student',sample.text,sample.id,'site','reward','',0);
  const {c}=await submit();
  assert.equal((await submit()).created,false);
  const answered=!!followup && c.status==='waiting_member';
  if(answered) {
    assert.equal(attempts,0);
    const input={id:c.id,revision:c.question.revision,text:followup.answer};
    await core.replyToCase('student',input);
    await assert.rejects(core.replyToCase('student',input),{status:409});
  }
  const item=core.get(c.id);
  const shouldPay=preauthorized && (plan.pay_only_with_prior_authorization.includes(sample.id) || followup?.allow_payment_with_prior_authorization);
  const expected=projection?.expected ?? (plan.prior_receipt.includes(sample.id) || followup?.expected_existing_receipt || shouldPay ? 'receipt'
    : plan.below_minimum.includes(sample.id) ? 'minimum' : 'open');
  const actual=item.status==='already_paid'?'receipt':item.status==='resolved'?'minimum':'open';
  assert.equal(attempts,shouldPay?1:0,sample.id);
  assert.equal(actual,expected,sample.id);
  if(actual==='receipt') {
    if (projection) {
      assert.equal(item.evidence.proof.recovered,true);
      assert.equal(attempts,0);
      assert.deepEqual(rewards.map(r=>r.amount),sample.receipts);
      assert.deepEqual([item.tx,item.amount,item.evidence.seconds],[tx(0),sample.amount,seconds]);
    } else {
      assert.equal(rewards.length,1);
      assert.deepEqual([item.tx,item.amount,rewards[0].seconds],[rewards[0].tx,sample.amount,seconds]);
    }
    assert.ok(item.analysis?.matchedReceipt && item.evidence?.revision);
  } else if(actual==='minimum') {
    assert.ok(seconds<1800 && item.ruleDecision?.reason==='below_minimum' && item.ruleDecision?.revision);
    assert.equal(rewards.length,0);
  } else assert.ok(['in_review','waiting_member','needs_review'].includes(item.status));
  return {id:sample.id,prior,answered,actual,attempts,recovered:item.evidence?.proof?.recovered};
}
for(const withReplies of [false,true]) for(const preauthorized of [false,true]) {
  const rows=[];
  for(const sample of samples) rows.push(await replay(sample,preauthorized,withReplies));
  const closed = rows.filter(r=>r.actual!=='open').map(r=>r.id);
  console.log(JSON.stringify({...(withLedger && {supplementary_ledger:extra.length,recovered:rows.filter(r=>r.recovered).map(r=>r.id)}),
    preauthorized,prior_authorizations:rows.filter(r=>r.prior).length,
    participant_replies:rows.filter(r=>r.answered).length,total:rows.length,closed,without_operator_after_filing:closed.length,open:rows.length-closed.length,
    simulated_settlements:rows.reduce((n,r)=>n+r.attempts,0)}));
}
