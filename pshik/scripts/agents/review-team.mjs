// Read-only cross-check for a disputed, already recorded reward. No settlement port.
import { reconcile } from './reconciliation.mjs';

export function checkIssuer({ report, evidence }, view) {
  const program = view.programs[report.program];
  const receipts = view.rewards.filter(row => row.program === report.program);
  const receipt = receipts[0];
  const rate = program?.rate?.[report.role];
  const matches = view.me.memberId === report.member && view.me.address === report.address &&
    program?.my?.paid === true && program.my.role === report.role &&
    rate === evidence.hourly_rate && Array.isArray(report.perSession) &&
    report.perSession.every(n => Number.isSafeInteger(n) && n >= 0) &&
    report.perSession.reduce((a,b) => a+b, 0) === evidence.seconds &&
    receipts.length === 1 && receipt.tx === report.tx && receipt.amount === evidence.expected &&
    receipt.seconds === evidence.seconds && receipt.evidence === report.evidence;
  return { block: view.block, check: matches ? 'consistent' : 'conflict' };
}

export function checkAuditor({ report }, ledger) {
  const payments = ledger.payments.filter(p => p.member === report.member && p.program === report.program);
  const { issues } = reconcile({ ...ledger, reports: [report], payments, cases: [], now: 0, grace: 0 });
  return { block: ledger.block, check: issues.length ? 'conflict' : 'consistent',
    issues: issues.map(i => i.kind) };
}

function decide({ subject, evidence }, answer, issuer, auditor) {
  if ([issuer, auditor].some(r => r.check === 'unavailable')) return 'retry_checks';
  if (issuer.block !== auditor.block) return 'retry_checks';
  if ([issuer, auditor].some(r => r.check === 'conflict')) return 'check_records';
  if (!answer) return subject === 'duration' ? 'ask_duration' : 'ask_rate';
  if (answer.choice === 'manual') return 'manual';
  if (subject === 'duration' && answer.choice === 'minutes') {
    return answer.minutes * 60 === evidence.seconds ? 'explain_record' : 'check_timesheet';
  }
  if (subject === 'amount' && answer.choice === 'different') return 'check_assignment';
  return answer.choice === 'matches' ? 'explain_record' : 'manual';
}

async function read(port, check, input, signal) {
  try {
    const data = await port(signal);
    if (!Number.isSafeInteger(data.block) || data.block < 0) throw Error('missing block');
    return check(input, data);
  } catch {
    return { check: 'unavailable' };
  }
}

// The arbiter runs both roles on the same case version. Retry only reads,
// once, for unavailable or out-of-sync snapshots. No participant text here.
export async function reviewTogether(input, ports, answer, timeoutMs = 1800) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ check: 'unavailable' });
      }, timeoutMs);
    });
    const bounded = (port, check) => Promise.race([read(port, check, input, controller.signal), timeout]);
    const [issuer, auditor] = await Promise.all([
      bounded(ports.issuer, checkIssuer), bounded(ports.auditor, checkAuditor),
    ]);
    clearTimeout(timer);
    const recommendation = decide(input, answer, issuer, auditor);
    if (recommendation !== 'retry_checks' || attempt === 2 || controller.signal.aborted) {
      return { issuer, auditor, arbiter: { recommendation }, attempts: attempt };
    }
  }
}
