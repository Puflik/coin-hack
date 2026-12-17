import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {cases as original,fresh,participants} from './cases.mjs';

const dir=process.argv[2]||'.';
const title={paid:'Квитанция',issue:'Выплата',explain:'Объяснение',review:'Открыт'};
const topic={duration:'Часы',role:'Роль',amount:'Сумма',missing:'Поступление'};
const report=['# Результаты двух серий',
  'В колонке «Участник» указан выбор в тестовом диалоге. Знак «+» означает, что после выбора отправлен интервал. Модель предложила тему, решение проверено по журналу и выплатам. В колонке «Очередь» показана недоплата в PSH.'];
let failed=false;
for (const [series,samples] of Object.entries({original,fresh})) {
  const rows=readFileSync(join(dir,series+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  const byId=new Map(rows.map(row=>[row.id,row]));
  assert.equal(rows.length,samples.length);
  assert.equal(rows.length,byId.size);
  const stats={resolved:0,eligible:0,direct:0,afterButton:0,afterText:0,held:0,misses:[],errors:[],
    paid:0,issue:0,explain:0,corrections:0,suggested:0,aligned:0};
  const table=['| № | Обращение | Ожидание | Итог | Участник | Qwen | Очередь |',
    '|---:|---|---|---|---|---|---:|'];
  for (const s of samples) {
    const r=byId.get(s.id);
    assert(r?.chat?.answer);
    assert.equal(r.text,s.text);
    assert.equal(r.before,Number(s.paid));
    assert.equal(r.after,r.before+Number(r.action==='issue'));
    assert.equal(r.valid,true,'Receipt mismatch '+s.id);
    if(r.after) {
      assert.equal(r.amount,s.amount);
      assert.match(r.tx,/^0x[a-f0-9]{64}$/i);
    }
    if(r.action==='explain') assert.match(r.resolution,s.state==='role'?/Техник/:/Вне расписания 60 мин/);
    if(s.state==='short'){
      assert.equal(r.correction,s.rate);
      stats.corrections++;
    } else assert.equal(r.correction,undefined);
    const suggestion=r.chat.context?.reward_subject;
    const intent=Object.keys(participants[series]).find(k=>participants[series][k].includes(s.id))||'missing';
    if(r.clicked) {
      assert(r.buttons.includes(r.clicked));
      assert.equal(r.clicked,intent);
    }
    if(s.target!=='review') {
      stats.eligible++;
      if(suggestion) stats.suggested++;
      if(suggestion===intent) stats.aligned++;
    }
    if(r.action!==s.target) {
      (r.action==='review'?stats.misses:stats.errors).push(s.id);
    } else if(r.action==='review') stats.held++;
    else {
      stats.resolved++;
      stats[r.action]++;
      if(['already_paid','resolved'].includes(r.initial)) stats.direct++;
      else if(r.replied) stats.afterText++;
      else if(r.clicked) stats.afterButton++;
      else throw Error('Unexplained transition '+s.id);
    }
    const input=r.clicked?topic[r.clicked]+(r.replied?' +':''):r.replied?'Ответ':'—';
    table.push('| '+[s.id,s.text,title[s.target],title[r.action],input,topic[suggestion]||'—',r.correction??''].join(' | ')+' |');
  }
  console.log(series,JSON.stringify(stats));
  const pct=(100*stats.resolved/stats.eligible).toFixed(2);
  report.push('## '+(series==='fresh'?'Новая':'Исходная')+' сотня',
    'Закрыто '+stats.resolved+' из '+stats.eligible+' разрешимых ('+pct+'%). Ошибочных закрытий — '+stats.errors.length+'.',table.join('\n'));
  if(stats.errors.length || stats.resolved*100<stats.eligible*95) failed=true;
}
writeFileSync(join(dir,'guided.md'),report.join('\n\n')+'\n');
if(failed) process.exitCode=1;
