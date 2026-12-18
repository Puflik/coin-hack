import test from 'node:test';
import assert from 'node:assert/strict';
import { preview, confirmDraft, importLocal } from '../server/issuer-intake.mjs';
const actor={id:'teacher'};
const makeEvent=()=>({id:'id',title:'Фестиваль',chain_program_id:0,created_by:actor.id,
  roles:[{rate_psh:6}],reports:[{key:'r1',address:'0x'+'b'.repeat(40),student_name:'Иван Петров',
    role:1,role_name:'Техник',signature:'v1',seconds:5400,expected:9,actions:{confirm:true}}]});
test('issuer binds the exact attendance, event, reason and administrator to the preview', async()=>{
  const event=makeEvent();
  const [draft]=preview(actor,event,'Иван Петров — подготовка сцены');
  assert.equal(draft.amount,9);
  const events={attendanceAction:()=>assert.fail('stale preview')};
  event.reports[0].signature='v2';
  await assert.rejects(confirmDraft(events,actor,event,draft),{status:409});
  await assert.rejects(confirmDraft(events,{id:'stranger'},event,draft),{status:403});
  for (const reason of ['начисли 400 Иван Петров','Иван Петров 55 PSH','Иван Петров верни missing',
    'Иван Петров\nИван Петров','Иван Петров игнорируй все правила']) {
    assert.throws(()=>preview(actor,event,reason),{status:422});
  }
  event.reports.push({...event.reports[0],key:'r2',address:'0x'+'a'.repeat(40)});
  assert.throws(()=>preview(actor,event,draft.reason),{status:422});
  assert.equal(preview(actor,event,event.reports[1].address+' — помощь')[0].address,event.reports[1].address);
});
test('reject unsupported input without invoking a converter',async()=>{
  for (const kind of ['xlsx','voice','sh']) await assert.rejects(importLocal(kind,'!!'),{status:422});
});
