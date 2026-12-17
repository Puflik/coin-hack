import {readFileSync,appendFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const raw=readFileSync(new URL('claims.txt',import.meta.url),'utf8').replaceAll('\r\n','\n');
assert.equal(createHash('sha256').update(raw).digest('hex'),'c5a25532f4d5589ffc3efce1701e9e6a8b89458f6b4d94b8d5f75bf51ea34c95');
export const cases=raw.trim().split('\n').map((line,i)=>{
  const [state,target,text,followup]=line.split('|');
  const date=new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10);
  const visit={visit:'14:00 16:00',role:'15:00 16:00',short:'15:00 17:00'}[state];
  const minutes=visit ? 60 : [30,45,60,75,90,120,150,180][i%8];
  const rate=visit ? 6 : [4,6,8,5,7][i%5];
  return {id:i+1,state,target,text,date,reply:followup?.replace('DATE',date),visit,
    paid:['paid','visit','short','role'].includes(state),minutes,rate,amount:Math.floor(minutes*rate/60)};
});
assert.equal(new Set(cases.map(s=>s.text)).size,100);
export function log(file) {
  const prior=existsSync(file)?readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
  const seen=new Set(prior.map(row=>row.id));
  return {seen,save(row){
    assert(!seen.has(row.id));
    appendFileSync(file,JSON.stringify(row)+'\n');
    seen.add(row.id);
  }};
}
