import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { ethers } from 'ethers';
import network from '../scripts/network.cjs';
import attendance from '../scripts/attendance.cjs';
import seed from '../scripts/demo-seed.cjs';
import { compile } from '../scripts/compile.mjs';
import { integration } from '../scripts/integration.mjs';
import { agentLedger } from '../scripts/agents/ledger.mjs';
import { startChain, MNEMONIC, CHAIN_ID } from './helpers.mjs';

const database=process.env.PSH_TEST_DATABASE_URL;
const random=()=>randomBytes(32).toString('hex');
test('Fastify + PostgreSQL: verified receipts, reviewer isolation, MCP roles and restart',
  {timeout:process.env.PSH_TEST_CHECKS_LOAD==='1'?300000:120000,skip:!database && 'Set PSH_TEST_DATABASE_URL for a disposable database'},async t=>{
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
  const [student,reviewer]=net.roles.peers;
  for (const [i,w] of [student,reviewer].entries()) {
    const {me}=await net.snapshot(w.address);
    await repo.saveProfile(w.address,{name:'test'+i,group:'test',memberId:me.memberId,joinedAt:1700000000});

  }
  await repo.grantOperator(reviewer.address);
  const env={HACK_COIN_API_TOKEN:random(),PSH_ARBITER_TOKEN:random(),PSH_ARBITER_MCP_TOKEN:random(),
    PSH_ISSUER_TOKEN:random(),PSH_AUDITOR_TOKEN:random(),PSH_REVIEWERS:'{"0":[202],"1":[101,202]}'};
  if (process.env.PSH_TEST_LOCAL_CHAT==='1') {
    assert.ok(process.env.PSH_TEST_CHAT_TOKEN?.length>=32);
    env.PSH_CHAT_URL='http://127.0.0.1:4191';
    env.PSH_CHAT_TOKEN=process.env.PSH_TEST_CHAT_TOKEN;
  }
  Object.assign(process.env,env);
  delete process.env.PSH_TELEGRAM_LINK_TOKEN;
  const ledger=agentLedger(net,provider);
  const core=integration({repo,net,seed,env,ledger,data});
  const start=async()=>{
    http=await buildHttp({repo,net,core,ledger,data,port:4184,listenHost:'0.0.0.0',root:'dist',origin:'http://127.0.0.1:4184'});
    await http.app.ready();
  };
  await start();
  async function rest(route,body,expected=200,token=env.HACK_COIN_API_TOKEN,headers={}) {
    const response=await http.app.inject({method:body?'POST':'GET',url:'/api/v1/'+route,
      headers:{host:'127.0.0.1:4184',authorization:'Bearer '+token,...headers},payload:body});
    assert.equal(response.statusCode,expected,route+' '+response.body.slice(0,180));
    return response.json();
  }
  const keys={arbiter:env.PSH_ARBITER_MCP_TOKEN,auditor:env.PSH_AUDITOR_TOKEN,issuer:env.PSH_ISSUER_TOKEN};
  const tool=(role,name,args={},status=200,token=keys[role])=>rest('agents/'+role+'/tools/'+name,args,status,token);
  const member={telegram_user_id:101,chat_id:101};
  const admin={telegram_user_id:202,chat_id:202};
  const iface=new ethers.Interface(net.abi);
  const session=random(), other=random(), login=random();
  await repo.addSession(session,student.address);
  await repo.addSession(other,reviewer.address);
  const credentials=token=>({origin:'http://127.0.0.1:4184',cookie:'pshik_session='+token});
  const confirm=(body,code,token=login,headers=credentials(session))=>rest('links/confirm',body,code,token,headers);
  await confirm(member,503);
  process.env.PSH_TELEGRAM_LINK_TOKEN=login;
  await confirm(member,401,env.HACK_COIN_API_TOKEN);
  await confirm(member,403,login,{});
  await confirm(member,401,login,credentials(random()));
  await confirm({...member,chat_id:202},403);
  await confirm({...member,address:reviewer.address},422);
  assert.deepEqual(await confirm(member,200),{linked:true});
  await confirm(member,200);
  await confirm(admin,409);
  await confirm(member,409,login,credentials(other));
  await confirm(admin,200,login,credentials(other));
  assert.equal(await repo.linkedWallet(101),student.address);
  assert.equal(await repo.linkedWallet(202),reviewer.address);
  await rest('links',{...member,code:'disabled'},503);
  for (const [action,args] of [['enroll',[0,2]],['withdraw',[0]],['enroll',[0,1]]])
    await net.broadcast(await student.signTransaction({to:net.address,chainId:CHAIN_ID,type:0,gasPrice:0,gasLimit:1000000,
    nonce:await net.nonce(student.address),data:iface.encodeFunctionData(action,args)}));
  const snap=await net.snapshot(student.address);
  const {start:begin}=snap.programs[0].sessions[0];
  const intervals=[[begin-1800,begin+3600],[begin,begin+1800]];
  const message=net.reportMessage(student.address,0,intervals);
  const r=await net.report({program:0,address:student.address,intervals,message,signature:await student.signMessage(message)});
  await core.adminCall(reviewer.address,'confirmReport',{key:r.key});
  const [application]=(await tool('issuer','list_applications')).items;
  const ref={report_id:application.report_id,revision:application.revision};
  const id={report_id:ref.report_id};
  await tool('arbiter','get_evidence',id,403);
  await tool('issuer','get_attendance',id,401,keys.auditor);
  await tool('issuer','get_attendance',{...id,program:0},400);
  assert.equal((await tool('issuer','get_attendance',id)).seconds,3600);
  assert.equal((await tool('issuer','check_eligibility',ref)).eligible,true);
  await tool('issuer','submit_reward_proposal',{...ref,outcome:'already_paid',explanation:'no'},409);
  const proposal=await tool('issuer','submit_reward_proposal',{...ref,outcome:'recommend_payment',explanation:'Проверено'});
  assert.equal(proposal.status,'awaiting_approval');
  assert.equal((await net.snapshot(student.address)).me.balance,snap.me.balance);
  // Only test setup uses the existing administrator operation.
  const paid=await core.adminCall(reviewer.address,'approve',{id:ref.report_id});
  assert.equal(paid.amount,6);
  const before=await net.snapshot(student.address);
  const catalog=await rest('reports/programs?telegram_user_id=101');
  assert.equal(catalog.items[0].id,0);
  const claim={...member,program:0,topic:'reward',text:'За два часа отработки учтён только один'};
  await rest('reports',{...claim,program:999999},422);
  const headers={'idempotency-key':'test-hours'};
  const filed=await rest('reports',claim,201,undefined,headers);
  assert.deepEqual(await rest('reports',claim,200,undefined,headers),filed);
  await rest('reports',{...claim,program:1},409,undefined,headers);
  const cid=filed.report_id;
  const reports=(user,suffix='')=>rest('reports?telegram_user_id='+user+suffix);
  const mine=async()=> (await reports(101,'&report_id='+cid)).items[0];
  assert.deepEqual((await reports(202,'&report_id='+cid)).items,[]);
  const arb=(...args)=>tool('arbiter',...args);
  const [investigation]=(await arb('list_investigations')).items;
  const request={report_id:cid,revision:investigation.revision};
  const bundle=await arb('get_case_audit',request);
  assert.deepEqual(bundle.findings.flags,[]);
  assert.equal(bundle.findings.payments.confirmed,true);
  assert.equal(bundle.findings.budget.reconciled,true);
  for (const value of [student.address,r.signature,claim.text,r.member,paid.tx])
    assert.ok(!JSON.stringify(bundle).includes(value));
  const slice={...request,bundle_id:bundle.bundle_id};
  assert.equal((await arb('get_payment_history',slice)).data.credits.status,'matched');
  await arb('get_budget_status',{...slice,bundle_id:'bad'},409);
  // Drop only the derived view, keeping a real receipt, wallet credit and Reward log.
  const snapshot=net.snapshot;
  try {
    for (const mode of ['missing','seconds','amount','duplicate','no_credit']) {
      net.snapshot=async owner=>{
        const current=await snapshot(owner);
        const row=current.rewards[0];
        if (mode==='no_credit') return {...current,rewards:[],history:[]};
        const rewards=mode==='missing'?[]:mode==='duplicate'?[row,row]:[{...row,[mode]:row[mode]+1}];
        return {...current,rewards};
      };
      const {findings}=await arb('get_case_audit',request);
      if (['seconds','missing'].includes(mode)) {
        assert.equal(findings.payments.projection,'verified_from_receipt',mode);
        assert.equal(findings.payments.confirmed,true);
      } else {
        assert.ok(findings.flags.length,mode);
        assert.equal(findings.payments.confirmed,undefined);
      }
    }
  } finally {net.snapshot=snapshot;}
  const question=await mine();
  assert.equal(question.status,'in_review');
  assert.equal(question.time_breakdown.overlap,1800);
  assert.equal(question.time_breakdown.outside,1800);
  assert.equal(question.revision.length,64);
  assert.deepEqual((await reports(101,'&reply_code='+question.revision.slice(0,8))).items,[question]);
  const reply={...member,id:cid,revision:question.revision,text:'Работал до начала мероприятия'};
  await rest('reports/reply',{...reply,...admin},404);
  assert.equal((await rest('reports/reply',reply)).team_answered,false);
  await rest('reports/reply',reply,409);
  await rest('reviews?telegram_user_id=101',undefined,403);
  const [card]=(await rest('reviews?telegram_user_id=202')).items;
  assert.equal(card.report_id,cid);
  assert.equal(card.clarification,reply.text);
  // A transient read failure must not look like a completed review or an empty inbox.
  try {
    net.snapshot=async()=>{throw Error('offline');};
    const unavailable=await mine();
    assert.equal(unavailable.check_pending,true);
    assert.equal(unavailable.team_answered,undefined);
    for (const route of ['reviews','reviews/checks']) {
      const partial=await rest(route+'?telegram_user_id=202');
      assert.equal(partial.incomplete,true);
      assert.deepEqual(partial.items,[]);
    }
  } finally {net.snapshot=snapshot;}
  assert.equal((await mine()).team_answered,false);
  await http.app.close();
  await start();
  await arb('get_payment_history',slice,409);
  const answer={...admin,token:card.token,choice:'minutes',minutes:120};
  const results=await Promise.all([rest('reviews/reply',answer),rest('reviews/reply',answer)]);
  assert.deepEqual(results,[{recommendation:'check_timesheet'},{recommendation:'check_timesheet'}]);
  await rest('reviews/reply',{...answer,minutes:60},409);
  assert.equal((await mine()).team_advice,'check_timesheet');
  const audit=await tool('auditor','get_audit_snapshot');
  assert.equal(audit.payments,1);
  assert.equal(audit.issues,0);
  await tool('issuer','get_audit_snapshot',{},403);
  const [answered]=(await rest('reviews/answered?telegram_user_id=202')).items;
  assert.equal(answered.answer.minutes,120);
  const receipt=await rest('reports',{...claim,text:'Не пришли монеты за участие'},201);
  const [matched]=(await reports(101,'&report_id='+receipt.report_id)).items;
  assert.deepEqual(matched.matched_reward,{tx:paid.tx,amount:6});
  const two=await rest('reports',{...claim,text:'Не пришла награда за две площадки'},201);
  const [split]=(await reports(101,'&report_id='+two.report_id)).items;
  assert.equal(split.venue_program,0);
  assert.equal(split.matched_reward,undefined);
  const endpoint=await http.app.listen({host:'127.0.0.1',port:0});
  for (const [role,name] of [['auditor','get_audit_snapshot'],['issuer','list_applications'],['arbiter','list_investigations']]) {
    const child=spawn(process.execPath,['scripts/agents/mcp.mjs'],{env:{PATH:process.env.PATH,
      PSH_MCP_ROLE:role,PSH_MCP_TOKEN:keys[role],HACK_COIN_API_URL:endpoint}});
    const exit=once(child,'close');
    let out='';
    child.stdout.on('data',bytes=>{out+=bytes;});
    child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{}}})+'\n');
    assert.equal((await exit)[0],0);
    const result=JSON.parse(out).result;
    assert.ok(!result.isError);
    const value=JSON.parse(result.content[0].text);
    if (role==='auditor') assert.equal(value.payments,1);
    else assert.ok(Array.isArray(value.items));
  }
  async function checkBot(extra={}) {
    if (!process.env.PSH_TEST_PYTHON) return;
    const child=spawn(process.env.PSH_TEST_PYTHON,['-B','../tests/check_fastify.py'],{stdio:'inherit',
      env:{PATH:process.env.PATH,PSH_TEST_URL:endpoint,PSH_TEST_BOT_TOKEN:env.HACK_COIN_API_TOKEN,
        PSH_TEST_CONFIRM:login,PSH_TEST_SESSION:session,...extra}});
    assert.equal((await once(child,'close'))[0],0);
  }
  if (env.PSH_CHAT_URL) {
    await checkBot({PSH_TEST_CHAT_BALANCE:String(before.me.balance)});
    assert.equal((await net.snapshot(student.address)).block,before.block);
  }
  await checkBot();
  const rate=await rest('reports',{...claim,text:'Ставка ниже, чем обещали волонтёру'},201);
  const [changed]=(await reports(101,'&report_id='+rate.report_id)).items;
  assert.deepEqual(changed.registration_change,{before:2,after:1});
  assert.equal(changed.matched_reward,undefined);
  // The same payment can answer non-receipt but cannot settle a rate dispute.
  const confirmCase=async report_id=>{
    await core.adminCall(reviewer.address,'confirm',{id:report_id,key:r.key});
    const {revision}=await arb('get_evidence',{report_id});
    return {report_id,revision};
  };
  const clean=await confirmCase(receipt.report_id);
  const disputed=await confirmCase(rate.report_id);
  const operation=ref=>arb('get_operation',{report_id:ref.report_id});
  assert.equal((await operation(clean)).permitted,'already_paid');
  assert.equal((await operation(disputed)).permitted,null);
  await arb('submit_recommendation',{...disputed,outcome:'already_paid',explanation:'test'},409);
  await arb('submit_recommendation',{...clean,revision:'old',outcome:'already_paid',explanation:'test'},409);
  async function sweep(...flags) {
    const child=spawn(process.env.PSH_TEST_PYTHON,['-B','-m','arbiter_demo.fastify','arbiter',...flags],
      {cwd:'..',env:{PATH:process.env.PATH,HACK_COIN_API_URL:endpoint,PSH_MCP_TOKEN:keys.arbiter}});
    const exit=once(child,'close');
    let out='';
    child.stdout.on('data',bytes=>{out+=bytes;});
    child.stderr.pipe(process.stderr);
    const [exitCode]=await exit;
    const summary=JSON.parse(out);
    assert.equal(exitCode,0,'CLI returned '+summary.unavailable+' unavailable items');
    return summary;
  }
  if (process.env.PSH_TEST_PYTHON) {
    assert.equal((await sweep()).proposed,1);
    assert.equal((await repo.getCase(clean.report_id)).status,'in_review');
    assert.equal((await sweep('--apply')).applied,1);
    assert.equal((await sweep('--apply')).applied,0);
  } else {
    await arb('submit_recommendation',{...clean,outcome:'already_paid',explanation:'Подтверждена квитанция'});
  }
  assert.equal((await repo.getCase(clean.report_id)).status,'already_paid');
  const [closed]=(await reports(101,'&report_id='+clean.report_id)).items;
  assert.equal(closed.amount,6);
  assert.equal(closed.tx,paid.tx);
  assert.equal((await repo.getCase(disputed.report_id)).status,'in_review');
  // The participant's accepted text survives confirmation of the same signed
  // report. Old reviewer replies, buttons and used member codes do not.
  await confirmCase(cid);
  const reopened=await mine();
  assert.equal(reopened.clarification_received,true);
  assert.equal(reopened.team_answered,false);
  assert.equal(reopened.team_advice,'ask_duration');
  await rest('reviews/reply',answer,409);
  await rest('reports/reply',reply,409);
  const recheck=(await rest('reviews?telegram_user_id=202')).items.find(row=>row.report_id===cid);
  assert.equal(recheck.clarification,reply.text);
  assert.notEqual(recheck.token,card.token);
  assert.equal((await rest('reviews/reply',{...answer,token:recheck.token,minutes:60})).recommendation,'explain_record');
  assert.equal((await mine()).team_answered,true);

  assert.equal((await net.snapshot(student.address)).block,before.block);
  // A second participant earns a different amount on another program.
  // Confirm their claim first, then let the existing operator pay a separate
  // attendance case. The first claim's confirmed revision is now out of date.
  await repo.grantOperator(student.address);
  await net.broadcast(await reviewer.signTransaction({to:net.address,chainId:CHAIN_ID,type:0,gasPrice:0,gasLimit:1000000,
    nonce:await net.nonce(reviewer.address),data:iface.encodeFunctionData('enroll',[1,2])}));
  const secondStart=(await net.snapshot(reviewer.address)).programs[1].sessions[0].start;
  const secondIntervals=[[secondStart,secondStart+5400]];
  const secondMessage=net.reportMessage(reviewer.address,1,secondIntervals);
  const secondReport=await net.report({program:1,address:reviewer.address,intervals:secondIntervals,
    message:secondMessage,signature:await reviewer.signMessage(secondMessage)});
  const secondClaim={...admin,program:1,topic:'reward',text:'Мне не пришла награда за участие'};
  const second=await rest('reports',secondClaim,201);
  const secondId=second.report_id;
  const verifySecond=async caseId=>{
    await core.adminCall(student.address,'confirm',{id:caseId,key:secondReport.key});
    const {revision}=await arb('get_evidence',{report_id:caseId});
    return {report_id:caseId,revision};
  };
  const old=await verifySecond(secondId);
  await rest('arbiter/cases/'+secondId+'/recommendation',{revision:old.revision,outcome:'recommend_payment',
    explanation:'Только ролевой обработчик',source:'external'},409,env.PSH_ARBITER_TOKEN);
  assert.equal((await operation(old)).permitted,'recommend_payment');
  await core.adminCall(student.address,'confirmReport',{key:secondReport.key});
  const [payable]=(await tool('issuer','list_applications')).items;
  await tool('issuer','submit_reward_proposal',{report_id:payable.report_id,revision:payable.revision,
    outcome:'recommend_payment',explanation:'Тест второго табеля'});
  const settled=await core.adminCall(student.address,'approve',{id:payable.report_id});
  assert.equal(settled.amount,15);
  const paidBlock=(await net.snapshot(reviewer.address)).block;
  const readSecond=async id=>(await reports(202,'&report_id='+id)).items[0];
  const pending=await readSecond(secondId);
  assert.equal(pending.payment_revision_mismatch,true);
  assert.deepEqual(pending.matched_reward,{amount:15,tx:settled.tx});
  assert.deepEqual((await reports(101,'&report_id='+secondId)).items,[]);
  assert.deepEqual((await reports(202,'&report_id='+clean.report_id)).items,[]);
  assert.deepEqual((await rest('reviews/checks?telegram_user_id=101')).items.map(x=>[x.report_id,x.request]),
    [[secondId,{kind:'payment_revision',amount:15}]]);
  assert.ok(!(await rest('reviews/checks?telegram_user_id=202')).items.some(x=>x.report_id===secondId));
  // A full first page without document requests must not hide the older case.
  // Cases use second-resolution timestamps, then random IDs as a tie-breaker.
  const nextSecond=((await repo.getCase(secondId)).createdAt+1)*1000;
  if (Date.now()<nextSecond) await new Promise(resolve=>setTimeout(resolve,nextSecond-Date.now()+1));
  for (const text of ['Вопрос по семинару','Куда обратиться?','Как проверить участие?'])
    await rest('reports',{...secondClaim,text},201);
  for (const suffix of ['page=1&page=2','page=-1','page=0&reply_code=12345678','page=1&report_id='+secondId])
    await rest('reports?telegram_user_id=202&'+suffix,undefined,422);
  const sparse=await rest('reviews/checks?telegram_user_id=101');
  assert.equal(sparse.more,true);
  assert.deepEqual(sparse.items,[]);
  assert.equal((await rest('reviews/checks?telegram_user_id=101&page=1')).items[0].report_id,secondId);
  await checkBot({PSH_TEST_MISMATCH:'1'});
  if (process.env.PSH_TEST_CHECKS_LOAD==='1') {
    assert.ok(process.env.PSH_TEST_PYTHON,'Set PSH_TEST_PYTHON to run the aiogram load test');
    const beforeLoad=await ledger.rewardSnapshot();
    await checkBot({PSH_CHECKS_BURST:'1'});
    assert.deepEqual((await ledger.rewardSnapshot()).payments,beforeLoad.payments);
    assert.equal((await repo.getCase(secondId)).status,'in_review');
  }
  if (process.env.PSH_TEST_PYTHON) {
    // A full evidence export and the management suite can share one CPU in CI.
    // Keep this CLI check serial. The regular queue above still uses three workers.
    const audit=await sweep('--investigate','--workers','1');
    assert.equal((await sweep()).revision_mismatches,1);
    const row=audit.items.find(x=>x.report_id===secondId);
    assert.equal(audit.read_only,true);
    assert.equal(row.comparison,'reconfirm_required');
    assert.deepEqual(row.request,{kind:'payment_revision',amount:15});
  }
  const liveOperation=await operation(old);
  assert.equal(liveOperation.revision_mismatch,true);
  assert.equal(liveOperation.permitted,null);
  for (const outcome of ['recommend_payment','already_paid'])
    await arb('submit_recommendation',{...old,outcome,explanation:'Старая версия'},409);
  const secondCurrent=await verifySecond(secondId);
  assert.notEqual(secondCurrent.revision,old.revision);
  await arb('submit_recommendation',{...old,outcome:'already_paid',explanation:'Старая версия'},409);
  assert.equal((await operation(secondCurrent)).permitted,'already_paid');
  assert.equal((await readSecond(secondId)).payment_revision_mismatch,undefined);
  await arb('submit_recommendation',{...secondCurrent,outcome:'already_paid',explanation:'Сверено'});
  assert.equal((await readSecond(secondId)).tx,settled.tx);
  assert.deepEqual((await rest('reviews/checks?telegram_user_id=101')).items,[]);

  assert.deepEqual((await rest('reviews/checks?telegram_user_id=101&page=1')).items,[]);
  const neutral=await rest('reports',{...secondClaim,text:'Где моя награда?'},201);
  const initialQuestion=await readSecond(neutral.report_id);
  const clarified={...admin,id:neutral.report_id,revision:initialQuestion.revision,text:'Не пришли монеты за участие'};
  await rest('reports/reply',clarified);
  const accepted=await verifySecond(neutral.report_id);
  assert.equal((await readSecond(neutral.report_id)).clarification_received,true);
  assert.equal((await operation(accepted)).permitted,'already_paid');
  await rest('reports/reply',clarified,409);
  assert.equal((await net.snapshot(reviewer.address)).block,paidBlock);
  assert.equal((await net.snapshot(reviewer.address)).rewards.length,1);
  // The concrete issue may only appear in the participant's clarification.
  for (const [topic,text,choice,advice] of [
    ['duration','Засчитали только полтора часа','minutes','check_timesheet'],
    ['amount','Применили ставку посетителя','different','check_assignment'],
  ]) {
    const {report_id}=await rest('reports',{...secondClaim,text:'Нужна помощь'},201);
    const question=await readSecond(report_id);
    const previous={report_id,revision:question.revision};
    const initial=await arb('get_case_audit',previous);
    const clarified=await rest('reports/reply',{...admin,id:report_id,revision:question.revision,text});
    assert.equal(clarified.team_answered,false);
    assert.equal(clarified.matched_reward,undefined);
    await arb('get_role_history',{...previous,bundle_id:initial.bundle_id},409);
    const audit=await arb('get_case_audit',previous);
    assert.equal(audit.findings.next,topic==='duration'?'verify_attendance':'verify_assignment');
    if (topic==='duration') assert.equal(clarified.time_breakdown.credited,5400);
    const task=(await rest('reviews?telegram_user_id=101')).items.find(row=>row.report_id===report_id);
    assert.ok(task,report_id);
    assert.equal(task.subject,topic);
    assert.equal(task.clarification,text);
    const response=await rest('reviews/reply',{...member,token:task.token,choice,
      ...(choice==='minutes' && {minutes:120})});
    assert.equal(response.recommendation,advice);
    assert.equal((await readSecond(report_id)).team_advice,advice);
    assert.equal((await operation(await verifySecond(report_id))).permitted,null);
    // Re-confirmation invalidates the old answer. The next assertion must
    // target this case by id even when other cards share a timestamp.
    const reissued=(await rest('reviews?telegram_user_id=101')).items.find(row=>row.report_id===report_id);
    assert.equal(reissued.subject,topic);
    assert.notEqual(reissued.token,task.token);
    await rest('reviews/reply',{...member,token:task.token,choice:'manual'},409);
  }
  await repo.revokeOperator(student.address);
  await repo.revokeOperator(reviewer.address);
  await rest('reviews/answered?telegram_user_id=202',undefined,403);
  assert.equal((await repo.getCase(cid)).status,'in_review');
  const after=await net.snapshot(student.address);
  assert.equal(before.me.balance,after.me.balance);
  assert.equal(after.block,paidBlock);

  // The new backend publishes the reserve separately from the timesheet.
  const events=managedEvents({data,repo,net,core,attendance,seedCount:seed.programs.length});
  const actor=await data.bootstrapAdmin('fixture','Fixture',random());
  const created=await events.save(null,{title:'Тест ставки',description:'Проверка',location:'Кампус',
    organizer:'Клуб',rules:'Правила',starts_at:'2024-01-01T10:00:00Z',ends_at:'2024-01-01T12:00:00Z',
    budget_psh:0,status:'published',roles:[{name:'Техник',rate_psh:10,seats:2}]},actor.id);
  const program=created.chain_program_id;
  assert.equal(created.budget_psh,40);
  await net.broadcast(await student.signTransaction({to:net.address,chainId:CHAIN_ID,type:0,gasPrice:0,gasLimit:1000000,
    nonce:await net.nonce(student.address),data:iface.encodeFunctionData('enroll',[program,1])}));
  const shift=Date.parse(created.starts_at)/1000;
  const visits=[[shift,shift+3600]];
  const signed=net.reportMessage(student.address,program,visits);
  await net.report({program,address:student.address,intervals:visits,message:signed,signature:await student.signMessage(signed)});
  const managed=await rest('reports',{...claim,program},201);
  const investigationForEvent=(await arb('list_investigations')).items.find(x=>x.report_id===managed.report_id);
  const readBudget=async()=> (await arb('get_case_audit',{report_id:managed.report_id,
    revision:investigationForEvent.revision})).findings;
  const live=await readBudget();
  assert.deepEqual(live.flags,[]);
  assert.deepEqual(live.budget.publication,{status:'matched',reserved:40});
  assert.equal(live.budget.available,40);
  // The issuer must apply the same cross-program check as settlement.
  const listReports=repo.listReports;
  repo.listReports=async member=>[...await listReports(member),
    {key:'other',status:'paid',member:r.member,intervals:visits}];
  try {assert.deepEqual((await readBudget()).flags,['attendance_conflict']);}
  finally {repo.listReports=listReports;}
  // A stale event copy must not be used to suggest a payment or a budget top-up.
  await db.pool.query('UPDATE events SET budget_psh = 39 WHERE id = $1',[created.id]);
  assert.deepEqual((await readBudget()).flags,['publication_conflict']);

  const status=()=>rest('student/telegram',null,200,login,credentials(session));
  const link=await status();
  assert.equal(link.linked,true);
  const oldBinding=await rest('subscriptions/current?telegram_user_id=101');
  await rest('subscriptions',{...member,...oldBinding,state:{rewards:[paid.tx]}});
  assert.equal((await rest('subscriptions')).items.length,1);
  await repo.assignReviewer(program,101,actor.id,true);
  assert.ok((await repo.reviewPrograms(101)).has(program));
  const unlink=async(signer,expected)=>rest('student/telegram/unlink',
    {signature:await signer.signMessage(link.message)},expected,login,credentials(session));
  await unlink(reviewer,403);
  await unlink(student,200);
  assert.equal((await rest('subscriptions')).items.length,0);
  assert.equal((await repo.reviewPrograms(101)).size,0);
  await rest('wallet/balance?telegram_user_id=101',null,404);
  await confirm(member,401);
  const fresh=random();
  await repo.addSession(fresh, student.address);
  await confirm(member,200,login,credentials(fresh));
  await rest('student/telegram/unlink',{signature:await student.signMessage(link.message)},403,login,credentials(fresh));
  await rest('subscriptions',{...member,...oldBinding,state:{rewards:[]}},409);
});
