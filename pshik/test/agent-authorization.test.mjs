import test from 'node:test';
import assert from 'node:assert/strict';
import { changePermission, rememberGrant, pendingPayment, consumeGrant } from '../scripts/agents/authorization.mjs';

test('a later grant never authorizes an old claim, a changed report or a duplicate',async()=>{
  const r={status:'pending',key:'report:0:m',program:0,address:'alice',signature:'v1',expected:4};
  const proposal={id:'a',source:'event_attendance',status:'awaiting_approval',address:r.address,program:0,
    review:{outcome:'recommend_payment'},evidence:{revision:'rev',key:r.key,signature:'v1',expected:4}};
  const c={id:'b',address:r.address,program:0,topic:'reward',source:'telegram',text:'Мне не пришла награда',status:'in_review'};
  const settings=new Map();
  const db={getCase:async id=>id===c.id?c:proposal,getProfile:async()=>({memberId:'m'}),
    getReport:async()=>r,transaction:async f=>f(db),lockCase:async()=>{},
    getSetting:async key=>settings.get(key),setSetting:async (key,v)=>settings.set(key,v),
    attendanceCases:async()=>[proposal]};
  const enable=enabled=>changePermission(db,proposal,'admin',{revision:'rev',enabled});
  await rememberGrant(db,c,r);
  await enable(true);
  assert.equal(await pendingPayment(db,c),undefined);
  await rememberGrant(db,c,r);
  const old=await pendingPayment(db,c);
  assert.ok(old);
  await enable(false);
  await enable(true);
  await assert.rejects(consumeGrant(db,old),{status:409});
  await rememberGrant(db,c,r);
  r.signature='v2';
  assert.equal(await pendingPayment(db,c),undefined);
  r.signature='v1';
  const active=await pendingPayment(db,c);
  active.grant.expires=Date.now()-1;
  await assert.rejects(consumeGrant(db,active),{status:409});
  await enable(true);
  await rememberGrant(db,c,r);
  const current=await pendingPayment(db,c);
  await consumeGrant(db,current);
  await assert.rejects(consumeGrant(db,current),{status:409});
});
