import { once } from 'node:events';
import { spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ethers } from 'ethers';
import network from '../scripts/network.cjs';
import attendance from '../scripts/attendance.cjs';
import seed from '../scripts/seed.cjs';
import { compile } from '../scripts/compile.mjs';
import { integration } from '../scripts/integration.mjs';
import { inspect } from '../scripts/agents/analysis.mjs';
import { agentLedger } from '../scripts/agents/ledger.mjs';
import { startChain, MNEMONIC, CHAIN_ID } from './helpers.mjs';

const database=process.env.PSH_TEST_DATABASE_URL;
const random=()=>randomBytes(32).toString('hex');
const modes=[
  {authorized:false},
  {authorized:true},
  {authorized:true,expanded:true,venueGrant:false},
  {authorized:true,expanded:true,venueGrant:true},
];
for (const {authorized,expanded,venueGrant} of modes) test(expanded
  ? 'Twenty disputes with additional evidence and participant actions, venue grant = '+venueGrant
  : 'Twenty participant disputes with managed events, prior authorization = '+authorized,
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
  const scenarios=await fixtures('disputes-v1'), replies=await fixtures('autonomy-replies-v1');
  const plan=await fixtures('autonomy-v2');
  const student=ethers.Wallet.createRandom(), address=student.address;
  const {message}=await net.challenge(address);
  const {memberId}=await net.join({address,name:'Иван Петров',signature:await student.signMessage(message)});
  await repo.telegramLink(101,address);
  const actor=await data.bootstrapAdmin('fixture','Fixture',random());
  const env={HACK_COIN_API_TOKEN:random(),PSH_ARBITER_TOKEN:random()};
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
  const endpoint=expanded && process.env.PSH_TEST_PYTHON && await http.app.listen({host:'127.0.0.1',port:0});
  async function telegram(fields) {
    const child=spawn(process.env.PSH_TEST_PYTHON,['-B','../tests/test_journal.py'],{stdio:'inherit',
      env:{PATH:process.env.PATH,PSH_TEST_BOT_TOKEN:env.HACK_COIN_API_TOKEN,PSH_TEST_URL:endpoint,...fields}});
    assert.equal((await once(child,'close'))[0],0);
  }
  const records=[];
  const extra={id:'venue',minutes:60,rate:6,amount:6,receipts:[6]};
  const programs=scenarios.slice();
  let second;
  const author=uid=>({telegram_user_id:uid,chat_id:uid});
  if (expanded) {
    for (const uid of [202,303]) {
      const account=ethers.Wallet.createRandom();
      const challenge=await net.challenge(account.address);
      await net.join({address:account.address,name:'Ответственный '+uid,signature:await account.signMessage(challenge.message)});
      await repo.telegramLink(uid,account.address);
    }
    programs.splice(programs.findIndex(x=>x.id==='D16'),0,extra);
  }
  for(const [i,s] of programs.entries()){
    const day=s===extra?scenarios.length+1:scenarios.indexOf(s)+1;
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
    if(s.id==='D09'){
      // Modern managed programs reject this submission. Import a historical signed row.
      await assert.rejects(submit(),/оплачиваемый интервал/);
      await repo.saveReport({key,address,member:memberId,program,role:1,intervals,signature,perSession:[1740],
        seconds:1740,expected:0,status:'pending',submittedAt:shift+1800});
    } else assert.equal((await submit()).expected,s.amount);
    if(s.receipts.length || s.recordedPaid){
      const read=ledger.rewardSnapshot;
      if (s.id==='D05') ledger.rewardSnapshot=async()=>{throw Error('offline');};
      let proposal=await events.attendanceAction(actor.id,'confirm',key,undefined,event.id);
      if (s.id==='D05') {
        ledger.rewardSnapshot=read;
        assert.equal(proposal.status,'in_review');
        const restarted=integration({repo,net,seed,env,ledger,provider,data});
        await restarted.retryIssuer(e=>{throw e;});
        proposal=await repo.getCase(proposal.id);
      }
      assert.equal(proposal.status,'awaiting_approval',s.id);
      const paid=await events.attendanceAction(actor.id,'pay',key,undefined,event.id);
      assert.equal(paid.amount,s.amount);
    }
    if (s===extra) { second=program; continue; }
    if (expanded && ['D12','D13'].includes(s.id)) {
      const period=date+(s.id==='D12'?' 14:00 16:00':' 15:00 16:15');
      const row={program,period,kind:'visit',wallet:address,role:1,version:0,complete:true};
      const submit=(uid,items,status=200)=>rest('reviews/records',{...author(uid),items},status);
      await submit(202,[row],403);
      await repo.assignReviewer(program,202,actor.id,true);
      await repo.assignReviewer(program,101,actor.id,true);
      await submit(101,[row],403);
      await submit(202,[row,{...row,kind:'assignment',role:3}],422);
      await submit(202,[{...row,complete:false}],422);
      if (endpoint && s.id==='D12') await telegram({PSH_JOURNAL:['visit',program,address,1,period,0].join(' ')});
      else assert.deepEqual((await submit(202,[row])).versions,[1]);
      await submit(202,[row],409);
      if (s.id==='D13') {
        await repo.assignReviewer(program,303,actor.id,true);
        const assignment={...row,kind:'assignment'};
        await submit(303,[assignment]);
        await submit(303,[{...assignment,version:1,revoke:true}]);
        await submit(303,[{...assignment,version:2}]);
      }
    }
    if (authorized && (plan.confirmed_before_filing.includes(s.id) || venueGrant && s.id==='D16')) {
      const proposed=await core.adminCall(actor.id,'confirmEventReport',{key,program});
      assert.equal(proposed.status,'awaiting_approval');
      await core.adminCall(actor.id,'authorizeMissing',{id:proposed.id,revision:proposed.evidence.revision,enabled:true});
    }
    const {report_id:id}=await rest('reports',{...member,text:s.text,topic:'reward',program},201);
    const reply=replies.find(x=>x.id===s.id);
    if(reply){
      const [question]=(await rest('reports?telegram_user_id=101&report_id='+id)).items;
      await rest('reports/reply',{...member,id,revision:question.revision,text:reply.answer});
    }
    records.push({s,program,id,key});
  }
  // Ganache cannot emit two rewards for a member/program. Inject contradictions
  // only at the read boundary, preserving the original receipts and balances.
  const snapshot=net.snapshot, rewards=ledger.rewardSnapshot;
  const before=await snapshot(address);
  const source=await rewards();
  const page=async query=>(await rest('subscriptions/rewards?telegram_user_id=101&'+query)).items;
  const first=await page('after=start');
  assert.equal(first.length,10);
  const next=await page('after='+first[0].tx);
  assert.equal(next.length+first.length,source.payments.length);
  assert.deepEqual(await page('tx='+first[9].tx),[first[9]]);
  assert.deepEqual(await page('after='+next[0].tx),[]);
  const byProgram=p=>programs[p];
  net.snapshot=async a=>{
    const v=structuredClone(await snapshot(a));
    v.rewards=v.rewards.filter(x=>!byProgram(x.program).recordedPaid);
    for(const row of v.rewards) if(byProgram(row.program).receiptMinutes) row.seconds=byProgram(row.program).receiptMinutes*60;
    for(const {program,s} of records) if(s.budget) v.programs[program].left=s.budget;
    return v;
  };
  ledger.rewardSnapshot=async()=>{
    const v=await rewards();
    return {...v,payments:v.payments.flatMap(x=>byProgram(x.program).receipts.length
      ?byProgram(x.program).receipts.map((amount,i)=>({...x,amount,tx:i?ethers.id('conflicting transaction'):x.tx})): [x])};
  };
  const disputed=records.filter(({s})=>['D10','D11'].includes(s.id));
  const exported=await ledger.rewardSnapshot();
  for (const {id,key,program,s} of disputed) {
    const original=source.payments.filter(x=>x.program===program);
    const rows=exported.payments.filter(x=>x.program===program);
    assert.deepEqual(original.map(x=>x.amount),[s.amount]);
    assert.deepEqual(rows.map(x=>x.amount),s.receipts);
    assert.notDeepEqual(rows,original);
    assert.equal(new Set(rows.map(x=>x.tx)).size,rows.length);
    const facts=await inspect(await repo.getCase(id),await repo.getReport(key),net,ledger,data);
    assert.ok(facts.flags.includes(s.id==='D10'?'amount_conflict':'distinct_transactions'));
    assert.equal(facts.payments.confirmed,undefined);
  }
  const run=()=>core.reconcileClaims(e=>{throw e;});
  // The Fastify writer serializes settlement, while independent read-only sweeps
  // may race to close a receipt claim. Exercise both cases.
  const parallel=authorized ? [await run(),0] : await Promise.all([run(),run()]);
  assert.equal(await run(),0);
  const results={};
  for(const {id,s,key} of records){
    const c=await repo.getCase(id);
    results[s.id]=c.status;
    if(c.status==='already_paid'){
      assert.equal(c.tx,(await repo.getReport(key)).tx);
      assert.equal(c.amount,s.amount);
    }
  }
  t.diagnostic(JSON.stringify(results));
  const paid=['D05','D06','D07','D08','D10','D11','D14','D15','D18'];
  if(authorized) paid.push('D01','D02','D03','D04','D17');
  for(const [id,status] of Object.entries(results))
    assert.equal(status,paid.includes(id)?'already_paid':id==='D09'?'resolved':'in_review',id);
  assert.equal(parallel[0]+parallel[1],paid.length+1);
  const restarted=integration({repo,net,seed,env,ledger,provider,data});
  assert.equal(await restarted.reconcileClaims(e=>{throw e;}),0);
  const after=await snapshot(address);
  const unchanged=await ledger.rewardSnapshot();
  for (const {id,key,program,s} of disputed) {
    const report=await repo.getReport(key);
    const audit=await repo.getSetting('receipt-export:'+id);
    assert.equal(audit.kind,s.id==='D10'?'amount':'extra_hash');
    assert.ok(audit.originalFlags.includes('wallet_credit_conflict'));
    assert.equal(audit.proof.tx,report.tx);
    assert.equal(audit.proof.amount,s.amount);
    assert.deepEqual(audit.exported.map(x=>x.amount),s.receipts);
    assert.equal(audit.spent,s.amount);
    assert.equal(audit.left,before.programs[program].left);
    assert.equal(after.programs[program].left,audit.left);
    assert.equal((await rewards()).payments.filter(x=>x.program===program).length,1);
    assert.deepEqual(unchanged.payments.filter(x=>x.program===program),exported.payments.filter(x=>x.program===program));
    const resolutions=await db.pool.query('SELECT actor, reason FROM case_resolutions WHERE case_id=$1',[id]);
    assert.equal(resolutions.rowCount,1);
    assert.equal(resolutions.rows[0].actor,'arbiter');
    const [item]=(await rest('reports?telegram_user_id=101&report_id='+id)).items;
    assert.equal(item.resolution,resolutions.rows[0].reason);
    assert.match(item.resolution,/выгрузке/);
    assert.equal(item.tx,report.tx);
    assert.equal(item.amount,s.amount);
  }
  if (expanded) {
    const idOf=name=>records.find(row=>row.s.id===name).id;
    const card=async name=>(await rest('reports?telegram_user_id=101&report_id='+idOf(name))).items[0];
    const verify=(token,status=200)=>rest('reports/choice',{...member,token},status);
    const click=(await card('D20')).receipt_choices.receipt;
    assert.equal((await verify(click)).amount,6);
    await verify(click,409);
    for (const [name,text] of [['D12','2024-01-12 14:00 16:00'],['D13','проверить роль']]) {
      const item=await card(name);
      await rest('reports/reply',{...member,id:item.report_id,revision:item.revision,text});
    }
    assert.equal(await run(),2);
    assert.match((await card('D12')).resolution,/Вне расписания 60 мин/);
    assert.match((await card('D13')).resolution,/роли № 1 подтверждены/);
    const actualBefore=await rewards();
    const first=await card('D16');
    assert.equal(first.status,'in_review');
    assert.equal((await snapshot(address)).programs[first.venue_program].left,36);
    const venue={id:first.report_id,token:first.venue_token};
    const body={...member,venue,program:second,topic:'reward',text:'Не пришли листики'};
    const staleKey='venue-choice:'+first.report_id;
    const valid=await repo.getSetting(staleKey);
    await repo.setSetting(staleKey,{...valid,expires:0});
    await rest('reports',body,409);
    venue.token=(await card('D16')).venue_token;
    assert.notEqual(venue.token,valid.token);
    await rest('reports',{...body,venue:{...venue,token:'a'.repeat(32)}},409);
    await rest('reports',{...body,program:first.venue_program},409);
    if (endpoint) {
      await telegram({PSH_FIRST:first.report_id});
    } else {
      await rest('reports',body,201);
      assert.equal(await run(),0);
      const confirm={...member,id:first.report_id,token:(await card('D16')).venue_confirm};
      await rest('reports/venues',confirm);
    }
    await rest('reports',body,409);
    const pair=await repo.disputes.pair(first.report_id);
    assert.ok(pair.confirmed_at);
    const confirm={...member,id:first.report_id,token:pair.selection.token};
    await rest('reports/venues',{...confirm,...author(202)},409);
    await rest('reports/venues',confirm,409);
    assert.equal(await run(),0); // Corrupt 2 PSH projection cannot authorize a payment.
    assert.equal((await card('D16')).status,'in_review');
    assert.equal((await snapshot(address)).me.balance,after.me.balance);
    // Re-read the real contract after the faulty view was detected.
    net.snapshot=snapshot;
    if (!venueGrant) {
      assert.equal(await restarted.reconcileClaims(e=>{throw e;}),0);
      assert.equal(await run(),0);
      const current=await card('D16');
      assert.equal(current.status,'in_review');
      assert.match(current.venue_note,/Нет действующего предварительного разрешения/);
      assert.equal((await repo.getCase(pair.second_case)).status,'in_review');
      assert.equal((await snapshot(address)).me.balance,after.me.balance);
      assert.deepEqual((await rewards()).payments,actualBefore.payments);
      const statuses={};
      for (const {id,s} of records) statuses[s.id]=(await repo.getCase(id)).status;
      assert.deepEqual(statuses,{...results,D12:'resolved',D13:'resolved',D20:'already_paid'});
      t.diagnostic('With original grants and additional evidence: 18/20. D16 and D19 open.');
      return;
    }
    assert.equal(await restarted.reconcileClaims(e=>{throw e;}),1);
    assert.equal(await run(),0);
    assert.equal((await snapshot(address)).me.balance,after.me.balance+6);
    assert.equal((await rewards()).payments.length,actualBefore.payments.length+1);
    assert.match((await card('D16')).resolution,/Обе выплаты подтверждены/);
    assert.equal((await repo.getCase(pair.second_case)).status,'resolved');
    const final={};
    for (const {id,s} of records) final[s.id]=(await repo.getCase(id)).status;
    assert.deepEqual(final,{...results,D12:'resolved',D13:'resolved',D16:'resolved',D20:'already_paid'});
    assert.equal((await db.pool.query('SELECT * FROM case_resolutions WHERE case_id = ANY($1)',[
      ['D12','D13','D16','D20'].map(idOf)])).rowCount,4);
    t.diagnostic('Added prior evidence and authorization. 19/20, D19 open. Second venue counted once.');
    // Separate negative control after scoring: two hours actually eligible.
    const {program}=records.find(row=>row.s.id==='D12');
    const changed={kind:'visit',program,wallet:address,role:1,period:'2024-01-12 15:00 17:00',version:1,complete:true};
    await rest('reviews/records',{...author(202),items:[changed]});
    const {report_id:id}=await rest('reports',{...member,program,topic:'reward',text:'Мне не учли второй час'},201);
    const [item]=(await rest('reports?telegram_user_id=101&report_id='+id)).items;
    await rest('reports/reply',{...member,id,revision:item.revision,text:changed.period});
    assert.equal(await run(),0);
    // Enabling an external issuer earlier would disable the local recovery path under test.
    process.env.PSH_ISSUER_TOKEN=env.PSH_ISSUER_TOKEN=random();
    const corrections=async()=>{
      const res=await http.app.inject({method:'POST',url:'/api/v1/agents/issuer/tools/list_corrections',
        headers:{host:'127.0.0.1:4184',authorization:'Bearer '+env.PSH_ISSUER_TOKEN},payload:{}});
      assert.equal(res.statusCode,200);
      return res.json().items;
    };
    const [issue]=await corrections();
    assert.equal(issue.report_id,id);
    assert.equal(issue.difference,5);
    assert.equal((await repo.getCase(id)).status,'in_review');
    await rest('reviews/records',{...author(202),items:[{...changed,revoke:true,version:2}]});
    assert.deepEqual(await corrections(),[]);
    assert.equal(await run(),0);
    assert.equal((await snapshot(address)).me.balance,after.me.balance+6);
    return;
  }
  if (!authorized) {
    assert.deepEqual(await rewards(),source);
    assert.equal((await snapshot(address)).me.balance,before.me.balance);
    // Separate assisted phase. The organizer confirms five reports after filing.
    // Do not count these approvals as autonomous outcomes.
    const assisted=records.filter(({s})=>['D01','D02','D03','D04','D17'].includes(s.id));
    for (const {key,program} of assisted){
      const proposal=await core.adminCall(actor.id,'confirmEventReport',{key,program});
      assert.equal(proposal.status,'awaiting_approval');
      const approve=()=>core.adminCall(actor.id,'approve',{id:proposal.id});
      const attempts=await Promise.allSettled([approve(),approve()]);
      assert.ok(attempts.some(r=>r.status==='fulfilled' && r.value.status==='approved'));
      for (const r of attempts) if(r.status==='rejected') assert.equal(r.reason.status,409);
      assert.equal((await approve()).status,'approved');
    }
    assert.equal(await run(),5);
    assert.equal(await run(),0);
    for (const {id,key} of assisted) {
      const c=await repo.getCase(id);
      assert.equal(c.status,'already_paid');
      assert.equal(c.tx,(await repo.getReport(key)).tx);
    }
  }
  assert.equal((await rewards()).payments.length,source.payments.length+5);
  assert.equal((await rewards()).balanced,true);
  assert.equal((await snapshot(address)).me.balance,before.me.balance+40);
  const id=records[11].id;
  const decision={id,reason:'Второй час не подтверждён организатором.'};
  await repo.grantOperator(address);
  await assert.rejects(core.adminCall(address,'resolve',decision),{status:403});
  await assert.rejects(core.adminCall(actor.id,'resolve',{id}),{status:422});
  for(let i=0;i<2;i++) assert.equal((await core.adminCall(actor.id,'resolve',decision)).status,'resolved');
  await assert.rejects(core.adminCall(actor.id,'resolve',{id,reason:'Другая причина'}),{status:409});
  assert.equal((await rest('reports?telegram_user_id=101&report_id='+id)).items[0].resolution,decision.reason);
});
