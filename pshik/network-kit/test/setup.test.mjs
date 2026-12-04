import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { Wallet, decodeRlp } from 'ethers';
import { startChain } from './helpers.mjs';

const exec = promisify(execFile);
const run = (name, args, env = {}) => exec(process.execPath,['network/'+name+'.mjs',...args],{env:{...process.env,...env}});
test('сборка четырёх комплектов, проверка RPC и повторное развёртывание в тестовой EVM', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'pshik-test-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const inventory = [];
  for (let i=0;i<4;i++) {
    const keyFile = path.join(temp,'key'+i);
    const publicKey = (await run('key',[keyFile])).stdout.trim();
    await assert.rejects(run('key',[keyFile]));
    inventory.push({host:'10.73.0.'+(10+i), publicKey});
  }
  const file = path.join(temp,'inventory.json'), out = path.join(temp,'release');
  await fs.writeFile(file,JSON.stringify(inventory));
  await run('prepare',[file,out]);
  await assert.rejects(run('prepare',[file,out]));
  const identity = path.join(out,'identity.json'), expected = JSON.parse(await fs.readFile(identity));
  assert.deepEqual(decodeRlp(expected.extraData)[1],expected.validators);
  for (let i=1;i<=4;i++) {
    const dir = path.join(out,'validator-'+i);
    const peers = JSON.parse(await fs.readFile(path.join(dir,'static-nodes.json')));
    assert.equal(peers.length,3);
    assert.ok(peers.every(p=>!p.includes(inventory[i-1].publicKey)));
    assert.ok(!(await fs.readdir(dir)).includes('key'));
  }
  await fs.writeFile(file,JSON.stringify(Array(4).fill(inventory[0])));
  await assert.rejects(run('prepare',[file,path.join(temp,'invalid')]));
  // Общая EVM имитирует RPC четырёх узлов. Консенсус проверяется на серверах.
  const g = startChain({chain:{chainId:734901,hardfork:'berlin'}});
  t.after(()=>g.disconnect());
  const urls = [];
  for(let i=0;i<4;i++) {
    const server = http.createServer(async(req,res)=>{
      let body='';
      for await (const part of req) body+=part;
      const call=async ({method,params,id})=>{
        try {
          let result;
          if(method==='qbft_getValidatorsByBlockNumber') result=expected.validators;
          else if(method==='net_peerCount') result='0x3';
          else {
            result=await g.request({method,params});
            if(method==='eth_getBlockByNumber' && params[0]==='0x0') result={...result,extraData:expected.extraData};
          }
          return {jsonrpc:'2.0',id,result};
        } catch(e) {return {jsonrpc:'2.0',id,error:{code:-32000,message:e.message}};}
      };
      const msg=JSON.parse(body);
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify(Array.isArray(msg)?await Promise.all(msg.map(call)):await call(msg)));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    urls.push('http://127.0.0.1:'+server.address().port);
  }
  const miner=setInterval(()=>g.request({method:'evm_mine',params:[]}),500);
  t.after(()=>clearInterval(miner));
  const checked=JSON.parse((await run('check',[identity,...urls])).stdout);
  const roles=path.join(temp,'roles.json'), record=path.join(temp,'deployment.json');
  const account=()=>Wallet.createRandom().address;
  await fs.writeFile(roles,JSON.stringify({council:Array.from({length:4},account),organizer:account(),partner:account()}));
  const env={PSH_RPC:urls[0],PSH_DEPLOY_KEY:Wallet.createRandom().privateKey,PSH_GENESIS_HASH:checked.genesisHash};
  const args=[identity,roles,record];
  await assert.rejects(run('deploy',args,{...env,PSH_GENESIS_HASH:'0x'+'00'.repeat(32)}));
  await run('deploy',args,env);
  const first=await fs.readFile(record,'utf8');
  await run('deploy',args,env);
  assert.equal(await fs.readFile(record,'utf8'),first);
});
