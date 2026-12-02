import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomBytes,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import ganache from 'ganache';
import {BrowserProvider,Wallet,ZeroHash,id,verifyMessage,getAddress,Transaction} from 'ethers';
import {initialize,artifact} from '../economy-engine/runtime.mjs';
import {attendance} from '../economy-engine/attendance.mjs';
const root=path.dirname(fileURLToPath(import.meta.url)), dir=process.env.PSH_DEMO_DIR||path.join(process.env.LOCALAPPDATA||os.homedir(),'PSH-Economy-Pilot');
fs.mkdirSync(dir,{recursive:true});const db=new DatabaseSync(path.join(dir,'pilot.sqlite'));
db.exec('CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);CREATE TABLE IF NOT EXISTS profiles(addr TEXT PRIMARY KEY,name TEXT,token TEXT,report TEXT,appeal TEXT)');
const val=k=>db.prepare('SELECT v FROM kv WHERE k=?').get(k)?.v;
const put=(k,v)=>db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)').run(k,v);
if(!val('seed'))put('seed',Wallet.createRandom().mnemonic.phrase);
const evm=ganache.provider({database:{dbPath:path.join(dir,'evm')},wallet:{mnemonic:val('seed')},chain:{chainId:734903,hardfork:'berlin'},miner:{defaultGasPrice:0},logging:{quiet:true}});
const provider=new BrowserProvider(evm,undefined,{cacheTimeout:-1});provider.pollingInterval=35;
const {c,org,partner,rival,decision,admit,mined}=await initialize(provider,val('contract'),a=>put('contract',a));
const address=await c.getAddress(),challenges=new Map(),hash=x=>createHash('sha256').update(x).digest('hex');
const port=Number(process.env.PSH_PORT||8772);
const base='http://127.0.0.1:'+port,json=(x)=>JSON.stringify(x,(_,v)=>typeof v==='bigint'?String(v):v);
const files={'/showcase.js':['showcase.js','text/javascript'],'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css'],'/leaf.png':['leaf.png','image/png'],'/ethers.js':['ethers.js','text/javascript']};
const marketCache=new Map();
function registerAssets(dir,prefix){
 for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
  const key=prefix+'/'+entry.name;
  if(entry.isDirectory()){registerAssets(path.join(dir,entry.name),key);continue}
  const mime={'.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2','.css':'text/css'}[path.extname(entry.name)];
  if(entry.isFile()&&mime)files[key]=[key.slice(1),mime];
 }
}
registerAssets(path.join(root,'assets'),'/assets');
files['/design-tokens.css']=['design-tokens.css','text/css'];
async function publicBoard(){
 const block=await provider.getBlockNumber();
 if(marketCache.has(block))return marketCache.get(block);
 const [,count]=await c.counts({blockTag:block}), lots=[];
 for(let i=0;i<Number(count);i++){
  const lot=await c.lots(i,{blockTag:block});
  const logs=await c.queryFilter(c.filters.Bid(i),0,block);
  const points=[];
  for(const log of logs){
   const b=await provider.getBlock(log.blockNumber);
   const historical=await c.lots(i,{blockTag:b.number});
   points.push({block:b.number,time:b.timestamp,price:String(historical.price),demand:log.args.demand});
  }
  lots.push({id:i,kind:Number(lot.kind),stage:Number(lot.stage),price:String(lot.price),start:String(lot.start),end:Number(lot.end),points});
 }
 const result={lots,stock:await Promise.all([0,1,2,3].map(i=>c.stock(i,{blockTag:block})))};
 marketCache.clear();marketCache.set(block,result);return result;
}
async function snapshot(user){
 const [orders,lots]=await c.counts(),books=[],market=[];
 for(let i=0;i<Number(orders);i++){const o=await c.orders(i);if(o.buyer===user.addr)books.push({id:i,item:Number(o.item),amount:o.amount,rub:o.rubKop,stage:Number(o.stage)})}
 let blocked=books.filter(o=>o.stage===1).reduce((a,o)=>a+o.amount,0n);
 for(let i=0;i<Number(lots);i++){const l=await c.lots(i);const hold=l.leader===user.addr?(l.stage===1?l.high:l.stage===2?l.price:0n):l.demandOwner===user.addr&&l.stage===1?l.demand:0n;blocked+=hold;market.push({id:i,kind:Number(l.kind),start:l.start,price:l.price,end:l.end,stage:Number(l.stage),mine:l.leader===user.addr,hold,period:l.period})}
 const m=await c.memberId(user.addr),latest=await provider.getBlock('latest');
 const [reward,ins,outs]=await Promise.all([c.queryFilter(c.filters.Reward(m)),c.queryFilter(c.filters.Movement(null,user.addr)),c.queryFilter(c.filters.Movement(user.addr))]);
 const bids=await c.queryFilter(c.filters.Bid(null,user.addr)),purchases=await c.queryFilter(c.filters.Purchase(null,user.addr));
 const history=[...reward.map(l=>[l,'Участие в школе',l.args.amount]),...ins.map(l=>[l,'Зачисление',l.args.amount]),...outs.filter(l=>l.args.to!==user.addr).map(l=>[l,'Перевод',l.args.amount]),...bids.map(l=>[l,'Заявка на лот',l.args.limit]),...purchases.map(l=>[l,'Резерв заказа',l.args.price])].sort((a,b)=>b[0].blockNumber-a[0].blockNumber).map(([l,label,sum])=>({label,sum,block:l.blockNumber,tx:l.transactionHash}));
 return {name:user.name,addr:user.addr,contract:address,abi:artifact.abi,available:await c.balance(user.addr),blocked,earned:await c.earned(m),role:Number(await c.role(m)),paid:await c.paid(m),fund:await c.fund(),treasury:await c.treasury(),supply:await c.supply(),stock:await Promise.all([0,1,2,3].map(i=>c.stock(i))),seats:await Promise.all([1,2].map(i=>c.seats(i))),report:user.report&&JSON.parse(user.report),appeal:user.appeal,market,books,history,now:latest.timestamp,peer:rival.address};
}
let tail=Promise.resolve();
async function action(route,b,req,res){
 if(route==='board')return publicBoard();
 const token=/leaf=([a-f0-9]{64})/.exec(req.headers.cookie||'')?.[1];
 let user=token&&db.prepare('SELECT * FROM profiles WHERE token=?').get(hash(token));
 if(route==='challenge'){
  const addr=getAddress(b.addr),nonce=randomBytes(24).toString('hex'),exp=Date.now()+120000;
  const message=[base,'Вход в демонстрационный кошелёк',addr,'chainId:734903',nonce,exp].join('\n');
  challenges.set(addr,{message,exp});return {message};
 }
 if(route==='login'){
  const addr=getAddress(b.addr),ch=challenges.get(addr);challenges.delete(addr);
  if(!ch||ch.exp<Date.now()||verifyMessage(ch.message,b.signature)!==addr)throw Error('Подпись не прошла проверку');
  const session=randomBytes(32).toString('hex');
  if(!db.prepare('SELECT addr FROM profiles WHERE addr=?').get(addr)){
   const name=String(b.name||'Участник').trim().slice(0,40);
   db.prepare('INSERT INTO profiles(addr,name) VALUES(?,?)').run(addr,name);
  }
  await admit(addr);
  // A single, traceable teaching allocation per wallet; local fixtures only.
  if(!(await c.queryFilter(c.filters.Movement(address,addr))).length)await decision(addr,ZeroHash,164);
  db.prepare('UPDATE profiles SET token=? WHERE addr=?').run(hash(session),addr);
  res.setHeader('Set-Cookie','leaf='+session+'; HttpOnly; SameSite=Strict; Path=/');return {ok:true};
 }
 if(!user)throw Error('Откройте демо-кошелёк');
 if(route==='state')return snapshot(user);
 if(route==='nonce')return {nonce:await provider.getTransactionCount(user.addr,'pending')};
 if(route==='submit'){
  const tx=Transaction.from(b.raw);
  if(tx.chainId!==734903n||tx.from!==user.addr||tx.to!==address||tx.value!==0n)throw Error('Неизвестное распоряжение');
  let r=await provider.getTransactionReceipt(tx.hash);
  if(!r)r=await(await provider.broadcastTransaction(b.raw)).wait();
  if(!r.status)throw Error('Контракт отклонил операцию');return {hash:r.hash,block:r.blockNumber};
 }
 if(route==='attendance'){
  if(!await c.role(id(user.addr))||await c.paid(id(user.addr)))throw Error('Табель недоступен');
  const mins=[b.first,b.second].map(Number);if(mins.some(x=>!Number.isInteger(x)||x<0||x>180))throw Error('За день допускается 0–180 минут');
  db.prepare('UPDATE profiles SET report=? WHERE addr=?').run(JSON.stringify(mins),user.addr);return {ok:true};
 }
 if(route==='confirm'){
  if(!user.report)throw Error('Табель ещё не заполнен');
  const mins=JSON.parse(user.report),r=Number(await c.role(id(user.addr)));
  const sessions=[[0,10800],[86400,97200]],visits=sessions.map(([a],i)=>[a,a+mins[i]*60,r]).filter(([a,b])=>b>a);
  const proof=attendance(visits,sessions);if(proof.amount===0)throw Error('Меньше 30 минут — выплаты нет');
  await mined(c.connect(org).settle(id(user.addr),mins[0]*60,mins[1]*60,id(JSON.stringify({mins,addr:user.addr,r,version:1}))));return {ok:true};
 }
 if(route==='appeal'){db.prepare('UPDATE profiles SET appeal=? WHERE addr=?').run(String(b.text).slice(0,500),user.addr);return {ok:true}}
 if(route==='resolve'){const o=await c.orders(b.id);if(o.buyer!==user.addr)throw Error('Другой заказ');await mined(c.connect(partner).resolve(b.id,b.issue===true));return {ok:true}}
 if(route==='rival'){await mined(c.connect(rival).bid(b.id,125));return {ok:true}}
 if(route==='finish'){const l=await c.lots(b.id);if(l.stage!==1n)throw Error('Раунд закрыт');const now=(await provider.getBlock('latest')).timestamp;
  if(now<Number(l.end))await evm.request({method:'evm_increaseTime',params:[Number(l.end)-now+1]});
  await mined(c.finish(b.id,{gasLimit:1000000}));return {ok:true}}
 if(route==='deliver'){await mined(c.connect(partner).deliver(b.id,b.issue===true));return {ok:true}}
 if(route==='openlot'){await mined(c.connect(partner).createLot(Number(b.kind)));return {ok:true}}
 throw Error('Неизвестное действие');
}
http.createServer(async(req,res)=>{
 try{
 if(req.headers.host!=='127.0.0.1:'+port)throw Error('Неверный адрес');
 const file=files[req.url];if(req.method==='GET'&&file){res.setHeader('Content-Type',file[1]);return fs.createReadStream(path.join(root,file[0])).on('error',()=>{res.statusCode=404;res.end()}).pipe(res)}
 if(req.method!=='POST'||req.headers.origin!==base||req.headers['content-type']!=='application/json'||!req.url.startsWith('/api/'))throw Error('Недопустимый запрос');
 let s='';for await(const chunk of req){s+=chunk;if(s.length>16000)throw Error('Слишком большой запрос')}
 const b=JSON.parse(s);const job=tail.then(()=>action(req.url.slice(5),b,req,res));tail=job.catch(()=>{});
 res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');res.end(json(await job));
 }catch(e){res.statusCode=400;res.end(json({error:e.reason||e.shortMessage||e.message}))}
}).listen(port,'127.0.0.1',()=>console.log(base));




