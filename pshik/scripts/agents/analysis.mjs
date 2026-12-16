import { verifyMessage, getAddress, id as keccakText } from 'ethers';
import { registrationHistory } from './registration-history.mjs';
import { diagnose, explainAttendance } from './evidence.mjs';
import { createHash } from 'node:crypto';
import { disputeQuestion, isReceiptClaim, subjectOf } from './intent.mjs';
import attendance from '../../web/js/attendance.js';
import { publication } from './funding.mjs';

function signed(net,r) {
  try {
    const message = net.reportMessage(r.address,r.program,r.intervals);
    return verifyMessage(message,r.signature) === getAddress(r.address);
  } catch { return false; }
}

const gap = reason => ({ flags:[reason], next:'verify_records' });
const id = (scope, tx) => typeof tx === 'string' && /^0x[0-9a-f]{64}$/i.test(tx)
  ? digest([scope,tx.toLowerCase()]).slice(0,24) : '';

async function adapt(c, r, view, ledger, net, otherPaid, topic) {
  const p = view.programs?.[c.program];
  if (!Number.isSafeInteger(view.block) || view.block < 0 || view.block !== ledger.block)
    return gap('stale_snapshot');
  if (view.me?.address?.toLowerCase() !== c.address.toLowerCase() || view.me.memberId !== r.member ||
      !p?.my || !Array.isArray(ledger.payments) || !Array.isArray(view.rewards)) return gap('source_mismatch');
  const rate = p.rate?.[r.role];
  let validTime = false, actual;
  try {
    actual = attendance.normalize(r.intervals,p.sessions,otherPaid);
    validTime = actual.perSession.length===p.dayCount && actual.perSession.every(n=>n<=p.dayCap) &&
      actual.total === r.seconds && JSON.stringify(actual.perSession) === JSON.stringify(r.perSession);
  } catch { /* Missing schedules and invalid intervals require independent verification. */ }
  const basis = keccakText(JSON.stringify({v:2,program:r.program,member:r.member,
    intervals:r.intervals,perSession:r.perSession}));
  const row = item => ({ id:id(c.id,item.tx), seconds:item.seconds, amount:item.amount });
  const receipts = view.rewards.filter(item => item.program === r.program);
  const payments = ledger.payments.filter(item => item.member === r.member && item.program === r.program);
  const subject = topic || disputeQuestion(c.text) || subjectOf(c.text);
  const credits = Array.isArray(view.history) ? view.history
    .filter(h => h.kind === 'reward' && h.ref === r.program)
    .map(h => ({id:id(c.id,h.tx),amount:h.delta})) : undefined;
  const registration = subject === 'amount' || p.my.role !== r.role
    ? await registrationHistory(net,view,r) : undefined;
  const findings = diagnose({ block:view.block, balanced:ledger.balanced === true,
    subject, credits, registration,
    record: { status:r.status, seconds:r.seconds, sessions:r.perSession, role:r.role,
      expected:r.expected, validTime, receipt:r.tx || r.amount != null ? row(r) : null },
    program:{ role:p.my.role, rate, open:p.open, left:p.left, paid:p.my.paid,
      calculated:Number.isSafeInteger(r.seconds * rate) ? attendance.payout(r.seconds,rate) : null },
    ledger:payments.map(row),
    receipts:receipts.map(item => ({ ...row(item), basisMatches:r.evidence === basis && item.evidence === basis })),
  });
  if (r.status==='pending' && view.me.active!==true) findings.flags.push('inactive_member');
  if (findings.payments.credits.status==='unavailable') findings.flags.push('wallet_history_unavailable');
  if (findings.flags.length>0 && ['inactive_member','wallet_history_unavailable'].includes(findings.flags.at(-1)))
    findings.next='verify_records';
  findings.attendance.signed_intervals = true;
  findings.attendance.intervals = validTime ? r.intervals.map(([a,b]) => [a,b]) : [];
  if (subject === 'duration' && validTime && !findings.flags.length) {
    const breakdown = explainAttendance(r.intervals,p.sessions,actual);
    if (breakdown) findings.attendance.breakdown = breakdown;
  }
  findings.roles.assignment_history = 'unavailable';
  findings.payments.reversal_history = 'unavailable';
  return findings;
}

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const revisionOf = (c,r) => digest([c.id,c.program,c.address,c.source,c.topic,c.text,c.ref,c.status,c.evidence,r]);
export const participantCase = c => ['site','telegram'].includes(c?.source) && c.topic==='reward' &&
  ['in_review','needs_review','open'].includes(c.status);

// This path repairs only the derived reward list. It requires an intact
// ledger and wallet credit. Export discrepancies have a separate claim-only check.
function recoverable(r,view,facts) {
  const rows=view.rewards.filter(row=>row.program===r.program);
  const payment=facts.payments.rows[0];
  if (!facts.flags.includes('projection_conflict') ||
      facts.flags.some(flag=>!['projection_conflict','basis_conflict'].includes(flag)) ||
      facts.payments.credits.status!=='matched' || facts.payments.rows.length!==1 ||
      !view.programs[r.program].my.paid || payment.seconds!==r.seconds || payment.amount!==r.expected)
    return false;
  return rows.length===0 || (rows.length===1 && rows[0].tx===r.tx && rows[0].amount===r.amount &&
    rows[0].evidence===r.evidence && rows[0].seconds!==r.seconds);
}

function matchesProof(proof,r) {
  return proof && proof.tx===r.tx && proof.block===r.block && proof.evidence===r.evidence &&
    proof.program===r.program && proof.seconds===r.seconds && proof.amount===r.expected && r.amount===r.expected;
}

export function inspect(c,r,net,ledger,data,otherPaid=[],topic) {
  return readFacts(c,r,net,ledger,data,otherPaid,topic,false);
}

// The export exception belongs only to a direct, unambiguous non-receipt
// complaint. Keep issuer decisions, MCP evidence and audit findings unchanged.
export function inspectReceiptClaim(c,r,net,ledger,data) {
  const recover = participantCase(c) && c.status==='in_review' && !c.evidence && isReceiptClaim(c.text);
  return readFacts(c,r,net,ledger,data,[],undefined,recover);
}

async function readFacts(c,r,net,ledger,data,otherPaid,topic,recover) {
  if (!Number.isSafeInteger(c.program) || c.program<0) return gap('program_required');
  if (!r) return gap('missing_timesheet');
  if (r.address!==c.address || r.program!==c.program || !r.member ||
      r.key!=='report:'+c.program+':'+r.member || !signed(net,r) ||
      (c.evidence && (c.evidence.key!==r.key || c.evidence.signature!==r.signature)) ||
      (c.ref && participantCase(c) && (!id(c.id,c.ref) || id(c.id,c.ref)!==id(c.id,r.tx))))
    return gap('unverified_basis');
  if (!ledger) return gap('source_unavailable');
  for (let attempt=0;attempt<2;attempt++) {
    const [view, snapshot] = await Promise.all([net.snapshot(c.address),ledger.rewardSnapshot()]);
    if (snapshot.block!==view.block || !snapshot.blockHash || snapshot.blockHash!==view.blockHash) continue;
    let facts = await adapt(c,r,view,snapshot,net,otherPaid,topic);
    if (!facts.attendance) return facts;
    let proof, exportCheck;
    let payments=snapshot.payments;
    if (r.status==='paid' && recoverable(r,view,facts)) {
      proof=await ledger.readRewardProof(r,view);
      if (matchesProof(proof,r)) {
        const rewards=[...view.rewards.filter(row=>row.program!==r.program),proof];
        const verified=await adapt(c,r,{...view,rewards},snapshot,net,otherPaid,topic);
        if (verified.attendance && !verified.flags.length) {
          facts=verified;
          facts.payments.projection='verified_from_receipt';
        }
      }
    }
    if (recover && r.status==='paid' && ledger.verifyExport &&
        facts.flags.includes('wallet_credit_conflict') && facts.flags.includes('projection_conflict') &&
        facts.flags.every(f=>['wallet_credit_conflict','projection_conflict','amount_conflict',
          'distinct_transactions','repeated_row'].includes(f))) {
      proof=await ledger.readRewardProof(r,view);
      if (matchesProof(proof,r)) {
        exportCheck=await ledger.verifyExport(r,view,snapshot,proof);
        if (exportCheck) {
          exportCheck={...exportCheck,originalFlags:[...facts.flags]};
          // Re-run the ordinary checks on a private copy. Only replace this
          // member's rows, and only with the verified on-chain operation.
          payments=payments.filter(x=>x.program!==r.program || x.member!==r.member);
          payments.push({member:r.member,program:r.program,seconds:proof.seconds,amount:proof.amount,tx:proof.tx});
          facts=await adapt(c,r,view,{...snapshot,payments},net,otherPaid,topic);
          if (!facts.attendance) return facts;
        }
      }
    }
    const p = view.programs[c.program];
    // LeafEconomy reserves the published budget once. Only Reward decreases
    // an open program's balance. Closing returns the unused amount separately.
    const spent = payments.filter(x=>x.program===c.program).reduce((sum,x)=>sum+x.amount,0);
    const valid = [spent,p.budget,p.left].every(x=>Number.isSafeInteger(x)&&x>=0) &&
      spent <= p.budget && (p.open ? p.left===p.budget-spent : p.left===0);
    facts.budget.reconciled = valid;
    facts.budget.publication = await publication(p,data,net);
    const status = facts.budget.publication.status;
    if (exportCheck && (status!=='matched' || exportCheck.spent!==spent ||
        (await data.getEventByProgram(c.program))?.publication_tx_hash!==exportCheck.publication))
      return gap('unverified_export');
    if (!valid) facts.flags.push('budget_conflict');
    if (!['seed','matched'].includes(status)) facts.flags.push('publication_'+status);
    if (!valid || !['seed','matched'].includes(status)) {
      delete facts.budget.shortfall;
      delete facts.expectedMinusRecorded;
      delete facts.attendance.breakdown;
      facts.next = 'verify_records';
    }
    if (r.status==='paid' && !facts.flags.length) {
      proof ??= await ledger.readRewardProof(r,view);
      if (!matchesProof(proof,r)) {
        facts.flags.push('unverified_receipt');
        delete facts.attendance.breakdown;
        facts.next='verify_records';
      } else {
        facts.payments.confirmed=true;
        if (exportCheck) facts.payments.exportCheck=exportCheck;
        // A receipt can predate reconciliation of the operator's revision.
        // Make the mismatch visible without synthesizing a new revision.
        if (c.evidence?.paid===false) {
          facts.payments.revision_mismatch=true;
          facts.next='verify_payment_revision';
        }
      }
    }
    if (r.status==='pending' && !facts.flags.length && r.seconds<attendance.MIN_SECONDS && r.expected===0) {
      facts.attendance.minimum=attendance.MIN_SECONDS;
      facts.next='explain_minimum';
    }
    return facts;
  }
  return gap('stale_snapshot');
}
