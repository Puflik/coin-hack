// Automatic settlement requires a current issuer-reviewed attendance revision.
// The claim retains its original report signature to prevent stale settlement.
import { confirmedPair } from './venue-workflow.mjs';
import { randomUUID } from 'node:crypto';
import { isReceiptClaim, isUnclearReceiptQuery } from './intent.mjs';
import { confirmedMissing, readThread, subject } from './investigations.mjs';

const key = revision => 'issuer-authorization:'+revision;
const claimKey = id => 'claim-authorization:'+id;
function assertCurrent(ok) {
  if (!ok) throw Object.assign(Error('Срок или основание разрешения изменились'),{status:409,code:'authorization_changed'});
}
function matches(c,r) {
  return r?.status==='pending' && c?.source==='event_attendance' && c.status==='awaiting_approval' &&
    c.review?.outcome==='recommend_payment' && c.address===r.address && c.program===r.program &&
    c.evidence?.key===r.key && c.evidence.signature===r.signature && c.evidence.expected===r.expected;
}

export async function permission(db,c) {
  const grant=c?.evidence && await db.getSetting(key(c.evidence.revision));
  if (grant && !grant.revoked && !grant.claim && grant.expires>Date.now()) return grant;
}

export async function changePermission(repo,c,actor,{revision,enabled}) {
  return repo.transaction(async db=>{
    await db.lockCase(c.id);
    const current=await db.getCase(c.id);
    assertCurrent(current?.evidence?.revision===revision && matches(current,await db.getReport(current.evidence.key)));
    const prior=await permission(db,current);
    if (!enabled) {
      if (prior) await db.setSetting(key(revision),{...prior,revoked:Date.now(),revokedBy:actor});
      return {enabled:false};
    }
    const grant=prior || {revision,actor,id:randomUUID(),amount:current.evidence.expected,expires:Date.now()+86400000};
    if (!prior) await db.setSetting(key(revision),grant);
    return {enabled:true,expires:grant.expires};
  });
}

export async function rememberGrant(db,claim,report) {
  if (report.status!=='pending' || claim.ref || !db.attendanceCases) return;
  const proposal=(await db.attendanceCases(report.program)).find(c=>matches(c,report));
  const grant=await permission(db,proposal);
  if (grant) await db.setSetting(claimKey(claim.id),{proposal:proposal.id,grant:grant.id});
}

export async function pendingPayment(db,c,pairId) {
  if (c.status!=='in_review' || c.evidence || c.ref || !['site','telegram'].includes(c.source) ||
      c.topic!=='reward' || !Number.isSafeInteger(c.program)) return;
  const link=await db.getSetting(claimKey(c.id));
  const input=await subject(db,c);
  if (!await confirmedPair(db,c,pairId)) return;
  const userConfirmed=await db.getSetting('claim-confirmed-missing:'+c.id) === true;
  if (!pairId && !userConfirmed && !isReceiptClaim(c.text)) {
    const thread=await readThread(db,input);
    if (thread?.selected==='missing') {
      if (!await confirmedMissing(db,input,thread)) return;
    } else if (!isUnclearReceiptQuery(c.text) || !thread?.text || !isReceiptClaim(thread.text)) return;
  }
  const signed=await db.getSetting('claim-signature:'+c.id);
  if (!signed || signed!==input.r?.signature) return;
  const candidates=db.attendanceCases ? await db.attendanceCases(c.program) : [];
  const proposal=candidates.find(item=>matches(item,input.r)) || (link && await db.getCase(link.proposal));
  if (!matches(proposal,input.r) || proposal.address!==c.address || proposal.program!==c.program || !proposal.confirmedBy) return;
  if (await db.getSetting('automatic-issuer-used:'+proposal.evidence.revision)) return;
  const grant={id:'automatic:'+proposal.evidence.revision,revision:proposal.evidence.revision,actor:proposal.confirmedBy,amount:input.r.expected};
  return {grant,proposal,claim:c.id,...(pairId && {pairId})};
}

export async function consumeGrant(db,authorization) {
  const {claim,grant}=authorization;
  if (authorization.pairId)
    assertCurrent(await confirmedPair(db,{id:claim},authorization.pairId,true));
  else await db.lockCase(claim);
  const current=await pendingPayment(db,await db.getCase(claim),authorization.pairId);
  assertCurrent(current?.grant.id===grant.id);
  await db.setSetting('automatic-issuer-used:'+grant.revision,{claim,used:Date.now()});
}
