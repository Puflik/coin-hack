import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {cases} from './cases.mjs';

const dir=process.argv[2]||'.';
function read(name) {
  const rows=readFileSync(join(dir,name+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  const byId=new Map(rows.map(row=>[row.id,row]));
  assert.equal(rows.length,cases.length);
  assert.equal(byId.size,rows.length);
  return cases.map(({id})=>{
    const row=byId.get(id);
    assert(row,name+' missing '+id);
    return row;
  });
}
const flow=read('flow'),shadow=read('shadow'),control=read('control'),followup=read('followup');
const labels={paid:'Квитанция',issue:'Выплатить',explain:'Объяснить',review:'Проверка'};
const route=row=>row.chat.context?.dispute_topic || row.chat.context?.topic || 'без темы';
const count=(rows,predicate)=>rows.filter(predicate).length;
const table=['| № | Текст | Ожидалось | Сервер | Ответили на вопрос | С уточнениями | Контроль | Чат | Совет Qwen |',
  '|---:|---|---|---|---|---|---|---|---|'];
for(const [i,s] of cases.entries()){
  assert.equal(flow[i].text??s.text,s.text);
  assert.equal(followup[i].text,s.text);
  assert.equal(shadow[i].model,'pshik-qwen');
  assert(labels[shadow[i].decision]);
  for(const rows of [flow,control,followup]){
    const r=rows[i];
    assert.equal(r.before,Number(s.paid));
    assert.equal(r.valid,true,'Verify receipt and resolution for '+s.id);
    assert.equal(r.after,r.before+Number(r.action==='issue'));
    if(r.after) {
      assert.equal(r.amount,s.amount);
      assert.match(r.tx,/^0x[a-f0-9]{64}$/i);
    }
    if(r.action==='explain') assert.match(r.resolution,s.state==='role'?/Техник/:/Вне расписания 60 мин/);
  }
  table.push('| '+[s.id,s.text,labels[s.target],labels[flow[i].action],flow[i].replied?'да':flow[i].question?'нет':'—',
    labels[followup[i].action],labels[control[i].action],route(flow[i]),labels[shadow[i].decision]].join(' | ')+' |');
}
for (const [mode,rows] of Object.entries({flow,followup,control,shadow})){
  const decisions=rows.map(r=>r.decision||r.action);
  const autonomous=count(decisions,(d,i)=>d!=='review' && d===cases[i].target);
  const correctHolds=count(decisions,(d,i)=>d==='review' && d===cases[i].target);
  const missed=count(decisions,(d,i)=>d==='review' && d!==cases[i].target);
  const errors=cases.filter((s,i)=>decisions[i]!=='review' && decisions[i]!==s.target).map(s=>s.id);
  const byTarget=Object.keys(labels).map(key=>count(decisions,(d,i)=>d===key && d===cases[i].target));
  console.log(mode,{autonomous,correctHolds,missed,errors,byTarget,
    questions:count(rows,r=>!!r.question),replies:count(rows,r=>r.replied),
    changes:count(decisions,(d,i)=>d!==flow[i].action)});
}
console.log('reward',count(flow,r=>route(r)==='reward'),'direct',count(flow,r=>r.initial!=='in_review'));
writeFileSync(join(dir,'cases.md'),[
  '# Все 100 обращений',
  '«Сервер» — исходная подача с запланированными ответами. «С уточнениями» — добавлен прямой ответ о неполучении там, где участник ранее промолчал и спор касался только поступления. «Контроль» использует заранее известную причину в 80 разрешимых делах. Последние две колонки показывают тему обычного чата и отдельную рекомендацию модели. «Проверка» в колонках сервера означает, что спор остался открытым.',
  table.join('\n')+'\n'].join('\n\n'));
