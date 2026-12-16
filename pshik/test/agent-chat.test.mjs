import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { authorize } from '../scripts/agents/tools.mjs';
import { integration } from '../scripts/integration.mjs';

test('standalone chat uses a dedicated token without enabling payment review',async t=>{
  const env={PSH_CHAT_TOKEN:'c'.repeat(48),HACK_COIN_API_TOKEN:'b'.repeat(48)};
  const route='/internal/pshik/chat';
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push([req.method,req.url,req.headers.authorization]);
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({answer:'OK'}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  env.PSH_CHAT_URL='http://127.0.0.1:'+server.address().port;
  const core=integration({repo:{claimReview:()=>assert.fail('queue must stay idle')},env});
  assert.equal((await core.askArbiter(route,{question:'Как подать спор?'})).answer,'OK');
  await core.runReview();
  await assert.rejects(core.askArbiter('/internal/pshik/review',{}),{status:503});
  env.PSH_CHAT_TOKEN=env.HACK_COIN_API_TOKEN;
  await assert.rejects(core.askArbiter(route,{}),{status:503});
  env.PSH_CHAT_TOKEN=undefined;
  await assert.rejects(core.askArbiter(route,{}),{status:503});
  assert.deepEqual(calls,[['POST',route,'Bearer '+'c'.repeat(48)]]);
});

test('reusing a chat credential cannot grant a different role',()=>{
  const token='c'.repeat(48);
  const req={headers:{authorization:'Bearer '+token}};
  const keys={arbiter:'PSH_ARBITER_MCP_TOKEN',issuer:'PSH_ISSUER_TOKEN',auditor:'PSH_AUDITOR_TOKEN',
    login:'PSH_TELEGRAM_LINK_TOKEN',api:'HACK_COIN_API_TOKEN',review:'PSH_ARBITER_TOKEN'};
  for (const [role,key] of Object.entries(keys)) {
    const env={PSH_CHAT_TOKEN:token,[key]:token};
    assert.throws(()=>authorize(req,role,env),{status:401});
    if (role==='api' || role==='review') {
      const core=integration({repo:{},env});
      assert.throws(()=>core.authenticate(req,role==='review'),{status:401});
    }
  }
});
