import test from 'node:test';
import assert from 'node:assert/strict';
import {fork,spawn,execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {Wallet,Interface,randomBytes,hexlify} from 'ethers';
import {compile} from '../scripts/compile.mjs';
test('два аккаунта, перевод, повторный вход и восстановление после перезапуска',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pshik-local-'));
  const sock=createServer().listen(0,'127.0.0.1');await once(sock,'listening');
  const port=sock.address().port;sock.close();await once(sock,'close');
  const origin='http://127.0.0.1:'+port;
  const botKey=hexlify(randomBytes(32)), reviewKey=process.env.PSH_TEST_ARBITER_TOKEN || hexlify(randomBytes(32));
  const keys = { issuer: hexlify(randomBytes(32)), auditor: hexlify(randomBytes(32)), arbiter: reviewKey };
  let child;
  async function start(){
    child=fork('scripts/local.mjs',{silent:true,env:{...process.env,PORT:String(port),PSH_ISSUER_TOKEN:keys.issuer,PSH_AUDITOR_TOKEN:keys.auditor,PSH_EXTERNAL_ISSUER:'0',PSH_EXTERNAL_ARBITER:'0',PSH_EXTERNAL_AUDITOR:'0',PSH_ARBITER_MCP_TOKEN:'',PSH_AUDIT_GRACE_HOURS:'0',PSH_ARBITER_AUTO_MAX_PSH:'21',PSH_LOCAL_DATA:dir,HACK_COIN_API_TOKEN:botKey,PSH_ARBITER_TOKEN:reviewKey,PSH_ARBITER_URL:process.env.PSH_TEST_ARBITER_URL || ''}});
    await new Promise((ok,fail)=>{
      const timeout=setTimeout(()=>fail(Error('Истёк срок запуска')),60000);
      child.once('exit',code=>{clearTimeout(timeout);fail(Error('Сервер завершился: '+code));});
      child.stdout.on('data',data=>{if(data.toString().includes(origin)){clearTimeout(timeout);ok();}});
    });
  }
  async function stop(){if(child && child.exitCode===null){const exited=once(child,'exit');child.send('shutdown');await exited;}}
  t.after(async()=>{await stop();await fs.rm(dir,{recursive:true,force:true});});
  await start();
  assert.equal((await fetch(origin)).status,200);
  const api=async(user,method,...args)=>{
    const res=await fetch(origin+'/api',{method:'POST',headers:{origin,'content-type':'application/json',cookie:user.cookie||''},body:JSON.stringify({method,args})});
    const result=await res.json();if(!res.ok)throw Error(result.error);
    if(res.headers.has('set-cookie'))user.cookie=res.headers.get('set-cookie').split(';')[0];
    return result.result;
  };
  const make=async login=>{
    const wallet=Wallet.createRandom(),user={wallet,login,proof:hexlify(randomBytes(32)).slice(2)};
    const {message}=await api(user,'challenge',wallet.address);
    await api(user,'join',{login,name:login,group:'test',address:wallet.address,signature:await wallet.signMessage(message),
      proof:user.proof,keystore:await wallet.encrypt('test-password-9432')});
    return user;
  };
  const a=await make('alice'),b=await make('bob');
  const snapshot=u=>api(u,'snapshot',u.wallet.address);
  const first=await snapshot(a),second=await snapshot(b);
  assert.ok(first.me.active && second.me.active);
  const abi=new Interface((await compile()).abi);
  const raw=await a.wallet.signTransaction({to:first.contract,chainId:first.chainId,type:0,gasPrice:0,gasLimit:3000000,
    nonce:await api(a,'nonce',a.wallet.address),data:abi.encodeFunctionData('transfer',[b.wallet.address,7,hexlify(randomBytes(32))])});
  await api(a,'submit',raw);
  assert.equal((await snapshot(b)).me.balance,second.me.balance+7);
  assert.equal((await api(b,'snapshot',a.wallet.address)).me,null);
  await assert.rejects(api(b,'operator','mint',{amount:100}));
  // Use two independently authenticated wallets and the same HTTP interface as the bot.
  const rest=async(route,token,body,key)=>{
    const res=await fetch(origin+'/api/v1/'+route,{method:body?'POST':'GET',headers:{
      Authorization:'Bearer '+token,'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},
      body:body?JSON.stringify(body):undefined});
    return [res.status,await res.json()];
  };
  const id=101, ids={telegram_user_id:id,chat_id:id};
  const bal=()=>rest('wallet/balance?telegram_user_id='+id,botKey);
  assert.equal((await bal())[0],404);
  const {code}=await api(a,'telegramLink');
  assert.equal((await rest('links',botKey,{...ids,code}))[0],200);
  assert.equal((await rest('links',botKey,{...ids,code}))[0],422);
  assert.equal((await bal())[1].amount,first.me.balance-7);
  const [history]= (await rest('wallet/history?telegram_user_id=101',botKey))[1].items;
  const [siteHistory]=(await snapshot(a)).history;
  assert.equal(history.amount,-7);
  assert.deepEqual([history.tx,history.block,history.ref,history.counterparty_name],
    [siteHistory.tx,siteHistory.block,siteHistory.ref,siteHistory.counterpartyName]);
  assert.equal((await rest('arbiter/cases',botKey))[0],401);
  assert.equal((await rest('wallet/balance?telegram_user_id=101',reviewKey))[0],401);
  const order={...ids,text:'Заказ не выдали',topic:'order',ref:'12'};
  assert.equal((await rest('reports',botKey,order,'tg:101:order'))[0],201);
  const visibleOrder=(await api(a,'appeals'))[0];
  assert.deepEqual([visibleOrder.address,visibleOrder.topic,visibleOrder.ref,visibleOrder.text],
    [a.wallet.address,'order','12',order.text]);
  const telegramOrder=(await rest('reports?telegram_user_id=101',botKey))[1].items.find(item=>item.report_id===visibleOrder.id);
  assert.equal(telegramOrder.created_at,new Date(visibleOrder.createdAt*1000).toISOString());
  assert.equal(telegramOrder.text,order.text);
  const body={...ids,text:'Не пришли листики за участие',topic:'reward',ref:'0'};
  const catalog='reports/programs?telegram_user_id=101';
  assert.equal((await rest(catalog,reviewKey))[0],401);
  assert.equal((await rest('reports/programs?telegram_user_id=102',botKey))[0],404);
  const [available,programs]=await rest(catalog,botKey);
  assert.equal(available,200);
  assert.deepEqual(programs.items[0],{id:0,title:'Школа прототипирования · поток 2'});
  for (const program of [-1,programs.items.length,'0',false,null])
    assert.equal((await rest('reports',botKey,{...body,program},'bad-program'))[0],422);
  assert.equal((await rest('reports',botKey,{...order,program:0},'bad-topic'))[0],422);
  const [created,receipt]=await rest('reports',botKey,body,'tg:101:1');
  assert.equal(created,201);
  assert.deepEqual(await rest('reports',botKey,body,'tg:101:1'),[200,receipt]);
  assert.equal((await rest('reports',botKey,{...body,text:'Другое'},'tg:101:1'))[0],409);
  assert.equal((await rest('reports',botKey,{...body,program:0},'tg:101:1'))[0],409);
  assert.equal((await rest('arbiter/cases',reviewKey))[1].items.length,0);
  assert.ok((await api(a,'appeals')).some(item=>item.id===receipt.report_id));
  const webReport={address:a.wallet.address,topic:'reward',
    text:process.env.PSH_TEST_ARBITER_URL?'Не пришли листики за участие':'Спор с сайта'};
  await assert.rejects(api(a,'appeal',webReport), /Выберите мероприятие/);
  const webCase=await api(a,'appeal',{...webReport,program:0});
  if (process.env.PSH_TEST_ARBITER_URL) assert.equal(webCase.watchReceipt,true);
  assert.ok((await rest('reports?telegram_user_id=101',botKey))[1].items.some(item=>item.report_id===webCase.id));
  await assert.rejects(api(a,'caseAdmin','list'));
  await assert.rejects(api(a,'modelMetrics'));
  execFileSync(process.execPath,['scripts/admin.mjs','grant','bob'],{env:{...process.env,PSH_LOCAL_DATA:dir}});
  assert.ok((await api(b,'caseAdmin','list')).some(item=>item.id===receipt.report_id));
  await api(a,'submit',await a.wallet.signTransaction({to:first.contract,chainId:first.chainId,type:0,gasPrice:0,gasLimit:3000000,
    nonce:await api(a,'nonce',a.wallet.address),data:abi.encodeFunctionData('enroll',[0,1])}));
  const schedule=first.programs[0].sessions;
  const intervals=schedule.slice(0,2).map((s,i)=>[s.start,s.start+(i?120:90)*60]);
  const message=await api(a,'reportMessage',a.wallet.address,0,intervals);
  const report=await api(a,'report',{address:a.wallet.address,program:0,intervals,message,signature:await a.wallet.signMessage(message)});
  await assert.rejects(api(b,'operator','settle',{key:report.key}));
  const input={id:receipt.report_id,key:report.key};
  const application=await api(b,'caseAdmin','confirmReport',{key:report.key});
  assert.equal(application.analysis.agent,'issuer');
  assert.equal(application.status,'awaiting_approval');
  const calculation='По табелю 3 ч 30 мин по ставке 6 PSH/ч. Расчётная сумма 21 PSH.';
  assert.equal((await api(b,'caseAdmin','list')).find(c=>c.id===application.id).calculation,calculation);
  assert.ok(!(await api(a,'appeals')).some(item=>item.id===application.id));
  await api(b,'caseAdmin','confirm',input);
  if (!process.env.PSH_TEST_ARBITER_URL) await assert.rejects(api(b,'caseAdmin','approve',input));
  await assert.rejects(api(a,'caseAdmin','audit'));
  const check=await api(b,'caseAdmin','audit',{trigger:'scheduled'});
  assert.equal(check.trigger,'manual');
  assert.deepEqual([check.balanced,check.eligible,check.paid],[true,1,0]);
  assert.equal(check.issues[0].kind,'missing');
  assert.ok(check.issues[0].caseIds.includes(input.id));
  const evidence=(await rest('arbiter/cases/'+input.id,reviewKey))[1];
  assert.deepEqual(evidence.minutes,[90,120]);assert.equal(evidence.expected,21);
  const mcpRequests=async (requests,role='arbiter')=>{
    const mcp=spawn(process.execPath,['scripts/mcp.mjs'],{env:{...process.env,HACK_COIN_API_URL:origin,PSH_MCP_ROLE:role,PSH_MCP_TOKEN:keys[role]}});
    let out='';mcp.stdout.on('data',data=>{out+=data;});
    const mcpExit=once(mcp,'close');
    mcp.stdin.end(requests.map((r,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,...r})).join('\n')+'\n');
    assert.equal((await mcpExit)[0],0);
    return out.trim().split('\n').map(line=>JSON.parse(line).result);
  };
  const answers=await mcpRequests([
    {method:'initialize',params:{}},{method:'tools/list'},
    {method:'tools/call',params:{name:'get_evidence',arguments:{report_id:input.id}}}
  ]);
  assert.equal(answers[1].tools.length,7);assert.deepEqual(JSON.parse(answers[2].content[0].text),evidence);
  const request=(name,args={})=>({method:'tools/call',params:{name,arguments:args}});
  const issue=await mcpRequests([request('get_application',{report_id:application.id}),
    request('get_attendance',{report_id:application.id})],'issuer');
  assert.equal(JSON.parse(issue[0].content[0].text).program,0);
  assert.deepEqual(JSON.parse(issue[1].content[0].text).sessions,[5400,7200]);
  const audit=await mcpRequests([request('get_audit_snapshot'),
    request('get_related_cases',{audit_id:check.id,group:0})],'auditor');
  assert.equal(JSON.parse(audit[0].content[0].text).block,check.block);
  assert.equal(JSON.parse(audit[0].content[0].text).trigger,'manual');
  const [historyResult]=await mcpRequests([request('get_audit_history')],'auditor');
  assert.deepEqual(JSON.parse(historyResult.content[0].text).items.map(a=>a.trigger),['manual','startup']);
  assert.ok(JSON.parse(audit[1].content[0].text).case_ids.includes(input.id));
  const service='agents/arbiter/tools/';
  assert.equal((await rest(service+'list_cases',keys.issuer,{}))[0],401);
  assert.equal((await rest(service+'get_application',reviewKey,{report_id:application.id}))[0],403);
  assert.equal((await rest(service+'get_evidence',reviewKey,{report_id:application.id}))[0],403);
  const route='arbiter/cases/'+input.id+'/recommendation';
  const review={revision:evidence.revision,outcome:'recommend_payment',source:'stub',explanation:'Подтверждено 210 минут, положен 21 PSH.'};
  assert.equal((await rest(route,reviewKey,{...review,revision:'old'}))[0],409);
  if (process.env.PSH_TEST_ARBITER_URL) {
    const metrics=await api(b,'modelMetrics');
    assert.ok(metrics.queue.completed>=5);
    assert.equal(metrics.source,'local');
    let status;
    for (let attempt=0;attempt<360;attempt++){
      const reports=(await rest('reports?telegram_user_id=101',botKey))[1].items;
      status=reports.find(r=>r.report_id===input.id)?.status;
      if (status && status!=='in_review') break;
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.equal(status,'awaiting_approval');
  }else {
    const [submitted]=await mcpRequests([{method:'tools/call',params:{
      name:'submit_recommendation',arguments:{report_id:input.id,revision:evidence.revision,
        outcome:review.outcome,explanation:review.explanation}
    }}]);
    assert.equal(submitted.isError,undefined,submitted.content[0].text);
    assert.deepEqual(JSON.parse(submitted.content[0].text),{
      report_id:input.id,revision:evidence.revision,status:'awaiting_approval'
    });
  }
  assert.equal((await bal())[1].amount,first.me.balance-7);
  const payouts=await Promise.all(Array.from({length:5},()=>api(b,'caseAdmin','approve',input)));
  const [payout]=payouts;
  assert.ok(payouts.every(p=>p.status==='approved' && p.tx===payout.tx));
  assert.equal(payout.amount,21);assert.equal(payout.status,'approved');
  assert.equal((await api(a,'appeals')).find(c=>c.id===input.id).calculation,calculation);
  assert.equal((await rest('reports?telegram_user_id=101',botKey))[1].items.find(c=>c.report_id===input.id).calculation,calculation);
  if (process.env.PSH_TEST_ARBITER_URL) {
    const late=(await rest('reports?telegram_user_id=101',botKey))[1].items.find(r=>r.report_id===webCase.id);
    assert.deepEqual([late.status,late.amount,late.tx],['already_paid',21,payout.tx]);
    assert.ok(late.revision);
  }
  assert.equal((await api(b,'caseAdmin','approve',input)).tx,payout.tx);
  assert.deepEqual((await rest(service+'get_operation',reviewKey,{report_id:input.id}))[1],
    {paid:true,amount:21,tx:payout.tx});
  const related=(await api(b,'caseAdmin','list')).find(c=>c.id===application.id);
  assert.deepEqual([related.status,related.tx],['already_paid',payout.tx]);
  if (!process.env.PSH_TEST_ARBITER_URL) {
    await api(b,'caseAdmin','confirm',{id:webCase.id,key:report.key});
    const pending=(await rest('reports?telegram_user_id=101',botKey))[1].items.find(c=>c.report_id===webCase.id);
    assert.equal(pending.status,'waiting_member');
    assert.match(pending.question,/Уточните/);
    const reply={id:webCase.id,revision:pending.revision,text:'Мне засчитали только час'};
    await assert.rejects(api(b,'replyToCase',reply));
    assert.equal((await rest('reports/reply',botKey,{...ids,...reply}))[1].status,'needs_review');
    assert.equal((await rest('reports/reply',botKey,{...ids,...reply}))[0],409);
    assert.equal((await api(a,'appeals')).find(c=>c.id===webCase.id).followup.text,reply.text);
    await assert.rejects(api(b,'caseAdmin','approve',{id:webCase.id}));
    const duplicate=await api(a,'appeal',{...webReport,text:'Не пришли монеты за участие',program:0});
    await api(b,'caseAdmin','confirm',{id:duplicate.id,key:report.key});
    const [item]=(await rest(service+'list_cases',reviewKey,{}))[1].items;
    assert.equal(item.report_id,duplicate.id);
    assert.equal(item.paid,true);
    const [accepted]=await rest(service+'submit_recommendation',reviewKey,{
      report_id:item.report_id,revision:item.revision,outcome:'already_paid',explanation:'Есть квитанция',
    });
    assert.equal(accepted,200);
    const closed=(await api(a,'appeals')).find(c=>c.id===duplicate.id);
    assert.deepEqual([closed.status,closed.amount,closed.tx],['already_paid',21,payout.tx]);
  }
  const after=await api(b,'caseAdmin','audit');
  assert.deepEqual([after.eligible,after.paid,after.issues],[1,1,[]]);
  await stop();await start();
  assert.equal((await rest('arbiter/cases/'+input.id,reviewKey))[1].report_id,input.id);
  if (process.env.PSH_TEST_ARBITER_URL) {
    assert.equal((await rest('reports?telegram_user_id=101',botKey))[1].items.find(r=>r.report_id===input.id).status,'approved');
  }
  assert.equal((await bal())[1].amount,first.me.balance-7+21);
  if(process.env.PSH_TEST_TELEGRAM_RUNNER) {
    const telegram=spawn(process.env.PSH_TEST_PYTHON,[process.env.PSH_TEST_TELEGRAM_RUNNER],{
      env:{...process.env,PSH_TEST_URL:origin,PSH_TEST_BOT_TOKEN:botKey,
        PSH_TEST_BALANCE:String(first.me.balance-7+21),PSH_TEST_TX:history.tx},
      stdio:'inherit'
    });
    assert.equal((await once(telegram,'exit'))[0],0);
  }
  assert.equal((await snapshot(a)).me,null);
  await assert.rejects(api(a,'account',{login:'alice',proof:'wrong'}));
  const {keystore}=await api(a,'account',{login:'alice',proof:a.proof});
  const restored=await Wallet.fromEncryptedJson(keystore,'test-password-9432');
  const {message:challenge}=await api(a,'challenge',restored.address);
  await api(a,'join',{address:restored.address,signature:await restored.signMessage(challenge)});
  assert.equal((await snapshot(a)).me.balance,first.me.balance-7+21);
  assert.equal((await snapshot(a)).me.profile.name,'alice');
  assert.equal((await api(a,'appeals')).find(c=>c.id===input.id).status,'approved');
  if (process.env.PSH_TEST_TELEGRAM_RUNNER && process.env.PSH_TEST_EXPECT_CHAT) {
    const contested=(await api(a,'appeals')).find(c=>c.source==='telegram' && c.disputedReceipt?.tx===payout.tx);
    assert.equal(contested.status,'needs_review');
    assert.equal(contested.followup.text,'Оспариваю время');
  }
  if (process.env.PSH_TEST_ARBITER_URL) {
    const unclear=await api(a,'appeal',{...webReport,text:'Вопрос по мероприятию',program:0});
    assert.equal(unclear.status,'waiting_member');
    const clarify={...ids,id:unclear.id,revision:unclear.question.revision,text:'Не пришли мои листики'};
    const [replyStatus,found]=await rest('reports/reply',botKey,clarify);
    assert.equal(found.calculation,calculation);
    assert.deepEqual([replyStatus,found.status,found.tx,found.amount],[200,'already_paid',payout.tx,21]);
    assert.equal((await rest('reports/reply',botKey,clarify))[0],409);
    const objection=await api(a,'replyToCase',{id:unclear.id,revision:found.revision,text:'Нужно проверить часы'});
    assert.equal(objection.status,'needs_review');
    const repeat=await api(a,'appeal',{...webReport,text:'Не пришли монеты за участие',program:0});
    assert.deepEqual([repeat.status,repeat.tx,repeat.amount,repeat.analysis.matchedReceipt],
      ['already_paid',payout.tx,21,true]);
    const [status,ticket]=await rest('reports',botKey,{...body,ref:payout.tx},'tg:101:repeat');
    assert.equal(status,201);
    const resolved=(await api(a,'appeals')).find(c=>c.id===ticket.report_id);
    assert.deepEqual([resolved.status,resolved.tx],['already_paid',payout.tx]);
    await api(a,'submit',await a.wallet.signTransaction({to:first.contract,chainId:first.chainId,type:0,gasPrice:0,gasLimit:3000000,
      nonce:await api(a,'nonce',a.wallet.address),data:abi.encodeFunctionData('enroll',[1,1])}));
    const start1=first.programs[1].sessions[0].start;
    const shortIntervals=[[start1,start1+29*60]];
    const shortMessage=await api(a,'reportMessage',a.wallet.address,1,shortIntervals);
    await api(a,'report',{address:a.wallet.address,program:1,intervals:shortIntervals,message:shortMessage,
      signature:await a.wallet.signMessage(shortMessage)});
    const below=await api(a,'appeal',{...webReport,program:1,text:'Нет выплаты за участие в слёте'});
    assert.equal(below.status,'resolved');
    const code=below.ruleDecision.revision.slice(0,8);
    const [item]=(await rest('reports?telegram_user_id=101&reply_code='+code,botKey))[1].items;
    assert.match(item.resolution,/29 мин.*30 мин.*0 PSH/);
    assert.equal((await rest('reports/reply',botKey,{...ids,id:item.report_id,revision:item.revision,text:'Не учли смену'}))[1].status,'needs_review');
    assert.equal((await snapshot(a)).me.balance,first.me.balance-7+21);
    // A different program has an explicit per-version issuer authorization.
    // No administrator action follows the participant's claim.
    const {message:adminChallenge}=await api(b,'challenge',b.wallet.address);
    await api(b,'join',{address:b.wallet.address,signature:await b.wallet.signMessage(adminChallenge)});
    const program=4;
    await api(a,'submit',await a.wallet.signTransaction({to:first.contract,chainId:first.chainId,type:0,gasPrice:0,gasLimit:3000000,
      nonce:await api(a,'nonce',a.wallet.address),data:abi.encodeFunctionData('enroll',[program,1])}));
    const event=first.programs[program].sessions[0].start;
    const visits=[[event,event+3600]];
    const proof=await api(a,'reportMessage',a.wallet.address,program,visits);
    const pending=await api(a,'report',{address:a.wallet.address,program,intervals:visits,message:proof,
      signature:await a.wallet.signMessage(proof)});
    const grant={key:pending.key,authorization:{signature:pending.signature,amount:6}};
    await assert.rejects(api(a,'caseAdmin','confirmReport',grant));
    const issuer=await api(b,'caseAdmin','confirmReport',grant);
    assert.equal(issuer.authorization.amount,6);
    assert.equal((await snapshot(a)).me.balance,first.me.balance-7+21);
    const claim={...webReport,program,text:'Не пришли монеты за участие'};
    const batch=await Promise.all(Array.from({length:5},()=>api(a,'appeal',claim)));
    assert.ok(batch.every(c=>c.status==='already_paid' && c.tx===batch[0].tx && c.amount===6));
    const current=await snapshot(a);
    assert.equal(current.me.balance,first.me.balance-7+21+6);
    assert.equal(current.rewards.filter(r=>r.program===program).length,1);
    const executed=(await api(b,'caseAdmin','list')).find(c=>c.id===issuer.id);
    assert.equal(executed.status,'approved');
    assert.ok(batch.some(c=>c.id===executed.triggeredByClaim));
    assert.equal(executed.tx,batch[0].tx);
    const another=5;
    await api(a,'submit',await a.wallet.signTransaction({to:first.contract,chainId:first.chainId,type:0,gasPrice:0,gasLimit:3000000,
      nonce:await api(a,'nonce',a.wallet.address),data:abi.encodeFunctionData('enroll',[another,2])}));
    const slot=first.programs[another].sessions[0].start;
    const work=[[slot,slot+3600]];
    const message=await api(a,'reportMessage',a.wallet.address,another,work);
    const authorized=await api(a,'report',{address:a.wallet.address,program:another,intervals:work,message,
      signature:await a.wallet.signMessage(message)});
    await api(b,'caseAdmin','confirmReport',{key:authorized.key,
      authorization:{signature:authorized.signature,amount:10}});
    const question=await api(a,'appeal',{...webReport,program:another,text:'Есть вопрос по мероприятию'});
    assert.equal(question.status,'waiting_member');
    assert.equal((await snapshot(a)).me.balance,current.me.balance);
    const answer={...ids,id:question.id,revision:question.question.revision,text:'Не пришли монеты за участие'};
    const [http,settled]=await rest('reports/reply',botKey,answer);
    assert.deepEqual([http,settled.status,settled.amount],[200,'already_paid',10]);
    assert.equal((await rest('reports/reply',botKey,answer))[0],409);
    assert.equal((await snapshot(a)).me.balance,current.me.balance+10);
    const audited=await api(b,'caseAdmin','audit');
    assert.equal(audited.balanced,true);
    assert.equal(audited.issues.length,0);
  }
  await api(a,'logout');assert.equal((await snapshot(a)).me,null);
});
