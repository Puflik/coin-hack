import {corrections} from '../../pshik/scripts/agents/participation-journal.mjs';
import {cases as original,fresh,participants,log} from './cases.mjs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {isReceiptClaim,disputeQuestion} from '../../pshik/scripts/agents/intent.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import network from '../../pshik/web/js/network.js';
import attendance from '../../pshik/web/js/attendance.js';
import seed from '../../pshik/web/js/seed.js';
import { compile } from '../../pshik/scripts/compile.mjs';
import { integration } from '../../pshik/scripts/integration.mjs';

import { agentLedger } from '../../pshik/scripts/agents/ledger.mjs';
import { startChain, MNEMONIC, CHAIN_ID } from '../../pshik/test/helpers.mjs';

const {ethers}=createRequire(new URL('../../pshik/package.json',import.meta.url))('ethers');
const database=process.env.PSH_TEST_DATABASE_URL;
const random=()=>randomBytes(32).toString('hex');

assert.equal(new URL(database).pathname,'/pshik_bench18');

// Diagnostic upper bound only. Simulate an explicit, correct subject selection.
// Never infer that consent from the text or from model output in production.
const control=process.argv.includes('--control');
const followup=process.argv.includes('--followup');
const guided=process.argv.includes('--guided');
const series=process.argv.includes('--fresh')?'fresh':'original';
const cases=series==='fresh'?fresh:original;
assert(guided || series==='original');
const mode=guided?series:control?'control':followup?'followup':'flow';
if(guided || mode==='flow') assert(process.env.PSH_TEST_CHAT_TOKEN);
const logbook=log(mode+'.jsonl');
function controlledText(s) {
  if(s.target==='review') return s.text;
  if(s.state==='visit') return 'У меня учли только один час';
  if(s.state==='role') return 'Проверьте мою ставку';
  return 'Не пришли монеты за участие';
}
async function batch(group) {
  const {connectDb}=await import('../../pshik/server/db.mjs');
  const {buildHttp}=await import('../../pshik/server/http.mjs');
  const schema='pshik_agents_'+random().slice(0,16);
  const db=await connectDb({connectionString:database,schema});
  const provider=startChain({chain:{chainId:CHAIN_ID,networkId:CHAIN_ID,hardfork:'berlin'}});
  let http;
  try {
    const {repo}=db;
    const {managementDb}=await import('../../pshik/server/management-db.mjs');
    const {managedEvents,programDefinition}=await import('../../pshik/server/managed-events.mjs');
    const data=managementDb(db.pool);
    const net=network.create({ethers,request:(method,params)=>provider.request({method,params}),store:repo.store,
      managedPrograms:async()=>(await data.listEventPrograms()).map(event=>programDefinition(event,attendance)),
      seed,attendance,mnemonic:MNEMONIC,artifact:await compile()});
    await net.ensureSetup();
    const student=ethers.Wallet.createRandom(), address=student.address;
    const {message}=await net.challenge(address);
    const {memberId}=await net.join({address,name:'Иван Петров',signature:await student.signMessage(message)});
    await repo.telegramLink(101,address);
    const actor=await data.bootstrapAdmin('fixture','Fixture',random());
    const env={HACK_COIN_API_TOKEN:random(),PSH_ARBITER_TOKEN:random(),PSH_REVIEW_MODE:'roles',
      PSH_CHAT_URL:guided?process.env.PSH_TEST_CHAT_URL:'http://127.0.0.1:4191',PSH_CHAT_TOKEN:process.env.PSH_TEST_CHAT_TOKEN};
    Object.assign(process.env,env);
    const ledger=agentLedger(net,provider);
    const core=integration({repo,net,seed,env,ledger,provider,data});
    http=await buildHttp({repo,net,core,ledger,data,port:4184,listenHost:'0.0.0.0',root:fileURLToPath(new URL('../../pshik/dist',import.meta.url)),origin:'http://127.0.0.1:4184'});
    await http.app.ready();
    async function rest(route,body,expected=200) {
      const response=await http.app.inject({method:body?'POST':'GET',url:'/api/v1/'+route,
        headers:{host:'127.0.0.1:4184',authorization:'Bearer '+env.HACK_COIN_API_TOKEN,'idempotency-key':random()},payload:body});
      assert.equal(response.statusCode,expected,route+' '+response.body.slice(0,180));
      return response.json();
    }
    const member={telegram_user_id:101,chat_id:101};
    const iface=new ethers.Interface(net.abi);
    const events=managedEvents({data,repo,net,core,attendance,seedCount:seed.programs.length});
    const author=uid=>({telegram_user_id:uid,chat_id:uid});

    for (const uid of [202,303]) {
      const account=ethers.Wallet.createRandom();
      const challenge=await net.challenge(account.address);
      await net.join({address:account.address,name:'Ответственный '+uid,signature:await account.signMessage(challenge.message)});
      await repo.telegramLink(uid,account.address);
    }
    const records=[];
    for(const [i,s] of group.entries()){
      const {date}=s;
      const event=await events.save(null,{title:'Программа '+s.id,description:'Проверка',location:'Кампус',
        organizer:'Клуб',rules:'Правила',starts_at:date+'T10:00:00Z',ends_at:date+'T13:00:00Z',
        budget_psh:0,status:'published',roles:[{name:'Техник',rate_psh:s.rate,seats:2}]},actor.id);
      const program=event.chain_program_id;
      assert.equal(program,i);
      await net.broadcast(await student.signTransaction({to:net.address,chainId:CHAIN_ID,type:0,gasPrice:0,gasLimit:1000000,
        nonce:await net.nonce(address),data:iface.encodeFunctionData('enroll',[program,1])}));
      const shift=Date.parse(event.starts_at)/1000;
      const intervals=[[shift,shift+s.minutes*60]];
      const message=net.reportMessage(address,program,intervals);
      const signature=await student.signMessage(message);
      const key='report:'+program+':'+memberId;
      const submit=()=>net.report({program,address,intervals,message,signature});

      assert.equal((await submit()).expected,s.amount);
      if(s.state!=='pending'){
        const proposal=await core.adminCall(actor.id,'confirmEventReport',{key,program});
        assert.equal(proposal.status,'awaiting_approval');
        if(s.paid) {
          const paid=await events.attendanceAction(actor.id,'pay',key,undefined,event.id);
          assert.equal(paid.amount,s.amount);
        }
        if(s.state==='granted') await core.adminCall(actor.id,'authorizeMissing',{
          id:proposal.id,revision:proposal.evidence.revision,enabled:true});
      }
      if(s.visit) {
        for(const uid of s.state==='role'?[202,303]:[202]){
          await repo.assignReviewer(program,uid,actor.id,true);
          const row={program,period:date+' '+s.visit,kind:uid===202?'visit':'assignment',wallet:address,role:1,version:0,complete:true};
          await rest('reviews/records',{...author(uid),items:[row]});
        }
      }
      const start=Date.now();
      const chat=!guided && mode!=='flow'?null:await rest('demo/arbiter/chat',{...member,question:s.text});
      const ms=Date.now()-start;
      const text=control?controlledText(s):s.text;
      const {report_id:id}=await rest('reports',{...member,text,topic:'reward',program},201);
      records.push({s,text,program,id,key,chat,ms});
    }
    const sweep=()=>core.reconcileClaims(err=>{throw err;});
    const card=async id=>(await rest('reports?telegram_user_id=101&report_id='+id)).items[0];
    const before=await ledger.rewardSnapshot();
    await sweep();
    for(const record of records) {
      const {s,id}=record;
      let view=await card(id);
      record.initial=(await repo.getCase(id)).status;
      record.question=view.question;
      record.buttons=Object.keys(view.receipt_choices||{});
      if (guided && view.receipt_choices) {
        // Participant scripts are fixed before the run. No verdict, fixture
        // state, or model prediction is passed to the choice endpoint.
        const actions=participants[series];
        const action=Object.keys(actions).find(a=>actions[a].includes(s.id)) || 'missing';
        const token=view.receipt_choices[action];
        if (token) {
          view=await rest('reports/choice',{...member,token});
          assert.equal(view.report_id,id);
          record.clicked=action;
          await rest('reports/choice',{...member,token},409);
        }
      }
      const reply=s.reply || (followup && ['paid','issue'].includes(s.target)
        ? 'Не пришли монеты за участие' : null);
      if(view.question && view.revision && reply){
        await rest('reports/reply',{...member,id,revision:view.revision,text:reply});
        record.replied=true;
      }
    }
    await sweep();
    const after=await ledger.rewardSnapshot();
    await sweep();
    const final=await ledger.rewardSnapshot();
    assert.deepEqual(final.payments,after.payments);
    assert(final.balanced);
    const {items:queue}=await corrections(repo);
    for(const {s,text,id,key,program,initial,question,buttons,replied,chat,ms,clicked} of records) {
      const correction=queue.find(item=>item.report_id===id)?.difference;
      const c=await repo.getCase(id),r=await repo.getReport(key);
      const view=await card(id);
      const prior=before.payments.filter(x=>x.program===program);
      assert.equal(prior.length,Number(s.paid));
      const rows=final.payments.filter(x=>x.program===program);
      const proof=rows.length===1 && rows[0].amount===s.amount && rows[0].seconds===s.minutes*60 &&
        rows[0].member.toLowerCase()===memberId.toLowerCase() && rows[0].tx===r.tx && r.status==='paid';
      const closed=['already_paid','resolved'].includes(c.status);
      const action=closed?(c.status==='resolved'?'explain':prior.length?'paid':'issue'):'review';
      const valid=closed?proof && c.tx===r.tx && c.amount===s.amount && !!view.resolution && view.tx===r.tx:
        rows.length===prior.length && (!s.paid || proof);
      logbook.save({id:s.id,chat,ms,text,clicked,correction,receipt:isReceiptClaim(text),topic:disputeQuestion(text),
        initial,question,buttons,replied:!!replied,status:c.status,action,valid,before:prior.length,
        after:rows.length,amount:rows[0]?.amount,tx:rows[0]?.tx,resolution:view.resolution,note:view.evidence_note});
    }
  } finally {
    await http?.app.close();
    await provider.disconnect();
    try {await db.pool.query('DROP SCHEMA "'+schema+'" CASCADE');} finally {await db.close();}
  }
}
for(let i=0;i<cases.length;i+=10) {
  const group=cases.slice(i,i+10).filter(s=>!logbook.seen.has(s.id));
  if(group.length) await batch(group);
  console.log(mode,logbook.seen.size);
}
