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
const database = process.env.PSH_TEST_DATABASE_URL;
test('два аккаунта, перевод, арбитраж и сверка выплаты после перезапуска', {skip: database ? false : 'Укажите PSH_TEST_DATABASE_URL'}, async t=>{
  const {connectDb}=await import('../server/db.mjs');
  const schema='pshik_test_'+hexlify(randomBytes(8)).slice(2);
  const db=await connectDb({connectionString:database,schema});
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pshik-local-'));
  const sock=createServer().listen(0,'127.0.0.1');await once(sock,'listening');
  const port=sock.address().port;sock.close();await once(sock,'close');
  const origin='http://127.0.0.1:'+port;
  const botKey=hexlify(randomBytes(32)), reviewKey=process.env.PSH_TEST_ARBITER_TOKEN || hexlify(randomBytes(32));
  let child;
  async function start(){
    child=fork('test/local-node.mjs',{silent:true,env:{...process.env,PORT:String(port),PSH_PUBLIC_ORIGIN:origin,PSH_LOCAL_DATA:dir,DATABASE_URL:database,
      // This fixture intentionally exercises the three-tool legacy client.
      PSH_ARBITER_MCP_TOKEN:'',PSH_REVIEW_MODE:'',PSH_DB_SCHEMA:schema,PSH_DEMO_SEED:"1",HACK_COIN_API_TOKEN:botKey,PSH_ARBITER_TOKEN:reviewKey,PSH_ARBITER_URL:process.env.PSH_TEST_ARBITER_URL || ''}});
    await new Promise((ok,fail)=>{
      const timeout=setTimeout(()=>fail(Error('Истёк срок запуска')),60000);
      child.once('exit',code=>{clearTimeout(timeout);fail(Error('Сервер завершился: '+code));});
      child.stdout.on('data',data=>{if(data.toString().includes(origin)){clearTimeout(timeout);ok();}});
      child.stderr.on('data',data=>t.diagnostic(data.toString().trim()));
    });
  }
  async function stop(){if(child && child.exitCode===null){const exited=once(child,'exit');child.send('shutdown');await exited;}}
  t.after(async()=>{
    try {await stop();await fs.rm(dir,{recursive:true,force:true});} finally {
      try {await db.pool.query(`DROP SCHEMA "${schema}" CASCADE`);} finally {await db.close();}
    }
  });
  await start();
  assert.equal((await fetch(origin+'/health')).status,200);
  // The demo chain has fixtures without corresponding managed event IDs.
  // Inspect them over the test process IPC channel, never a public endpoint.
  async function fixture(user, method, ...args) {
    const response = once(child, 'message');
    child.send({ method, args, cookie: user.cookie });
    const [result] = await response;
    if (result.error) throw Error(result.error);
    return result.value;
  }
  async function student(user, path, body, expected = 200) {
    const response = await fetch(origin + '/api/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin, cookie: user.cookie || '', ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (response.headers.has('set-cookie')) user.cookie = response.headers.get('set-cookie').split(';')[0];
    const result = response.status === 204 ? null : await response.json();
    assert.equal(response.status, expected, path + ': ' + (result?.message || result?.code || ''));
    return result;
  }
  await student({}, 'student/wallet', undefined, 401);
  const make=async login=>{
    const wallet=Wallet.createRandom(),user={wallet,login,proof:hexlify(randomBytes(32)).slice(2)};
    const {message}=await student(user,'auth/challenge',{address:wallet.address});
    await student(user,'auth/register',{login,name:login,group:'test',address:wallet.address,signature:await wallet.signMessage(message),
      proof:user.proof,keystore:await wallet.encrypt('test-password-9432')});
    return user;
  };
  const a=await make('alice'),b=await make('bob');
  const snapshot=u=>fixture(u,'snapshot',u.wallet.address);
  const first=await snapshot(a),second=await snapshot(b);
  assert.ok(first.me.active && second.me.active);
  assert.equal(first.me.balance,164);
  assert.equal(second.me.balance,164);
  const abi=new Interface((await compile()).abi);
  assert.equal((await student(a, 'auth/me')).login, 'alice');
  await student(a, 'auth/logout', {}, 204);
  await student(a, 'auth/me', undefined, 401);
  const credentials = { login: a.login, proof: a.proof };
  await student(a, 'auth/keystore', { ...credentials, proof: '0'.repeat(64) }, 401);
  assert.ok((await student(a, 'auth/keystore', credentials)).keystore);
  const address = a.wallet.address;
  const challengeForLogin = await student(a, 'auth/challenge', { address });
  const signature = await a.wallet.signMessage(challengeForLogin.message);
  await student(a, 'auth/login', { address, signature });
  const prepared = await student(a, 'student/transfers/prepare', { to: b.wallet.address, amount: 7 });
  const transfer = { raw_transaction: await a.wallet.signTransaction(prepared) };
  await student(b, 'student/transfers/submit', transfer, 422);
  await student(a, 'student/transfers/submit', transfer);
  assert.equal((await student(a, 'student/transfers/submit', transfer)).repeated, true);
  const dashboard = await student(a, 'student/dashboard');
  assert.equal(dashboard.wallet.available, first.me.balance - 7);
  const historyPage = await student(a, 'student/transactions?kind=transfer&limit=1');
  const receiptPath = 'student/transactions/' + encodeURIComponent(historyPage.items[0].id);
  assert.equal((await student(a, receiptPath)).delta, -7);
  await student(b, receiptPath, undefined, 404);
  assert.equal((await snapshot(b)).me.balance,second.me.balance+7);
  assert.equal((await fixture(b,'snapshot',a.wallet.address)).me,null);
  await student(b,'admin/network',undefined,401);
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
  assert.equal((await fetch(origin+'/api',{method:'POST'})).status,404);
  assert.equal((await rest('links',botKey,{...ids,code:'123456'}))[0],503);
  await db.repo.transaction((tx)=>tx.telegramLink(id,first.me.address));
  const {rows:[codeRow]}=await db.pool.query(`INSERT INTO telegram_link_codes
    (id, wallet_address, telegram_user_id, code_mac, created_at)
    VALUES ('00000000-0000-0000-0000-000000000001', $1, $2, $3, '2026-01-01 00:00:00+00')
    RETURNING EXTRACT(EPOCH FROM (expires_at - created_at))::integer AS lifetime`,
  [first.me.address.toLowerCase(),id,Buffer.alloc(32)]);
  assert.equal(codeRow.lifetime,300);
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
  const visibleOrder=(await student(a,'student/appeals'))[0];
  assert.deepEqual([visibleOrder.address,visibleOrder.topic,visibleOrder.ref,visibleOrder.text],
    [a.wallet.address,'order','12',order.text]);
  const telegramOrder=(await rest('reports?telegram_user_id=101',botKey))[1].items.find(item=>item.report_id===visibleOrder.id);
  assert.equal(telegramOrder.created_at,new Date(visibleOrder.createdAt*1000).toISOString());
  assert.equal(telegramOrder.text,order.text);
  const body={...ids,text:'Не пришли листики за участие',topic:'reward',ref:'0'};
  const [created,receipt]=await rest('reports',botKey,body,'tg:101:1');
  assert.equal(created,201);
  assert.deepEqual(await rest('reports',botKey,body,'tg:101:1'),[200,receipt]);
  assert.equal((await rest('reports',botKey,{...body,text:'Другое'},'tg:101:1'))[0],409);
  assert.equal((await rest('arbiter/cases',reviewKey))[1].items.length,0);
  assert.ok((await student(a,'student/appeals')).some(item=>item.id===receipt.report_id));
  const webReport={topic:'reward',text:'Спор с сайта'};
  assert.match((await student(a,'student/appeals',webReport,422)).message, /Выберите мероприятие/);
  const webCase=await student(a,'student/appeals',{...webReport,program:0});
  assert.ok((await rest('reports?telegram_user_id=101',botKey))[1].items.some(item=>item.report_id===webCase.id));
  await assert.rejects(fixture(a,'caseAdmin','list'));
  execFileSync(process.execPath,['scripts/admin.mjs','grant','bob'],{env:{...process.env,DATABASE_URL:database,PSH_DB_SCHEMA:schema}});
  assert.ok((await fixture(b,'caseAdmin','list')).some(item=>item.id===receipt.report_id));
  await fixture(a,'submit',await a.wallet.signTransaction({to:first.contract,chainId:first.chainId,type:0,gasPrice:0,gasLimit:3000000,
    nonce:await fixture(a,'nonce',a.wallet.address),data:abi.encodeFunctionData('enroll',[0,1])}));
  const schedule=first.programs[0].sessions;
  const intervals=schedule.slice(0,2).map((s,i)=>[s.start,s.start+(i?120:90)*60]);
  const message=await fixture(a,'reportMessage',a.wallet.address,0,intervals);
  const report=await fixture(a,'report',{address:a.wallet.address,program:0,intervals,message,signature:await a.wallet.signMessage(message)});
  await student(b,'admin/attendance/pay',{key:report.key},401);
  await student(b,'admin/attendance/confirm',{key:report.key},401);
  const input={id:receipt.report_id,key:report.key};
  await fixture(b,'caseAdmin','confirm',input);
  if (!process.env.PSH_TEST_ARBITER_URL) await assert.rejects(fixture(b,'caseAdmin','approve',input));
  const evidence=(await rest('arbiter/cases/'+input.id,reviewKey))[1];
  assert.deepEqual(evidence.minutes,[90,120]);assert.equal(evidence.expected,21);
  const mcpRequests=async requests=>{
    const mcp=spawn(process.execPath,['scripts/mcp.mjs'],{env:{...process.env,HACK_COIN_API_URL:origin,PSH_ARBITER_TOKEN:reviewKey}});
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
  assert.equal(answers[1].tools.length,3);assert.deepEqual(JSON.parse(answers[2].content[0].text),evidence);
  const route='arbiter/cases/'+input.id+'/recommendation';
  const review={revision:evidence.revision,outcome:'recommend_payment',source:'stub',explanation:'Подтверждено 210 минут, положен 21 PSH.'};
  assert.equal((await rest(route,reviewKey,{...review,revision:'old'}))[0],409);
  if (process.env.PSH_TEST_ARBITER_URL) {
    let status;
    for (let attempt=0;attempt<30;attempt++){
      const reports=(await rest('reports?telegram_user_id=101',botKey))[1].items;
      status=reports.find(r=>r.report_id===input.id)?.status;
      if (status==='awaiting_approval') break;
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    assert.equal(status,'awaiting_approval');
  }else {
    const [submitted]=await mcpRequests([{method:'tools/call',params:{
      name:'submit_recommendation',arguments:{report_id:input.id,revision:evidence.revision,
        outcome:review.outcome,explanation:review.explanation}
    }}]);
    assert.equal(submitted.isError,undefined);
    assert.equal(JSON.parse(submitted.content[0].text).status,'awaiting_approval');
  }
  assert.equal((await bal())[1].amount,first.me.balance-7);
  const payout=await fixture(b,'caseAdmin','approve',input);
  assert.equal(payout.amount,21);assert.equal(payout.status,'approved');
  assert.equal((await fixture(b,'caseAdmin','approve',input)).tx,payout.tx);
  await stop();
  // Restore the database state from just before receipt persistence while keeping the paid ledger.
  const client=await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("UPDATE cases SET status = 'paying', result_tx_hash = NULL, result_amount = NULL WHERE id = $1",[input.id]);
    await client.query("UPDATE attendance_reports SET status = 'pending' WHERE program_id = $1 AND member_id = $2",[report.program,report.member]);
    await client.query("UPDATE payouts SET status = 'paying', tx_hash = NULL, amount_psh = NULL, block_number = NULL, confirmed_at = NULL WHERE program_id = $1 AND member_id = $2",[report.program,report.member]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {client.release();}
  await start();
  assert.equal((await rest('reports?telegram_user_id=101',botKey))[1].items.find(r=>r.report_id===input.id).status,'approved');
  assert.equal((await bal())[1].amount,first.me.balance-7+21);
  assert.equal((await snapshot(a)).rewards.length,1);
  assert.equal((await db.repo.getReport(report.key)).tx,payout.tx);
  if(process.env.PSH_TEST_TELEGRAM_RUNNER) {
    const telegram=spawn(process.env.PSH_TEST_PYTHON,[process.env.PSH_TEST_TELEGRAM_RUNNER],{
      env:{...process.env,PSH_TEST_URL:origin,PSH_TEST_BOT_TOKEN:botKey,
        PSH_TEST_BALANCE:String(first.me.balance-7+21),PSH_TEST_TX:history.tx},
      stdio:'inherit'
    });
    assert.equal((await once(telegram,'exit'))[0],0);
  }
  assert.equal((await snapshot(a)).me.address,a.wallet.address);
  await student(a,'auth/keystore',{login:'alice',proof:'wrong'},422);
  const {keystore}=await student(a,'auth/keystore',{login:'alice',proof:a.proof});
  const restored=await Wallet.fromEncryptedJson(keystore,'test-password-9432');
  const {message:challenge}=await student(a,'auth/challenge',{address:restored.address});
  await student(a,'auth/login',{address:restored.address,signature:await restored.signMessage(challenge)});
  assert.equal((await snapshot(a)).me.balance,first.me.balance-7+21);
  assert.equal((await snapshot(a)).me.profile.name,'alice');
  await student(a,'auth/logout',{},204);assert.equal((await snapshot(a)).me,null);
});
