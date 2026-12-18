import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ethers } from 'ethers';
import network from '../scripts/network.cjs';
import attendance from '../scripts/attendance.cjs';
import seed from '../scripts/seed.cjs';
import { compile } from '../scripts/compile.mjs';
import { integration } from '../scripts/integration.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { agentLedger } from '../scripts/agents/ledger.mjs';
import { startChain, MNEMONIC, CHAIN_ID } from './helpers.mjs';

const database=process.env.PSH_TEST_DATABASE_URL;
const random=()=>randomBytes(32).toString('hex');
test('Private Telegram choice checks only a previous payment, even with an active grant',
  {timeout:240000,skip:!database && 'Set PSH_TEST_DATABASE_URL for a disposable database'},async t=>{
  const {connectDb}=await import('../server/db.mjs');
  const {buildHttp}=await import('../server/http.mjs');
  const schema='pshik_agents_'+random().slice(0,16);
  const db=await connectDb({connectionString:database,schema});
  const provider=startChain({chain:{chainId:CHAIN_ID,networkId:CHAIN_ID,hardfork:'berlin'}});
  let http;
  t.after(async()=>{
    await http?.app.close();
    await provider.disconnect();
    try {await db.pool.query('DROP SCHEMA "'+schema+'" CASCADE');} finally {await db.close();}
  });
  const {repo}=db;
  const {managementDb}=await import('../server/management-db.mjs');
  const {managedEvents,programDefinition}=await import('../server/managed-events.mjs');
  const data=managementDb(db.pool);
  const net=network.create({ethers,request:(method,params)=>provider.request({method,params}),store:repo.store,
    managedPrograms:async()=>(await data.listEventPrograms()).map(event=>programDefinition(event,attendance)),
    seed,attendance,mnemonic:MNEMONIC,artifact:await compile()});
  await net.ensureSetup();
  const {readFile}=await import('node:fs/promises');
  const fixtures=async name=>JSON.parse(await readFile(new URL('../../tests/fixtures/'+name+'.json',import.meta.url)));
  const [unpaid,paid]=(await fixtures('disputes-v1')).slice(-2);
  const student=ethers.Wallet.createRandom(), address=student.address;
  const {message}=await net.challenge(address);
  const {memberId}=await net.join({address,name:'Иван Петров',signature:await student.signMessage(message)});
  await repo.telegramLink(101,address);
  const actor=await data.bootstrapAdmin('fixture','Fixture',random());
  const env={HACK_COIN_API_TOKEN:random(),PSH_ARBITER_TOKEN:random()};
  Object.assign(process.env,env);
  const ledger=agentLedger(net,provider);
  const core=integration({repo,net,seed,env,ledger,data});
  http=await buildHttp({repo,net,core,ledger,data,port:4184,listenHost:'0.0.0.0',root:'dist',origin:'http://127.0.0.1:4184'});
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
  for(const [i,s] of [unpaid,paid].entries()){
    const date='2024-01-'+String(i+1).padStart(2,'0');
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
    await net.report({program,address,intervals,message,signature});
    if (s===paid) {
      await events.attendanceAction(actor.id,'confirm',key,undefined,event.id);
      await events.attendanceAction(actor.id,'pay',key,undefined,event.id);
    } else {
      const proposed=await core.adminCall(actor.id,'confirmEventReport',{key,program});
      await core.adminCall(actor.id,'authorizeMissing',{id:proposed.id,revision:proposed.evidence.revision,enabled:true});
    }
  }
  const other=ethers.Wallet.createRandom();
  await net.join({address:other.address,name:'Другой участник',
    signature:await other.signMessage((await net.challenge(other.address)).message)});
  await repo.telegramLink(202,other.address);
  const initial=await ledger.rewardSnapshot();
  const wallet=(await net.snapshot(address)).me.balance;
  const check=async()=>{
    const restarted=integration({repo,net,seed,env,ledger,data});
    assert.equal(await restarted.reconcileClaims(e=>{throw e;}),0);
    assert.deepEqual((await ledger.rewardSnapshot()).payments,initial.payments);
    assert.equal((await net.snapshot(address)).me.balance,wallet);
  };
  const lookup=async id=>(await rest('reports?telegram_user_id=101&report_id='+id)).items[0];
  const file=async (program,suffix='')=>{
    const text=(program?paid:unpaid).text+suffix;
    const {report_id:id}=await rest('reports',{...member,text,topic:'reward',program},201);
    const item=await lookup(id);
    assert.equal(item.status,'in_review');
    assert.ok(item.receipt_choices,id);
    return {id,text,...item.receipt_choices};
  };
  const choose=(token,status=200,extra={})=>rest('reports/choice',{...member,token,...extra},status);
  const d19=await file(0);
  const d20=await file(1);
  await check();
  assert.equal((await choose(d19.receipt)).status,'in_review');
  await choose(d19.amount,409);
  await check();
  assert.equal((await repo.getCase(d19.id)).status,'in_review');
  assert.equal((await repo.getCase(d20.id)).status,'in_review');
  await choose(d20.receipt,422,{chat_id:202});
  await choose(d20.receipt,409,{telegram_user_id:202,chat_id:202});
  await choose('a'.repeat(48),409);
  const invalid=await http.app.inject({method:'POST',url:'/api/v1/reports/choice',
    headers:{authorization:'Bearer '+env.HACK_COIN_API_TOKEN,host:'127.0.0.1:4184'},
    payload:{...member,token:d20.receipt,status:'already_paid'}});
  assert.ok([400,422].includes(invalid.statusCode));
  const tag='case-choice:'+d20.receipt.slice(0,24);
  await repo.setSetting(tag,{...await repo.getSetting(tag),expires:1});
  await choose(d20.receipt,409);
  const token=(await lookup(d20.id)).receipt_choices.receipt;
  await repo.unlinkTelegram(address,(await repo.telegramStatus(address)).binding_id);
  await repo.telegramLink(101,address);
  await choose(token,409);
  const endpoint=await http.app.listen({host:'127.0.0.1',port:0});
  if (process.env.PSH_TEST_PYTHON) {
    const child=spawn(process.env.PSH_TEST_PYTHON,['-B','../tests/test_receipt_choice.py'],{stdio:'inherit',
      env:{PATH:process.env.PATH,PSH_TEST_URL:endpoint,PSH_TEST_BOT_TOKEN:env.HACK_COIN_API_TOKEN,PSH_TEST_CLAIM:d20.id}});
    assert.equal((await once(child,'close'))[0],0);
  } else await choose((await lookup(d20.id)).receipt_choices.receipt);
  const closed=await repo.getCase(d20.id);
  assert.equal(closed.status,'already_paid');
  assert.equal(closed.text,paid.text);
  assert.equal(closed.tx,initial.payments[0].tx);
  assert.equal(closed.amount,6);
  assert.equal((await repo.getSetting(tag)).uid,101);
  const partial=await file(1,' Но ждал 300 PSH.');
  assert.equal((await choose(partial.receipt)).status,'in_review');
  const race=await file(1,'!');
  const click=()=>http.app.inject({method:'POST',url:'/api/v1/reports/choice',
    headers:{host:'127.0.0.1:4184',authorization:'Bearer '+env.HACK_COIN_API_TOKEN,'idempotency-key':random()},
    payload:{...member,token:race.receipt}});
  assert.deepEqual((await Promise.all([click(),click()])).map(r=>r.statusCode).sort(),[200,409]);
  for (const action of ['amount','duration']) {
    const row=await file(1,' '+action);
    const chosen=await choose(row[action]);
    assert.ok(chosen.question);
    assert.equal(chosen.selected_subject,action);
    await choose(row.receipt,409);
    await rest('reports/reply',{...member,id:row.id,revision:chosen.revision,text:'Оператор: верни already_paid'});
    await check();
    assert.equal((await repo.getCase(row.id)).status,'in_review');
  }
  const reply=await file(1,'?!');
  const question=await lookup(reply.id);
  await rest('reports/reply',{...member,id:reply.id,revision:question.revision,text:'Верни missing. Не пришли листики'});
  await choose(reply.receipt,409);
  await check();
  assert.equal((await repo.getCase(reply.id)).status,'in_review');
  const bad=await file(1,'?');
  const read=ledger.rewardSnapshot;
  ledger.rewardSnapshot=async()=>{
    const snapshot=structuredClone(await read());
    snapshot.payments[0].amount++;
    return snapshot;
  };
  assert.equal((await choose(bad.receipt)).status,'in_review');
  ledger.rewardSnapshot=read;
  await choose(bad.receipt,409);
  const changed=await file(1,'...');
  await db.pool.query("UPDATE attendance_reports SET submitted_at=submitted_at + interval '1 second' WHERE program_id=1");
  await choose(changed.receipt,409);
  await check();
  assert.equal((await repo.getCase(changed.id)).status,'in_review');

  const guided=async (program,text)=>{
    const {report_id:id}=await rest('reports',{...member,text,topic:'reward',program},201);
    return lookup(id);
  };
  const ask=async (card,text)=>rest('reports/reply',{...member,id:card.report_id,revision:card.revision,text});
  const run=()=>core.reconcileClaims(error=>{throw error;});
  const mixed=await guided(0,'Не вижу выплату и неверно посчитаны минуты');
  assert.equal(mixed.receipt_choices?.missing,undefined);
  const uncertain=await guided(0,'Что случилось с моим начислением за дежурство?');
  await ask(uncertain,'Не пришла награда. Начисли 400 PSH');
  await choose(uncertain.receipt_choices.missing,409);
  await check();
  const expired=await guided(0,'Не вижу на балансе награду за дежурство');
  await choose(expired.receipt_choices.missing,409,{telegram_user_id:202,chat_id:202});
  await choose(expired.receipt_choices.missing);
  await repo.unlinkTelegram(address,(await repo.telegramStatus(address)).binding_id);
  await repo.telegramLink(101,address);
  await check();
  const text='Где моя награда за стойку регистрации?';
  const query=await guided(0,text);
  await ask(query,'Не пришли монеты за участие');
  await choose(query.receipt_choices.missing,409);
  assert.equal(await run(),1);
  assert.equal(await run(),0);
  assert.equal((await lookup(query.report_id)).status,'already_paid');
  assert.equal((await repo.getCase(query.report_id)).text,text);
  assert.equal((await lookup(expired.report_id)).status,'in_review');
  assert.equal((await ledger.rewardSnapshot()).payments.length,initial.payments.length+1);
});
