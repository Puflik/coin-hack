// The action can only verify an existing receipt. No signer, grant or issuer.
import { randomBytes } from 'node:crypto';
import { digest, inspect } from './analysis.mjs';
import { readThread, subject } from './investigations.mjs';
import { multipleVenues, requiresReview, subjectOf } from './intent.mjs';
import { reject } from './tool-protocol.mjs';

const prefix = 'case-choice:';
const locator = id => digest(['telegram-choice',id]).slice(0,24);
const stale = () => reject('choice_expired',409);
const eligible = c => c?.status==='in_review' && c.source==='telegram' && c.topic==='reward' &&
  !c.evidence && !c.ref && Number.isSafeInteger(c.program) && requiresReview(c.text) &&
  !multipleVenues(c.text) && ['clarify','missing'].includes(subjectOf(c.text)) &&
  !/(?<![а-яё])час|минут|работал|врем[яе]|сумм|ставк|недоплат|роль|роли|заказ|перевод|товар|возврат/iu.test(c.text);

function actionFor(ticket,uid,owner,token) {
  if (!ticket?.buttons || ticket.owner!==owner || ticket.uid!==uid || !Number.isSafeInteger(ticket.expires) || ticket.expires<=Date.now()) stale();
  return Object.keys(ticket.buttons).find(key=>ticket.buttons[key]===token) || stale();
}

export function receiptChoices({repo,net,ledger,data}) {
  // At most one active group of buttons per case. Reopening the report list
  // reuses the group, including after a restart. No action comes from the client.
  async function offer(input,uid) {
    const {c,r,revision}=input;
    if (!r || !eligible(c) || !uid || !repo.lockTelegramBinding) return;
    const tag=locator(c.id),key=prefix+tag;
    return repo.transaction(async db=>{
      await db.lockCase(c.id);
      const binding=await db.lockTelegramBinding(uid,c.address);
      if (!binding) stale();
      const current=await subject(db,await db.getCase(c.id));
      if (current.revision!==revision || await readThread(db,current)) return;
      const ticket=await db.getSetting(key);
      if (ticket?.revision===revision && ticket.id===c.id) {
        if (ticket.selected) return {selected:ticket.selected};
        if (ticket.binding===binding.binding_id && ticket.uid===uid && ticket.expires>Date.now())
          return {buttons:ticket.buttons};
      }
      const buttons=Object.fromEntries(['receipt','amount','duration'].map(action=>
        [action,tag+randomBytes(18).toString('base64url')]));
      await db.setSetting(key,{id:c.id,revision,owner:c.address,uid,binding:binding.binding_id,
        expires:Date.now()+600000,buttons});
      return {buttons};
    });
  }

  async function choose(uid,owner,token) {
    if (typeof token!=='string' || !/^[a-f0-9]{24}[A-Za-z0-9_-]{24}$/.test(token)) stale();
    const key=prefix+token.slice(0,24);
    const ticket=await repo.getSetting(key);
    const selected=actionFor(ticket,uid,owner,token);
    const {id,revision,binding}=ticket;
    const check=async db=>{
      const c=await db.getCase(id);
      if (!eligible(c) || c.address!==owner) stale();
      const input=await subject(db,c);
      if (!input.r || input.revision!==revision || await readThread(db,input)) stale();
      return input;
    };
    const {c,r}=await check(repo);
    let paid=false;
    // A reference to a different amount, beneficiary or partial payment
    // remains ambiguous even if this wallet has a valid receipt.
    const disputed=/\p{N}|частичн|часть|половин|дважды|повторн|друг[ау]|чуж|меньше|больше|не полностью|неверн|вместо|коэффициент/iu;
    if (selected==='receipt' && r.status==='paid' && !disputed.test(c.text.normalize('NFKC'))) {
      const facts=await inspect(c,r,net,ledger,data);
      paid=!facts.flags.length && facts.payments?.confirmed===true && !facts.payments.revision_mismatch;
    }
    return repo.transaction(async db=>{
      await db.lockCase(id);
      if ((await db.lockTelegramBinding(uid,owner))?.binding_id!==binding) stale();
      const live=await db.getSetting(key);
      if (actionFor(live,uid,owner,token)!==selected || live.id!==id || live.revision!==revision || live.binding!==binding) stale();
      await check(db);
      if (paid && await db.getSetting('claim-signature:'+id)!==r.signature) stale();
      // Consume the entire group, including competing clicks on another subject.
      await db.setSetting(key,{id,revision,owner,uid,binding,selected,at:Date.now(),paid});
      if (paid) {
        const answer=`Проверено поступление ${r.amount} PSH на ваш кошелёк. Повторного начисления нет.`;
        await db.recordResolution(id,'arbiter',answer);
        await db.saveCase({...c,status:'already_paid',tx:r.tx,amount:r.amount,answer});
      }
      return id;
    });
  }
  return {offer,choose};
}
