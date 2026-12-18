// A choice records the participant's clarification. Settlement remains with
// the reconciliation worker. The legacy receipt action is strictly read-only
// with respect to the ledger and can only resolve a verified payout.
import { randomBytes } from 'node:crypto';
import { digest, inspect } from './analysis.mjs';
import { revisionKey, pendingBasis, readThread, subject } from './investigations.mjs';
import { guidedTopics, isReceiptClaim, multipleVenues, requiresReview, subjectOf } from './intent.mjs';
import { reject } from './tool-protocol.mjs';

const prefix = 'case-choice:';
const locator = id => digest(['telegram-choice',id]).slice(0,24);
const stale = () => reject('choice_expired',409);
const legacy = c => c?.status==='in_review' && c.source==='telegram' && c.topic==='reward' &&
  !c.evidence && !c.ref && Number.isSafeInteger(c.program) && requiresReview(c.text) &&
  !multipleVenues(c.text) && ['clarify','missing'].includes(subjectOf(c.text)) &&
  !/(?<![а-яё])час|минут|работал|врем[яе]|сумм|ставк|недоплат|роль|роли|заказ|перевод|товар|возврат/iu.test(c.text);

export async function lockedSelection(db,input,uid,binding) {
  const {c,revision}=input;
  const row=await db.getSetting(prefix+locator(c.id));
  if (row?.id===c.id && row.revision===revision && row.uid===uid &&
      row.owner===c.address && row.binding===binding) return row.selected;
}

function options(c) {
  if (legacy(c)) return ['receipt','amount','duration'];
  if (c?.status!=='in_review' || c.source!=='telegram' || c.topic!=='reward' ||
      c.evidence || c.ref || !Number.isSafeInteger(c.program) || isReceiptClaim(c.text)) return [];
  return guidedTopics(c.text);
}

function actionFor(ticket,uid,owner,token) {
  if (!ticket?.buttons || ticket.owner!==owner || ticket.uid!==uid || !Number.isSafeInteger(ticket.expires) || ticket.expires<=Date.now()) stale();
  return Object.keys(ticket.buttons).find(key=>ticket.buttons[key]===token) || stale();
}

export function receiptChoices({repo,net,ledger,data}) {
  // At most one active group of buttons per case. Reopening the report list
  // reuses the group, including after a restart. No action comes from the client.
  async function offer(input,uid) {
    const {c,r,revision}=input;
    const actions=options(c);
    if (!r?.signature || !actions.length || !uid || !repo.lockTelegramBinding ||
        await repo.getSetting('claim-signature:'+c.id)!==r.signature) return;
    const tag=locator(c.id),key=prefix+tag;
    return repo.transaction(async db=>{
      await db.lockCase(c.id);
      const binding=await db.lockTelegramBinding(uid,c.address);
      if (!binding) stale();
      const current=await subject(db,await db.getCase(c.id));
      if (current.revision!==revision || await readThread(db,current)) return;
      const ticket=await db.getSetting(key);
      if (ticket?.revision===revision && ticket.id===c.id) {
        if (ticket.selected && ticket.binding===binding.binding_id && ticket.uid===uid)
          return {selected:ticket.selected};
        if (ticket.buttons && ticket.binding===binding.binding_id && ticket.uid===uid && ticket.expires>Date.now())
          return {buttons:ticket.buttons};
      }
      const buttons=Object.fromEntries(actions.map(action=>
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
      if (!options(c).includes(selected) || c.address!==owner) stale();
      const input=await subject(db,c);
      if (!input.r || input.revision!==revision || await readThread(db,input)) stale();
      return input;
    };
    const {c,r}=await check(repo);
    let paid=false;
    // A reference to a different amount, beneficiary or partial payment
    // remains ambiguous even if this wallet has a valid receipt.
    const disputed=/\p{N}|частичн|часть|половин|дважды|повторн|друг[ау]|чуж|меньше|больше|не полностью|неверн|вместо|коэффициент/iu;
    if (selected==='receipt' && r.status==='paid' && !disputed.test(c.text.normalize('NFKC')) &&
        /я (?:уже )?получил[аи]? выплату/iu.test(c.text)) {
      const facts=await inspect(c,r,net,ledger,data);
      paid=!facts.flags.length && facts.payments?.confirmed===true && !facts.payments.revision_mismatch;
    }
    return repo.transaction(async db=>{
      await db.lockCase(id);
      if ((await db.lockTelegramBinding(uid,owner))?.binding_id!==binding) stale();
      const live=await db.getSetting(key);
      if (actionFor(live,uid,owner,token)!==selected || live.id!==id || live.revision!==revision || live.binding!==binding) stale();
      const current=await check(db);
      if (await db.getSetting('claim-signature:'+id)!==r.signature) stale();
      if (selected==='missing' || selected==='role') {
        await db.setSetting(revisionKey(id),{revision,uid,binding,selected,received:Date.now(),
          viaButton:true,text:selected==='missing'?'Не получил выплату':'проверить роль',
          pendingBasis:r.status==='pending'?pendingBasis(current):undefined});
      }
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
