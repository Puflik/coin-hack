import test from 'node:test';
import assert from 'node:assert/strict';
import { changePermission, rememberGrant, pendingPayment, consumeGrant } from '../scripts/agents/authorization.mjs';

test('confirmed report is automatically eligible while changed and duplicate reports are blocked',async()=>{
  const r={status:'pending',key:'report:0:m',program:0,address:'alice',signature:'v1',expected:4};
  const proposal={id:'a',source:'event_attendance',status:'awaiting_approval',address:'alice',program:0,confirmedBy:'admin',
    review:{outcome:'recommend_payment'},evidence:{revision:'rev',key:r.key,signature:'v1',expected:4}};
  const c={id:'b',address:'alice',program:0,topic:'reward',source:'telegram',text:'Мне не пришла награда',status:'in_review'};
  const settings=new Map([['claim-signature:b','v1']]);
  const db={getCase:async id=>id===c.id?c:proposal,getProfile:async()=>({memberId:'m'}),getReport:async()=>r,
    lockCase:async()=>{},getSetting:async key=>settings.get(key),setSetting:async (key,v)=>settings.set(key,v),attendanceCases:async()=>[proposal]};
  const auth=await pendingPayment(db,c); assert.ok(auth); assert.equal(auth.grant.actor,'admin');
  r.signature='v2'; assert.equal(await pendingPayment(db,c),undefined); r.signature='v1';
  await consumeGrant(db,auth); await assert.rejects(consumeGrant(db,auth),{status:409});
});
