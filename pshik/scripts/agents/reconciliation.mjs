// Diagnostic evidence for the operator. A difference is never a payment order.
function paymentReview(report, rows) {
  const ids = new Set();
  for (const { tx } of rows) {
    if (typeof tx !== 'string' || !tx.trim()) return { check: 'verify_transaction_ids' };
    const id = tx.trim();
    ids.add(/^0x[0-9a-f]+$/i.test(id) ? id.toLowerCase() : id);
  }
  if (ids.size !== rows.length) return { check: 'verify_repeated_transaction', distinctTransactions: ids.size };
  if (rows.length > 1) return { check: 'verify_reversal_or_separate_basis', distinctTransactions: ids.size };
  const [payment] = rows;
  if (report.status !== 'paid' || payment.tx !== report.tx ||
      !Number.isSafeInteger(report.expected) || report.expected <= 0 ||
      !Number.isSafeInteger(payment.amount) || payment.amount < 0) return { check: 'verify_receipt' };
  if (!Number.isSafeInteger(report.seconds) || report.seconds <= 0 || payment.seconds !== report.seconds) {
    return { check: 'verify_attendance', reportedSeconds: report.seconds, receiptSeconds: payment.seconds };
  }
  return { check: 'verify_adjustment', expectedMinusRecorded: report.expected - payment.amount };
}

// Inputs are a complete snapshot of one ledger and its attendance records.
// A pending signature alone does not establish a right to payment.
export function reconcile({ block, balanced, reports, payments, cases, now, grace }) {
  const issues = [];
  const waiting = [];
  const receipts = new Map();
  const related = new Map();
  const keyOf = (row) => row.program + ':' + row.member;
  for (const payment of payments) {
    const key = keyOf(payment);
    if (!receipts.has(key)) receipts.set(key, []);
    receipts.get(key).push(payment);
  }
  for (const c of cases) {
    if (!c.evidence) continue;
    const key = c.evidence.key;
    if (!related.has(key)) related.set(key, []);
    related.get(key).push(c);
  }

  let eligible = 0;
  const intervals = new Map();
  for (const r of reports) {
    const key = keyOf(r);
    const paid = receipts.get(key) || [];
    receipts.delete(key);
    const linked = related.get(r.key) || [];
    const confirmed = linked.filter(c => c.evidence.signature === r.signature && c.confirmedAt);
    const item = { key: r.key, program: r.program, expected: r.expected,
      caseIds: linked.map(c => c.id), payments: paid.map(p => ({ tx: p.tx, amount: p.amount })) };
    const flag = (kind, details = {}) => issues.push({ ...item, kind, ...details });
    const entitled = r.expected > 0 && (r.status === 'paid' || (r.status === 'pending' && confirmed.length > 0));
    if (entitled) {
      eligible++;
      if (!intervals.has(r.member)) intervals.set(r.member, []);
      const prior = intervals.get(r.member);
      for (const [start, end] of r.intervals) {
        const other = prior.find(p => p.key !== r.key && start < p.end && end > p.start);
        if (other) {
          issues.push({ ...item, kind: 'overlap', other: other.key });
          break;
        }
      }
      for (const [start, end] of r.intervals) prior.push({ start, end, key: r.key });
    }
    const mismatch = paid.some(p => p.amount !== r.expected || p.seconds !== r.seconds);
    const details = paid.length > 1 || mismatch ? { review: paymentReview(r, paid) } : {};
    if (paid.length > 1) flag('duplicate', details);
    if (paid.length) {
      if (!entitled) flag('unverified');
      if (mismatch) flag('mismatch', details);
      if (r.status !== 'paid' || !paid.some(p => p.tx === r.tx)) flag('status');
    } else if (r.status === 'paid' || linked.some(c => c.status === 'paying')) {
      flag('receipt');
    } else if (entitled) {
      const due = Math.min(...confirmed.map(c => c.confirmedAt)) + grace;
      if (now >= due) flag('missing');
      else waiting.push({ ...item, due });
    } else if (linked.length && !confirmed.length) {
      flag('changed');
    }
  }
  for (const [key, paid] of receipts) {
    for (const kind of paid.length > 1 ? ['orphan', 'duplicate'] : ['orphan']) {
      issues.push({ key: 'report:' + key, program: paid[0].program, kind, caseIds: [],
        payments: paid.map(p => ({ tx: p.tx, amount: p.amount })) });
    }
  }
  if (!balanced) issues.push({ kind: 'balance', key: 'ledger', caseIds: [], payments: [] });
  // Only aggregated groups go to the model. The complete findings stay on the server.
  const groups = new Map();
  for (const issue of issues) {
    const id = issue.kind + ':' + (issue.program ?? 'all');
    if (!groups.has(id)) groups.set(id, { kind: issue.kind, program: issue.program, count: 0, linked: 0 });
    const group = groups.get(id);
    group.count++;
    if (issue.caseIds.length) group.linked++;
  }
  return { block, checkedAt: now, balanced, eligible, paid: payments.length,
    issues, waiting, groups: [...groups.values()] };
}
