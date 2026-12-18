import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ethers } from 'ethers';
import network from '../scripts/network.cjs';
import attendance from '../scripts/attendance.cjs';
import seed from '../scripts/seed.cjs';
import { compile } from '../scripts/compile.mjs';
import { integration } from '../scripts/integration.mjs';
import { agentLedger } from '../scripts/agents/ledger.mjs';
import { startChain, MNEMONIC, CHAIN_ID } from './helpers.mjs';

const database=process.env.PSH_TEST_DATABASE_URL;
const random=()=>randomBytes(32).toString('hex');
test('Disputed rewards: arbiter, issuer, manual review and replay protection',
  {timeout:120000,skip:!database && 'Set PSH_TEST_DATABASE_URL for a disposable database'},async t=>{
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
  const student=ethers.Wallet.createRandom(), address=student.address;
  const {message}=await net.challenge(address);
  const {memberId}=await net.join({address,name:'Иван Петров',signature:await student.signMessage(message)});
  await repo.telegramLink(101,address);
  const actor=await data.bootstrapAdmin('fixture','Fixture',random());
  const env={HACK_COIN_API_TOKEN:random(),PSH_ARBITER_TOKEN:random(),PSH_AUTO_ISSUER:'1',PSH_ARBITER_URL:'http://arbiter:8080'};
  const defaultAuthorization=process.env.PSH_TEST_DEFAULT_AUTH==='1';
  const telegramClaim=process.env.PSH_TEST_TELEGRAM_CLAIM==='1';
  if(defaultAuthorization) env.PSH_REVIEW_MODE='roles';
  let issuerCheck='clear';
  const responses=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const facts = JSON.parse(options.body);
    if(url.pathname==='/internal/pshik/chat'){
      assert.equal(typeof facts.balance,'number');
      return Response.json({answer:'Проверено'});
    }
    if (url.pathname==='/internal/pshik/issuer') {
      assert.equal(facts.role,'custom');
      assert.deepEqual(facts.sessions,[3600]);
      return Response.json({role:'unspecified',check:issuerCheck});
    }
    assert.equal(url.pathname,'/internal/pshik/review');
    assert.equal(facts.expected,6);
    assert.equal(facts.seconds,3600);
    return Response.json({outcome:responses.shift() || 'recommend_payment',source:'stub',explanation:'Тест проверки'});
  });
  Object.assign(process.env,env);
  const ledger=agentLedger(net,provider);
  const core=integration({repo,net,seed,env,ledger,provider,data});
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
  const session=random();
  await repo.addSession(session,address);
  const post=async(path,payload)=>http.app.inject({method:'POST',url:'/api/v1/student/'+path,
    headers:{host:'127.0.0.1:4184',origin:'http://127.0.0.1:4184',cookie:'pshik_session='+session},payload});
  const chat=await post('arbiter/chat',{question:'Сколько листиков?'});
  assert.equal(chat.json().answer,'Проверено',chat.body);
  const check=async()=>core.reconcileClaims(error=>{throw error;});
  for (const i of (defaultAuthorization?[0]:[0,1,2,3,4])) {
    const s={id:i,rate:6,minutes:60};
    const day=i+1;
    const date='2024-01-'+String(day).padStart(2,'0');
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
    await submit();
    const before=(await net.snapshot(address)).me.balance;
    const proposal=await events.attendanceAction(actor.id,'confirm',key,undefined,event.id);
    assert.equal(proposal.status,'awaiting_approval');
    const text=defaultAuthorization?'был на меро 12 числа, ничего не пришло':i===1?'Не учли смену': 'Мне не начислили листики';
    const payload={text,topic:'reward',program,...(defaultAuthorization?{confirmedMissing:true}:{})};
    let id;
    if (i===2 || (defaultAuthorization && telegramClaim)) {
      id=(await rest('reports',{...member,...payload},201)).report_id;
      if (!defaultAuthorization) responses.push('needs_review');
    } else {
      const result=await post('appeals',payload);
      assert.equal(result.statusCode,200,result.body);
      id=result.json().id;
    }
    if (i===3) await events.attendanceAction(actor.id,'reject',key,'Ошибка',event.id);
    if (i===4) issuerCheck='clarify';
    await core.runReview();
    await check().catch(e=>{ if(i!==3) throw e; });
    const claim=await repo.getCase(id);
    if (i===3 || i===4) {
      assert.equal(claim.status,'needs_review');
      assert.equal((await net.snapshot(address)).me.balance,before);
      continue;
    }
    if(i===1 || i===2) {
      assert.equal(claim.status,i===1?'in_review':'needs_review');
      const item=(await core.adminCall(actor.id,'list')).find(c=>c.id===id);
      const request={id,key,reason:'Участие проверено',version:item.options[0].version};
      await assert.rejects(core.adminCall(actor.id,'issue',{...request,version:random()}),{status:409});
      await core.adminCall(actor.id,'issue',request);
      await assert.rejects(core.adminCall(actor.id,'issue',request),{status:409});
    }
    assert.equal((await repo.getCase(id)).status,defaultAuthorization?'already_paid':'approved');
    await core.recoverPayouts(e=>{throw e;});
    await check();
    assert.equal((await net.snapshot(address)).me.balance,before+6);
    const again=await post('appeals',{...payload,text:'Не пришли листики'});
    await check();
    assert.equal((await repo.getCase(again.json().id)).status,'already_paid');
    assert.equal((await net.snapshot(address)).me.balance,before+6);
  }
});
