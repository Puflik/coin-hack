import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {once} from 'node:events';
const dir=await mkdtemp(path.join(os.tmpdir(),'pshik-test-'));
const port=18772,base='http://127.0.0.1:'+port;
const child=spawn(process.execPath,['campus-site/server.mjs'],{env:{...process.env,PSH_PORT:String(port),PSH_DEMO_DIR:dir},stdio:['ignore','pipe','inherit']});
const exited=once(child,'exit');
try{
 await Promise.race([new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('Server startup timeout')),30000);
  child.stdout.on('data',data=>{if(data.toString().includes(base)){clearTimeout(timer);resolve()}});
  child.once('exit',()=>clearTimeout(timer));
 }),exited.then(()=>{throw Error('Server exited during startup')})]);
 assert.match(await (await fetch(base)).text(),/Пшик/);
 const board=await (await fetch(base+'/api/board',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:'{}'})).json();
 assert.equal(board.lots.length,2);assert.equal(board.lots[0].start,'100');
 console.log('PASS isolated site and economy API');
}finally{child.kill();await exited;await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200})}
