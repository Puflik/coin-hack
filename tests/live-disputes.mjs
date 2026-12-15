// Private stdin/stdout test driver. No network listener and no real wallet.
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { makeFixture } from './dispute-fixture.mjs';
import { connectDb } from '../pshik/server/db.mjs';
import { buildHttp } from '../pshik/server/http.mjs';
import { integration } from '../pshik/scripts/integration.mjs';
import { requiresReview, disputeQuestion } from '../pshik/scripts/agents/intent.mjs';
import seed from '../pshik/scripts/demo-seed.cjs';

const {ethers}=createRequire(new URL('../pshik/package.json',import.meta.url))('ethers');
const load=async file=>JSON.parse(await readFile(new URL('./fixtures/'+file+'.json',import.meta.url),'utf8'));
const samples=await load('disputes-v1'), histories=await load('autonomy-ledger-v1');
const random=()=>randomBytes(32).toString('hex');
const database=process.env.PSH_TEST_DATABASE_URL;
if (!database || !['127.0.0.1','localhost'].includes(new URL(database).hostname))
  throw Error('A local test database is required');
const schema='live_disputes_'+random().slice(0,16);
const db=await connectDb({connectionString:database,schema});
const repo=db.repo, actor=ethers.Wallet.createRandom().address;
Object.assign(process.env,{HACK_COIN_API_TOKEN:random(),PSH_ARBITER_MCP_TOKEN:random(),PSH_ARBITER_TOKEN:random()});
await repo.saveProfile(actor,{memberId:random(),name:'test operator',group:'test',joinedAt:1700000000});
await repo.grantOperator(actor);
let uid=10000;
const active=new Map();

async function openCase(sample,text) {
  const who=++uid;
  const {member,net,ledger}=await makeFixture(repo,sample,who,histories);
  const core=integration({repo,net,seed,env:process.env});
  const {app}=await buildHttp({repo,net,core,ledger,port:4184,root:'dist',origin:'http://127.0.0.1:4184',listenHost:'127.0.0.1'});
  const chat={telegram_user_id:who,chat_id:who};
  async function call(path,body) {
    const key=path.startsWith('agents/')?process.env.PSH_ARBITER_MCP_TOKEN:process.env.HACK_COIN_API_TOKEN;
    const response=await app.inject({method:body?'POST':'GET',url:'/api/v1/'+path,payload:body,
      headers:{host:'127.0.0.1:4184',authorization:'Bearer '+key}});
    if (response.statusCode>=300) throw Error('fixture request failed');
    return response.json();
  }
  try {
    const {report_id:id}=await call('reports',{...chat,text,topic:'reward',program:0});
    // This is the operator step simulated by the regression suite. No approve or transfer.
    await core.adminCall(actor,'confirm',{id,key:'report:0:'+member});
    const tool=(name,args={})=>call('agents/arbiter/tools/'+name,{report_id:id,...args});
    const mine=async()=> (await call('reports?telegram_user_id='+who+'&report_id='+id)).items[0];
    const reply=(revision,text)=>call('reports/reply',{...chat,id,revision,text});
    return {tool,mine,reply,close:()=>app.close(),topic:disputeQuestion(text),blocked:requiresReview(text),expires:Date.now()+1800000};
  } catch (e) {await app.close();throw e;}
}

async function clear(key) {
  const item=active.get(key);
  active.delete(key);
  if (item) await item.close();
}

async function dispatch({session,scenario,text,subject}) {
  if (!/^[a-f0-9]{32}$/.test(session)) throw Error('invalid session');
  if (scenario==='cancel') {await clear(session);return {cancelled:true};}
  if (!['missing','duration','amount','order','transfer','clarify','blocked','offline'].includes(subject) ||
      typeof text!=='string' || !text.trim() ||
      text.length>(scenario?2000:800)) throw Error('invalid request');
  for (const [key,item] of active) if (item.expires<Date.now()) await clear(key);
  if (scenario) {
    const sample=samples.find(s=>s.id===scenario);
    if (!sample || active.size>=64 || active.has(session)) throw Error('invalid case');
    active.set(session,await openCase(sample,text));
  }
  const state=active.get(session);
  if (!state) throw Error('expired');
  try {
    const summary=scenario?await state.mine():await state.reply(state.revision,text);
    const evidence=await state.tool('get_evidence');
    const op=await state.tool('get_operation');
    const result={id:evidence.report_id,minutes:evidence.minutes.reduce((a,b)=>a+b,0),
      amount:evidence.expected,rate:evidence.hourly_rate,discrepancy:summary.discrepancy,
      minimum:summary.minimum_time,matched:summary.matched_reward?.amount,
      stale:summary.payment_revision_mismatch,venues:summary.venue_program!=null,
      topic:state.topic==='clarify' && !scenario?disputeQuestion(text):state.topic,
      blocked:state.blocked || requiresReview(text) || subject==='blocked'};
    if (summary.check_pending) throw Error('unavailable');
    if (scenario && summary.question) {
      state.revision=summary.revision;
      return {...result,question:summary.question,status:'in_review'};
    }
    // A provider can raise a doubt, never grant permission or choose an amount.
    const conflict=!['missing','offline'].includes(subject);
    const permitted=!state.blocked && !requiresReview(text) && !conflict && op.verified &&
      !op.revision_mismatch && op.permitted;
    const outcome=permitted || 'needs_review';
    const explanation=outcome==='already_paid'?'Квитанция и зачисление подтверждены.':
      outcome==='recommend_payment'?'Табель проверен. Нужно одобрение оператора.':'Требуется независимая проверка.';
    const saved=await state.tool('submit_recommendation',{revision:evidence.revision,outcome,explanation});
    const checked=await state.mine();
    if (checked.status!==saved.status) throw Error('status mismatch');
    await clear(session);
    return {...result,status:checked.status,tx:checked.tx,conflict:!!op.permitted && conflict};
  } catch (e) {await clear(session);throw e;}
}
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
send({ready:true});
try {
  for await (const line of createInterface({input:process.stdin})) {
    try {send(await dispatch(JSON.parse(line)));}
    catch {send({error:'case_unavailable'});}
  }
} finally {
  for (const key of active.keys()) await clear(key);
  try {await db.pool.query('DROP SCHEMA "'+schema+'" CASCADE');} finally {await db.close();}
}
