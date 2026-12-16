import { randomBytes } from 'node:crypto';
import { digest } from './analysis.mjs';
import { subject, pendingBasis, readThread } from './investigations.mjs';
import { isReceiptClaim, multipleVenues, requiresReview } from './intent.mjs';
import { assessVenues, venueSources } from './venue-evidence.mjs';
import { reject } from './tool-protocol.mjs';

const stale=()=>reject('venue_changed',409);
const nonce=()=>randomBytes(24).toString('base64url');
const eligible=c=>c.status==='in_review' && c.source==='telegram' && c.topic==='reward' &&
  !c.evidence && !c.ref && Number.isSafeInteger(c.program) && !requiresReview(c.text);
const linkKey=id=>'venue-choice:'+id;
const ref=input=>({id:input.c.id,program:input.c.program,revision:input.revision,basis:pendingBasis(input),
  pending:input.r?.status==='pending'});
// The original message must ask only about nonreceipt at two distinct events.
// A complaint about hours, a role, a partial payment or an instruction stays open.
const two=/^(?:мне )?(?:не (?:оплатили|заплатили за|начислили за) (?:мою )?(?:работу|смены|помощь|участие)|не (?:пришли|поступили) (?:награды|листики|psh|выплаты) за (?:работу|участие)) на (?:двух|обеих|2) (?:площадках|мероприятиях|событиях)[.!?]?$/iu;
const narrow=(a,b)=>two.test(a.text.trim()) && isReceiptClaim(b.text);
const clock=t=>new Date((t+18000)*1000).toISOString().slice(0,16).replace('T',' ');

export async function venueCard(repo,input,uid,result) {
  const {c,revision}=input;
  if (!repo.disputes || !eligible(c)) return;
  const pair=await repo.disputes.pair(c.id);
  if (pair) {
    delete result.venue_program;
    const inputs=await linkedClaims(repo,pair);
    if (!inputs) {
      result.venue_note='Данные изменились. Нужна повторная сверка обеих площадок.';
      return;
    }
    const note=(await repo.getSetting('venue-result:'+pair.id))?.text;
    if (!narrow(inputs[0].c,inputs[1].c)) {
      result.venue_note='Обращения связаны. Для разбора описанных обстоятельств нужен организатор.';
      return;
    }
    if (pair.confirmed_at) {
      result.venue_note=note || 'Обращения связаны. Проверка двух площадок продолжается.';
      return;
    }
    const rows=inputs.map(({r})=>'№ '+(r.program+1)+' · '+r.intervals.map(([a,b])=>clock(a)+' – '+clock(b)).join(', '));
    result.venue_note='Сверьте обе смены (Екатеринбург) и подтвердите только непоступление. '+
      'При ранее выданном разрешении эмитент сможет начислить награду.\n'+rows.join('\n');
    if (result.venue_note.length<600 && Number(pair.selection.uid)===uid)
      result.venue_confirm=pair.selection.token;
    return;
  }
  if (!multipleVenues(c.text) || !uid) return;
  const binding=await repo.telegramStatus(c.address);
  if (binding?.uid!==String(uid)) return;
  const key=linkKey(c.id);
  let ticket=await repo.getSetting(key);
  if (!ticket || ticket.binding!==binding.binding_id || ticket.revision!==revision || ticket.expires<=Date.now()) {
    ticket={revision,binding:binding.binding_id,token:nonce(),expires:Date.now()+900000};
    await repo.setSetting(key,ticket);
  }
  result.venue_token=ticket.token;
}

// Called inside the same transaction as creation of the second complaint.
export async function linkVenue(db,second,{uid,id,token}) {
  await db.lockCase(id);
  const a=await subject(db,await db.getCase(id)),b=await subject(db,second);
  const ticket=await db.getSetting(linkKey(id));
  if (!ticket || !token || token!==ticket.token || ticket.revision!==a.revision || ticket.expires<=Date.now() ||
      !Number.isSafeInteger(ticket.expires) || !eligible(a.c) || !eligible(b.c) || !multipleVenues(a.c.text) || multipleVenues(b.c.text) ||
      a.c.address!==b.c.address || a.c.program===b.c.program || await db.disputes.pair(id) ||
      (await db.lockTelegramBinding(uid,second.address))?.binding_id!==ticket.binding) stale();
  const linked=await db.disputes.linkPair(id,b.c.id,ticket.binding,{uid:String(uid),address:second.address,
    claims:[ref(a),ref(b)],token:nonce()});
  if (!linked) stale();
  await db.setSetting(linkKey(id),{used:true});
}

// Permit only the pending -> paid transition for the same immutable timesheet.
export async function linkedClaims(db,pair,lock=false) {
  const {address,uid,claims}=pair.selection;
  const inputs=[];
  for (const saved of claims) {
    if (lock) await db.lockCase(saved.id);
    const current=await db.getCase(saved.id);
    if (lock) {
      const member=(await db.getProfile(address))?.memberId;
      if (!member || !await db.disputes.lockEvidence(saved.program,member)) return;
    }
    const input=await subject(db,current);
    const {c,r,revision}=input;
    if (!eligible(c) || c.address!==address || c.program!==saved.program || !r?.signature ||
        !saved.basis || saved.basis!==pendingBasis(input) || await readThread(db,input) ||
        (revision!==saved.revision && !(saved.pending && r.status==='paid')) ||
        (await db.getSetting('claim-signature:'+c.id))!==r.signature) return;
    inputs.push(input);
  }
  const binding=lock?await db.lockTelegramBinding(Number(uid),address):await db.telegramStatus(address);
  if (binding?.binding_id!==pair.binding_id || (!lock && binding.uid!==uid)) return;
  return inputs;
}

export async function confirmVenues(repo,uid,address,{id,token}) {
  return repo.transaction(async db=>{
    const pair=await db.disputes.pair(id);
    if (!pair || pair.confirmed_at || pair.selection.uid!==String(uid) ||
        pair.selection.address!==address || pair.selection.token!==token) stale();
    const inputs=await linkedClaims(db,pair,true);
    if (!inputs || !narrow(inputs[0].c,inputs[1].c) || !await db.disputes.confirmPair(pair.id)) stale();
    return {accepted:true};
  });
}

export async function confirmedPair(db,c,pairId,lock=false) {
  const pair=await db.disputes?.pair(c.id);
  if (!pair) return !pairId;
  if (!pair.confirmed_at || pair.id!==pairId) return false;
  const inputs=await linkedClaims(db,pair,lock);
  return !!inputs && narrow(inputs[0].c,inputs[1].c);
}

export async function reconcileVenues(ports,pair,authorize,issue) {
  const {repo}=ports;
  if (!pair.confirmed_at) return false;
  const key='venue-result:'+pair.id;
  const hold=async text=>{
    if ((await repo.getSetting(key))?.text!==text) await repo.setSetting(key,{text});
    return false;
  };
  // Re-read and verify both reserves after each independently authorized issue.
  for (let step=0;step<3;step++) {
    const claims=await linkedClaims(repo,pair);
    if (!claims || !narrow(claims[0].c,claims[1].c)) return false;
    const readPair=async()=>{
      const current=await repo.disputes.pair(pair.first_case);
      if (current?.id!==pair.id || !current.confirmed_at) return;
      return {...pair.selection,id:pair.id,version:1,revoked:false,binding_id:pair.binding_id,claims:claims.map(ref)};
    };
    const result=await assessVenues({claims,sources:venueSources({...ports,readPair}),
      facts:{uid:pair.selection.uid,binding_id:pair.binding_id}});
    if (result.status!=='verified') return hold(result.programs.find(p=>p.action)?.action.text ||
      'Нужна сверка смен, подписей и резервов двух мероприятий. Обращения открыты.');
    const pending=claims.filter(x=>x.r.status==='pending');
    if (pending.length) {
      const grants=await Promise.all(pending.map(x=>authorize(repo,x.c,pair.id)));
      for (const entry of grants) if (!entry || !await repo.isAdmin(entry.grant.actor))
        return hold('Нет действующего предварительного разрешения на каждую неоплаченную смену.');
      await issue(grants[0].proposal,grants[0].grant.actor,grants[0]);
      continue;
    }
    if (!result.programs.every(p=>p.paid)) return false;
    return repo.transaction(async db=>{
      const current=await linkedClaims(db,pair,true);
      if (!current || digest(current.map(ref))!==digest(claims.map(ref))) return false;
      const text='Обе выплаты подтверждены. '+current.map(({r})=>'№ '+(r.program+1)+' — '+r.amount+' PSH').join(', ')+'.';
      await db.setSetting(key,{text,programs:result.programs});
      for (const {c,r} of current) {
        await db.recordResolution(c.id,'arbiter',text);
        await db.saveCase({...c,status:'resolved',tx:r.tx,amount:r.amount,answer:text});
      }
      return true;
    });
  }
  return false;
}
