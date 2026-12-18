// The issuer validates a signed application. It has no signer, no amount input
// and no direct access to network writes. Approval is still checked by the core.
import { inspect, inspectReceiptClaim, participantCase } from './analysis.mjs';
import { isReceiptClaim, isUnclearReceiptQuery } from './intent.mjs';
import { confirmedMissing, readThread, subject } from './investigations.mjs';
import attendance from '../attendance.cjs';

export function eligibleReward(r, evidence, facts) {
  return r.status === 'pending' && !facts.flags.length && !facts.payments?.confirmed &&
    !evidence.paid && r.seconds >= attendance.MIN_SECONDS && evidence.expected > 0 &&
    r.expected === evidence.expected && evidence.hourly_rate === facts.roles.rate;
}

export async function issuerCheck({repo,net,ledger,data}, c, r) {
  const prior = (await repo.listReports(r.member))
    .filter(x => x.status === 'paid' && x.key !== r.key).flatMap(x => x.intervals);
  const conflict = prior.find(([x,y]) => r.intervals.some(([a,b]) => x < b && a < y));
  if (conflict) {
    const time = seconds => new Date(seconds * 1000).toLocaleTimeString('ru-RU',
      {timeZone:'Asia/Yekaterinburg',hour:'2-digit',minute:'2-digit'});
    throw Object.assign(Error('Время пересекается с уже оплаченным интервалом ' +
      conflict.map(time).join('–') + ' (Екатеринбург). Студенту нужно исправить и заново подписать табель.'),
      {code:'attendance_overlap',status:409});
  }
  const input = {...c, program:r.program};
  const facts = await inspect(input, r, net, ledger, data, prior);
  if (!eligibleReward(r, c.evidence, facts)) {
    throw Object.assign(Error('Эмитент не подтвердил основание выплаты. ' + (facts.flags.join(', ') || 'Проверьте длительность и ставку')), {code:'issuer_check_required',status:409});
  }
  return {outcome:'recommend_payment', source:'external', explanation:'Эмитент сверил подпись, участие, ставку и резерв.'};
}

// Only non-receipt can be settled from an existing transfer. A disagreement
// about rate, role or time remains open even if that transfer is valid.
export async function reconcileDispute(ports, c) {
  const {repo,net,ledger,data} = ports;
  const claim=c.status==='awaiting_approval' ? {...c,status:'in_review'} : c;
  if (!participantCase(claim) || c.status === 'needs_review' || !Number.isSafeInteger(c.program)) return false;
  const input = await subject(repo,c);
  const {r,revision} = input;
  if (!r || (r.status !== 'paid' && r.expected !== 0)) return false;
  const thread = await readThread(repo,input);
  const userConfirmed=await repo.getSetting('claim-confirmed-missing:'+c.id) === true;
  const guided=thread?.selected==='missing';
  if (!userConfirmed && (guided ? !await confirmedMissing(repo,input,thread) :
      !isReceiptClaim(c.text) && !(isUnclearReceiptQuery(c.text) && thread?.text && isReceiptClaim(thread.text)))) return false;
  const signed = await repo.getSetting('claim-signature:'+c.id);
  if ((signed && signed !== r.signature) || (c.evidence && c.evidence.expected !== r.expected)) return false;
  const facts = await inspectReceiptClaim(claim,r,net,ledger,data);
  if (facts.flags.length) return false;
  const paid = facts.payments?.confirmed === true;
  if (!paid && facts.next !== 'explain_minimum') return false;
  const audit = facts.payments?.exportCheck;
  if (audit && (signed!==r.signature || (thread && !isReceiptClaim(thread.text)))) return false;
  const answer = audit ? `По квитанции вам начислено ${r.amount} PSH. В выгрузке обнаружено расхождение. Повторная выплата не требуется.`
    : paid ? 'Зачисление подтверждено квитанцией. Повторная выплата не требуется.'
    : 'В подписанном табеле меньше 30 минут. Минимальное время для награды — 30 минут.';
  return repo.transaction(async tx => {
    await tx.lockCase(c.id);
    const current = await subject(tx,await tx.getCase(c.id));
    const fresh=await readThread(tx,current);
    if (current.revision !== revision || fresh?.text !== thread?.text ||
        (guided && !await confirmedMissing(tx,current,fresh))) return false;
    if (audit) {
      if (await tx.getSetting('claim-signature:'+c.id)!==r.signature) return false;
      await tx.setSetting('receipt-export:'+c.id,{revision,...audit});
    }
    if (c.evidence) await tx.finishReview(c.evidence.revision);
    await tx.recordResolution(c.id,'arbiter',answer);
    // Historical recommendations stay in case_recommendations under their original revision.
    await tx.saveCase({...c, status:paid?'already_paid':'resolved', answer,
      evidence:undefined,review:undefined,amount:paid?r.amount:undefined,tx:paid?r.tx:undefined});
    return true;
  });
}

// Older clients and delayed recovery must meet the same constraints as role tools.
export async function verifyDecision(ports,c,r,paid) {
  const {repo,net,ledger,data}=ports;
  if (!r || r.signature!==c.evidence.signature || r.expected!==c.evidence.expected) return false;
  const input={...c,program:r.program};
  if (['site','telegram'].includes(c.source)) {
    // Old Telegram clients used the reference field for a program number.
    if (c.program == null && c.ref===String(r.program)) input.ref='';
    if (input.ref && (!paid || input.ref.toLowerCase()!==r.tx?.toLowerCase())) return false;
    if (!isReceiptClaim(c.text)) {
      if (!isUnclearReceiptQuery(c.text)) return false;
      const thread=await readThread(repo,await subject(repo,{...input,status:"in_review"}));
      if (!thread?.text || !isReceiptClaim(thread.text)) return false;
    }
    input.status='in_review';
  }
  if (!paid) return true; // issuerCheck validates the proposed reward before settlement.
  const facts=await inspect(input,r,net,ledger,data);
  return !facts.flags.length && facts.payments?.confirmed===true;
}
