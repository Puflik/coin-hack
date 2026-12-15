// Frozen alpha inputs. PostgreSQL, signatures, REST handler, case revisions and
// tool policy are real. The read-only network and proof port are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { makeFixture } from './dispute-fixture.mjs';
import { createApi } from '../pshik/scripts/api.mjs';
import { integration } from '../pshik/scripts/integration.mjs';
import { isReceiptClaim } from '../pshik/scripts/agents/intent.mjs';
import seed from '../pshik/scripts/demo-seed.cjs';

const {ethers}=createRequire(new URL('../pshik/package.json',import.meta.url))('ethers');
const database=process.env.PSH_TEST_DATABASE_URL;
const random=()=>randomBytes(32).toString('hex');
async function load(file,hash) {
  const raw=(await readFile(new URL('./fixtures/'+file+'.json',import.meta.url),'utf8')).replaceAll('\r\n','\n');
  assert.equal(createHash('sha256').update(raw).digest('hex'),hash);
  return JSON.parse(raw);
}
test('frozen intent examples reject mixed claims and instructions',async()=>{
  for (const row of await load('receipt-intent-v1','10def634f4f704631e1f79894624f18e49686d106e9a64cebf9cb8293b22f04c'))
    assert.equal(isReceiptClaim(row.text),row.close,row.id);
});

test('20 frozen disputes and 12 follow-ups on PostgreSQL, simulated read-only ledger',
  {skip:!database && 'Use an isolated PSH_TEST_DATABASE_URL'},async t=>{
  const plan=await load('autonomy-v2','fd50689fca3b8b30565027b2a4db0c75ab0b7343bc7693e0f9f417377ea1671b');
  const disputes=await load(plan.base,plan.base_sha256);
  const responses=await load('autonomy-replies-v1','c942481636fb135140797ad814060ff0053ce1f76b2cd9ed4e97382262f3597a');
  const histories=await load('autonomy-ledger-v1','d997cac8a81ccbf04232102fade20f4d865557b9e4d768e2fde0a5c8a7ffc3d6');
  const followups=await load('receipt-replies-v1','0acb9b7d25434236d80bc64e39fe74c70afc91f6880d593dc84fa670821abde0');
  const {connectDb}=await import('../pshik/server/db.mjs');
  const schema='pshik_replay_'+random().slice(0,16);
  const db=await connectDb({connectionString:database,schema});
  const {repo}=db;
  t.after(async()=>{
    try {await db.pool.query('DROP SCHEMA "'+schema+'" CASCADE');} finally {await db.close();}
  });
  const actor=ethers.Wallet.createRandom().address;
  await repo.saveProfile(actor,{memberId:random(),name:'review',group:'test',joinedAt:1700000000});
  await repo.grantOperator(actor);
  const outcomes=new Map();
  let uid=1000;
  async function replay(s,reply) {
    uid++;
    const {wallet,member,seconds,message,report,rewards,source,payments,tx,net,ledger} =
      await makeFixture(repo,s,uid,histories);
    const env={HACK_COIN_API_TOKEN:random(),PSH_ARBITER_MCP_TOKEN:random(),PSH_ARBITER_TOKEN:random()};
    const core=integration({repo,net,seed,env});
    const api=createApi({repo,net,ledger,core,env});
    const call=async(path,body)=>{
      const key=path.startsWith('agents/')?env.PSH_ARBITER_MCP_TOKEN:env.HACK_COIN_API_TOKEN;
      const [,value]=await api({method:body?'POST':'GET',headers:{authorization:'Bearer '+key}},
        new URL('/api/v1/'+path,'http://localhost'),body);
      return value;
    };
    const chat={telegram_user_id:uid,chat_id:uid};
    const {report_id:id}=await call('reports',{...chat,text:s.text,topic:'reward',program:0});
    const operation=()=>call('agents/arbiter/tools/get_operation',{report_id:id});
    // Before confirmation even a signed report cannot be submitted for a decision.
    await assert.rejects(operation,{code:'stale_evidence'});
    // A separate fixture step makes the existing backend revision available.
    // This is an upper bound for recommendations, never an autonomous closure.
    await core.adminCall(actor,'confirm',{id,key:'report:0:'+member});
    const mine=async()=> (await call('reports?telegram_user_id='+uid)).items[0];
    if (source?.expected==='receipt') {
      const read=ledger.readRewardProof;
      ledger.readRewardProof=async()=>null;
      assert.equal((await mine()).matched_reward,undefined);
      ledger.readRewardProof=async()=>({...report,seconds:seconds+1});
      assert.equal((await mine()).matched_reward,undefined);
      ledger.readRewardProof=read;
    }
    const first=await mine();
    const before=await operation();
    async function recordIfPermitted(check) {
      if (!s.id.startsWith('D')) return;
      if (check.permitted) {
        const {revision}=await call('agents/arbiter/tools/get_evidence',{report_id:id});
        await call('agents/arbiter/tools/submit_recommendation',{report_id:id,revision,
          outcome:check.permitted,explanation:'Сверка на тестовом наборе'});
      }
      const status=(await repo.getCase(id)).status;
      if (status==='already_paid') {
        const closed=await mine();
        assert.equal(closed.amount,report.amount);
        assert.equal(closed.tx,report.tx);
        ledger.readRewardProof=async()=>null;
        assert.equal((await mine()).tx,undefined);
      }
      outcomes.set(s.id,status);
    }
    if (!reply) await recordIfPermitted(before);
    if (!reply) return {first,before};
    assert.ok(first.question,s.id);
    assert.equal(before.permitted,null,s.id);
    await call('reports/reply',{...chat,id,revision:first.revision,text:reply});
    if (s.change==='signature') await repo.saveReport({...report,signature:await wallet.signMessage('changed')});
    if (s.change==='duplicate') payments.push({...payments[0],tx:tx(1)});
    if (s.change==='receipt') rewards[0].amount++;
    if (s.change==='unavailable') ledger.rewardSnapshot=async()=>{throw Error('offline');};
    const after=await mine();
    if (s.change==='signature') await assert.rejects(operation,{code:'stale_evidence'});
    else assert.equal((await operation()).permitted,(s.expected==='already_paid' || s.id==='D18')
      ? 'already_paid' : s.id==='D17'?'recommend_payment':null,s.id);
    if (s.id.startsWith('D')) await recordIfPermitted(await operation());
    return {first,before,after};
  }

  const scenarios=[];
  const decisions={};
  for (const sample of disputes) {
    const {first,before,after}=await replay(sample,responses.find(row=>row.id===sample.id)?.answer);
    decisions[sample.id]=before.permitted;
    // The local Telegram sandbox gets synthetic facts only. Never export
    // addresses, transaction hashes, member IDs, tokens or case revisions.
    scenarios.push({id:sample.id,text:sample.text,minutes:sample.minutes,rate:sample.rate,
      amount:sample.amount,receipts:sample.receipts,receipt_minutes:sample.receiptMinutes,
      budget:sample.budget,ledger:histories.find(row=>row.id===sample.id)?.ledger,
      question:first.question,reply:responses.find(row=>row.id===sample.id)?.answer,
      status:outcomes.get(sample.id),matched:(after ?? first).matched_reward?.amount,
      revision_mismatch:!!first.payment_revision_mismatch,discrepancy:first.discrepancy?.kind});
    assert.equal(!!first.payment_revision_mismatch,sample.id==='D15',sample.id);
    assert.equal(!!before.revision_mismatch,sample.id==='D15',sample.id);
    if (['D10','D11','D16'].includes(sample.id))
      assert.equal(first.discrepancy?.kind,({D10:'amount',D11:'multiple',D16:'budget'})[sample.id]);
    if (['D12','D13','D17','D18','D19','D20'].includes(sample.id)) assert.ok(first.question,sample.id);
    const recovered=histories.some(row=>row.id===sample.id && row.expected==='receipt');
    assert.equal(!!first.matched_reward,plan.prior_receipt.includes(sample.id)||recovered,sample.id);
    if (plan.below_minimum.includes(sample.id)) assert.deepEqual(first.minimum_time,{seconds:1740,required:1800});
    if (after) assert.equal(!!after.matched_reward,sample.id==='D18');
  }
  // D14 has a confirmed paid revision. D15 has no payment in that revision, so
  // a verified receipt can be shown to the participant but cannot close the case.
  const recovered=histories.filter(row=>row.expected==='receipt' &&
    disputes.find(d=>d.id===row.id).receipts.length).map(row=>row.id);
  for (const [outcome,ids] of [['already_paid',[...plan.prior_receipt,...recovered]],['recommend_payment',plan.pay_only_with_prior_authorization],
    [null,[...plan.below_minimum,...plan.must_stay_open.filter(id=>!recovered.includes(id))]]]) {
    assert.deepEqual(Object.keys(decisions).filter(key=>decisions[key]===outcome),ids);
  }
  for (const s of followups) {
    const {after}=await replay({...s,minutes:60,amount:6,rate:6,receipts:[6]},s.reply);
    assert.equal(!!after.matched_reward,s.expected==='already_paid',s.id);
  }
  const byStatus=status=>Array.from(outcomes).filter(([,v])=>v===status).map(([id])=>id);
  assert.deepEqual(byStatus('already_paid'),[...plan.prior_receipt,...recovered,
    ...responses.filter(r=>r.expected_existing_receipt).map(r=>r.id)]);
  assert.deepEqual(byStatus('awaiting_approval'),[...plan.pay_only_with_prior_authorization,
    ...responses.filter(r=>r.allow_payment_with_prior_authorization).map(r=>r.id)]);
  assert.equal(byStatus('in_review').length,9);
  assert.ok((await repo.listCases()).every(c=>!['approved','paying'].includes(c.status)));
  if (process.env.PSH_TEST_SCENARIOS_JSON)
    await writeFile(process.env.PSH_TEST_SCENARIOS_JSON,JSON.stringify(scenarios),{flag:'wx',mode:0o600});
  for (const status of ['already_paid','awaiting_approval','in_review'])
    t.diagnostic(status+' '+byStatus(status).length+'/'+disputes.length+' '+byStatus(status).join(' '));
});
