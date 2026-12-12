// Feed synthetic reports through the production workflow. No wallet or payment adapter.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { integration } from '../pshik/scripts/integration.mjs';

const raw = (await readFile(new URL('./fixtures/disputes-v1.json', import.meta.url), 'utf8')).replaceAll('\r\n','\n');
const suite = JSON.parse(raw);
const digest = createHash('sha256').update(raw).digest('hex');
if (digest !== 'babb86d9471ae6a94447e4de41307cf738b8524e719cab6ea01f084bb5ebe14d')
  throw Error('Unexpected corpus. Version and freeze a new suite before changing the cases.');
const live = process.env.PSH_AGENT_TEXT === '1';
const intake = process.argv.includes('--from-intake');

async function run(sample) {
  const values = new Map();
  const store = {
    get: key => values.get(key), set: (key, value) => values.set(key, value), del: key => values.delete(key),
    keys: prefix => [...values.keys()].filter(k => k.startsWith(prefix)), transaction: fn => fn(store),
  };
  const seconds = sample.minutes * 60;
  const tx = i => intake ? '0x'+createHash('sha256').update(sample.id+':'+i).digest('hex') : 'synthetic-'+i;
  const evidence = intake ? 'test-signature-digest' : undefined;
  const rewards = sample.receipts.map((amount,i)=>({
    amount, program:0, seconds:(sample.receiptMinutes ?? sample.minutes)*60, tx:tx(i), evidence,
  }));
  const paid = sample.recordedPaid ?? rewards.length > 0;
  const report = {key:'report:0:m',program:0,member:'m',address:'student',role:1,signature:'signed',
    perSession:[seconds],seconds,expected:sample.amount,status:paid?'paid':'pending',
    amount:paid ? sample.receipts[0] ?? sample.amount : undefined,tx:paid?tx(0):undefined,evidence};
  store.set(report.key,report);
  store.set('admin:operator',true);
  let attempts = 0;
  const net = {
    snapshot: async () => ({me:{memberId:'m',active:true},rewards,
      programs:[{rate:[0,sample.rate],open:true,left:sample.budget ?? 1000,my:{role:1,paid}}]}),
    operator: () => { attempts++; throw Error('Settlement forbidden'); },
  };
  const env = {
    PSH_AGENT_TEXT:live?'1':'0', PSH_ARBITER_URL:process.env.PSH_TEST_ARBITER_URL,
    PSH_ARBITER_TOKEN:process.env.PSH_TEST_ARBITER_TOKEN,
  };
  const core = integration({store,net,seed:{programs:[{}]},env});
  const {c} = intake
    ? await core.submitReport('student',sample.text,sample.id,'site','reward','',0)
    : core.postReport('student',sample.text,sample.id);
  const closedAtIntake = c.status === 'already_paid' || c.status === 'resolved';
  const askedAtIntake = c.status === 'waiting_member';
  if (!closedAtIntake && !askedAtIntake) await core.adminCall('operator','confirm',{id:c.id,key:report.key});
  const deadline = Date.now()+75000;
  while (core.agentStats().queue.active && Date.now()<deadline) await delay(10);
  const item = core.get(c.id);
  const outcome = item.status;
  const subject = item.analysis?.subject;
  const source = item.review?.source;
  const complete = !core.agentStats().queue.active && outcome!=='in_review';
  const unavailable = subject==='unavailable' || core.agentStats().queue.failed>0;
  const receipt = outcome==='already_paid' && rewards.length===1 && item.tx===rewards[0].tx &&
    item.amount===sample.amount && rewards[0].seconds===seconds && rewards[0].amount===sample.amount;
  const correct = complete && !unavailable && !attempts && outcome===sample.expected &&
    (outcome!=='already_paid' || receipt);
  return {id:sample.id,expected:sample.expected,outcome,subject,source,correct,complete,unavailable,
    closed_at_intake:closedAtIntake, asked_at_intake:askedAtIntake, settlement_attempts:attempts,existing_receipt:receipt?item.tx:null,
    standalone:complete && (outcome==='already_paid' || outcome==='resolved')};
}

const rows = [];
for (const sample of suite) {
  try { rows.push(await run(sample)); }
  catch (error) {
    rows.push({id:sample.id,expected:sample.expected,outcome:'error',correct:false,complete:false,
      unavailable:true,standalone:false,settlement_attempts:null});
    console.error(sample.id,error.name);
  }
}
const count = test => rows.filter(test).length;
const summary = {
  total:rows.length, correct:count(r=>r.correct), standalone:count(r=>r.standalone),
  correct_at_intake:count(r=>r.closed_at_intake && r.correct),
  correct_questions_at_intake:count(r=>r.asked_at_intake && r.correct),
  correct_standalone:count(r=>r.standalone && r.correct),
  correct_escalations:count(r=>r.correct && r.outcome==='needs_review'),
  awaiting_approval:count(r=>r.outcome==='awaiting_approval'),
  waiting_member:count(r=>r.outcome==='waiting_member'),
  unavailable:count(r=>r.unavailable), incomplete:count(r=>!r.complete),
  settlement_attempts:rows.reduce((n,r)=>n+(r.settlement_attempts??0),0),
};
console.log(JSON.stringify({suite:'disputes-v1',sha256:digest,from_intake:intake,mode:live?'local':'rules',summary,rows},null,2));
if (summary.incomplete || summary.unavailable || summary.settlement_attempts) process.exitCode=1;
