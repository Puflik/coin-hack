import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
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
  let child;
  async function start(){
    child=fork('scripts/local.mjs',{silent:true,env:{...process.env,PORT:String(port),PSH_LOCAL_DATA:dir}});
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
  await stop();await start();
  assert.equal((await snapshot(a)).me,null);
  await assert.rejects(api(a,'account',{login:'alice',proof:'wrong'}));
  const {keystore}=await api(a,'account',{login:'alice',proof:a.proof});
  const restored=await Wallet.fromEncryptedJson(keystore,'test-password-9432');
  const {message}=await api(a,'challenge',restored.address);
  await api(a,'join',{address:restored.address,signature:await restored.signMessage(message)});
  assert.equal((await snapshot(a)).me.balance,first.me.balance-7);
  assert.equal((await snapshot(a)).me.profile.name,'alice');
  await api(a,'logout');assert.equal((await snapshot(a)).me,null);
});
