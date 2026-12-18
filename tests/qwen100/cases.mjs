import {readFileSync,appendFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

function load(name,sha) {
  const raw=readFileSync(new URL(name,import.meta.url),'utf8').replaceAll('\r\n','\n');
  assert.equal(createHash('sha256').update(raw).digest('hex'),sha);
  return raw;
}
export const participants=JSON.parse(load('participants.json','b82069ffe8d4ae11ae5f7efcd56be7c429fd932281c2907eb5e0aa68f2c3a6dd'));
export const cases=load('claims.txt','c5a25532f4d5589ffc3efce1701e9e6a8b89458f6b4d94b8d5f75bf51ea34c95').trim().split('\n').map(parse);
export const fresh=load('fresh.txt','cf704def51b995e8fbb66dddad5111250197966dd5ea4d2fc6bd06c403da9700').trim().split('\n').map(parse);
function parse(line,i) {
  const [state,target,text,followup]=line.split('|');
  const date=new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10);
  const visit={visit:'14:00 16:00',role:'15:00 16:00',short:'15:00 17:00'}[state];
  const minutes=visit ? 60 : [30,45,60,75,90,120,150,180][i%8];
  const rate=visit ? 6 : [4,6,8,5,7][i%5];
  return {id:i+1,state,target,text,date,reply:followup?.replace('DATE',date),visit,
    paid:['paid','visit','short','role'].includes(state),minutes,rate,amount:Math.floor(minutes*rate/60)};
}
assert.equal(cases.length,100);
assert.equal(fresh.length,100);
assert.equal(new Set([...cases,...fresh].map(s=>s.text)).size,200);
export function log(file) {
  const prior=existsSync(file)?readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
  const seen=new Set(prior.map(row=>row.id));
  return {seen,save(row){
    assert(!seen.has(row.id));
    appendFileSync(file,JSON.stringify(row)+'\n');
    seen.add(row.id);
  }};
}
