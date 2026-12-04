import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const [file, ...urls] = process.argv.slice(2);
if (!file || new Set(urls).size !== 4 || urls.length !== 4) throw Error('Укажите identity.json и четыре разных RPC через локальные туннели');
const expected = JSON.parse(fs.readFileSync(file));
async function rpc(url, method, params = []) {
  const response = await fetch(url,{method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0', id:1, method, params}), signal:AbortSignal.timeout(8000)});
  const data = await response.json();
  if (!response.ok || data.error || data.result == null) throw Error(method + ': RPC недоступен');
  return data.result;
}
const block = (url, n) => rpc(url,'eth_getBlockByNumber',[n,false]);
const heads = () => Promise.all(urls.map(async url => Number(BigInt(await rpc(url,'eth_blockNumber')))));
const initial = await heads();
const hashes = await Promise.all(urls.map(async url => {
  const [id, genesis, validators, peers] = await Promise.all([rpc(url,'eth_chainId'),block(url,'0x0'),
    rpc(url,'qbft_getValidatorsByBlockNumber',['latest']),rpc(url,'net_peerCount')]);
  if (Number(BigInt(id)) !== expected.chainId || genesis.extraData.toLowerCase() !== expected.extraData ||
      JSON.stringify(validators.map(v => v.toLowerCase()).sort()) !== JSON.stringify(expected.validators) ||
      Number(BigInt(peers)) !== 3) throw Error('Не совпала конфигурация сети или число соседей на ' + url);
  return genesis.hash;
}));
if (new Set(hashes).size !== 1) throw Error('Разный genesis');
const target = Math.max(...initial) + 1;
let ready = false;
for (let i=0; i<20; i++) {
  await sleep(1500);
  if ((await heads()).every(n => n >= target)) { ready = true; break; }
}
if (!ready) throw Error('За 30 секунд не все узлы подтвердили новый блок');
const same = await Promise.all(urls.map(async url => (await block(url,'0x'+target.toString(16))).hash));
if (new Set(same).size !== 1) throw Error('Узлы разошлись по блоку ' + target);
console.log(JSON.stringify({chainId:expected.chainId, genesisHash:hashes[0], height:target, hash:same[0]},null,2));
