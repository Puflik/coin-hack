// Portable, read-only analysis. Inputs are already scoped to a single
// participant and event by the adapter. Never infer a payout or a reversal.
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => natural(value) && value > 0;
const valid = row => row.id && natural(row.amount) && positive(row.seconds);
const same = (a,b) => a.id === b.id && a.amount === b.amount && a.seconds === b.seconds;
const sortRows = rows => [...rows].sort((a,b) => a.id.localeCompare(b.id) ||
  a.amount - b.amount || a.seconds - b.seconds);

// Registrations describe how the participant signed up. They cannot establish
// a volunteer assignment, prove attendance, or grant a higher rate.
function registrationCheck(history, current) {
  if (!Array.isArray(history?.events)) return {status:'unavailable'};
  const complete = history.coverage === 'from_genesis';
  let role = complete ? 0 : null;
  let conflict = false;
  for (const event of history.events) {
    if (event.action === 'enroll' && [1,2,3].includes(event.role)) {
      if (role) conflict = true;
      role = event.role;
    } else if (event.action === 'withdraw' && event.role === 0) {
      if (role === 0) conflict = true;
      role = 0;
    } else return {status:'unavailable'};
  }
  const status = role === null ? 'outside_window' : conflict || role !== current ? 'conflict' : 'consistent';
  return {...history,status};
}

// A Reward record and its wallet Flow are two views of a single transaction.
// Require a one-to-one match, independent of ordering and current balance.
function creditCheck(ledger, credits) {
  if (!Array.isArray(credits)) return {status:'unavailable'};
  const remaining = new Map();
  for (const credit of credits) {
    if (!credit.id || !positive(credit.amount) || remaining.has(credit.id))
      return {status:'conflict',count:credits.length};
    remaining.set(credit.id,credit.amount);
  }
  for (const row of ledger) {
    if (!remaining.has(row.id) || remaining.get(row.id)!==row.amount)
      return {status:'conflict',count:credits.length};
    remaining.delete(row.id);
  }
  return {status:remaining.size?'conflict':'matched',count:credits.length};
}

export function diagnose({ block, balanced, record, program, ledger, receipts, subject, registration, credits }) {
  const attendance = { source: 'timesheet', coverage: 'current_only',
    seconds: record.seconds, sessions: record.sessions };
  const roles = { source: 'program', coverage: 'current_only', recorded: record.role,
    current: program.role, rate: program.rate };
  const budget = { source: 'program', available: natural(program.left) ? program.left : null,
    open: program.open === true };
  const payments = { source: 'reward_log', rows: ledger };
  roles.registration = registrationCheck(registration,program.role);
  payments.credits = creditCheck(ledger,credits);
  const flags = [];
  const result = { block, expected: record.expected, flags, attendance, roles, budget, payments };
  if (!balanced) flags.push('ledger_unbalanced');
  if (!positive(record.seconds) || !Array.isArray(record.sessions) ||
      !record.sessions.every(natural) || record.sessions.reduce((a,b) => a+b, 0) !== record.seconds ||
      !record.validTime) flags.push('attendance_conflict');
  if (!positive(record.role) || record.role !== program.role) flags.push('role_conflict');
  if (roles.registration.status === 'conflict') flags.push('registration_conflict');
  if (!positive(program.rate) || !natural(record.expected) ||
      program.calculated !== record.expected) flags.push('rule_conflict');
  if (!ledger.every(valid) || !receipts.every(valid)) flags.push('invalid_receipt');
  const unique = new Set(ledger.map(row => row.id));
  if (unique.size < ledger.length) flags.push('repeated_row');
  if (unique.size > 1) flags.push('distinct_transactions');
  if (payments.credits.status === 'conflict') flags.push('wallet_credit_conflict');
  const ordered = sortRows(receipts);
  if (ledger.length !== receipts.length || !sortRows(ledger).every((p,i) => same(p,ordered[i])))
    flags.push('projection_conflict');
  if (ledger.length) {
    if (!program.paid || record.status !== 'paid' || !record.receipt ||
        !receipts.some(r => same(r, record.receipt) && r.basisMatches)) flags.push('basis_conflict');
    if (ledger.some(p => p.seconds !== record.seconds)) flags.push('duration_conflict');
    if (ledger.some(p => p.amount !== record.expected)) {
      // Only a unique, independently consistent transaction admits a meaningful delta.
      if (!flags.length && ledger.length === 1) result.expectedMinusRecorded = record.expected - ledger[0].amount;
      flags.push('amount_conflict');
    }
  } else if (program.paid !== false || record.status !== 'pending' || record.receipt) {
    flags.push('missing_receipt');
  } else {
    if (!natural(program.left) || program.open !== true) flags.push('program_unavailable');
    else if (program.left < record.expected) {
      flags.push('budget_shortfall');
      budget.shortfall = record.expected - program.left;
    }
  }
  const action = {
    registration_conflict: 'verify_registration', wallet_credit_conflict: 'verify_wallet_credits',
    repeated_row: 'verify_export', distinct_transactions: 'verify_reversal_or_separate_basis',
    amount_conflict: 'verify_adjustment', budget_shortfall: 'verify_funding',
    duration_conflict: 'verify_attendance', attendance_conflict: 'verify_attendance',
    role_conflict: 'verify_assignment', rule_conflict: 'verify_rules',
  };
  result.next = flags.length ? action[flags[0]] || 'verify_records'
    : subject === 'duration' ? 'verify_attendance'
    : subject === 'amount' ? 'verify_assignment'
    : subject === 'clarify' ? 'clarify_claim'
    : ledger.length ? 'verify_claim' : 'verify_authorization';
  return result;
}

// Explain the output of the schedule normalizer. It owns the day limit and
// chooses the credited intervals. This sweep never decides eligibility.
export function explainAttendance(visits, sessions, {paidIntervals, total}) {
  if (!positive(total) || ![visits,sessions,paidIntervals].every(Array.isArray)) return;
  const changes = new Map();
  function add(a,b,kind) {
    if (!natural(a) || !natural(b) || b <= a || b > 253402282799) return false;
    for (const t of [a,b]) {
      if (!changes.has(t)) changes.set(t,[0,0,0]);
      changes.get(t)[kind] += t === a ? 1 : -1;
    }
    return true;
  }
  for (const v of visits) if (!Array.isArray(v) || v.length !== 2 || !add(v[0],v[1],0)) return;
  for (const s of sessions) if (!add(s?.start,s?.end,1)) return;
  for (const v of paidIntervals) if (!Array.isArray(v) || !add(v[0],v[1],2)) return;
  let previous, active=0, scheduled=0, paid=0;
  let submitted=0, overlap=0, outside=0, capped=0, credited=0;
  const spans=[];
  for (const t of [...changes.keys()].sort((a,b)=>a-b)) {
    const seconds = previous === undefined ? 0 : t-previous;
    if (paid && (!active || !scheduled || paid !== 1)) return;
    if (active) {
      submitted += seconds*active;
      overlap += seconds*(active-1);
      if (!scheduled) outside += seconds;
      else if (!paid) capped += seconds;
      else {
        credited += seconds;
        if (spans.at(-1)?.[1] === previous) spans.at(-1)[1] = t;
        else spans.push([previous,t]);
      }
    }
    const [v,s,p] = changes.get(t);
    active += v;
    scheduled += s;
    paid += p;
    previous = t;
  }
  if (!natural(submitted) || credited !== total || submitted !== overlap+outside+capped+credited) return;
  return {submitted,overlap,outside,capped,credited,spans:spans.slice(0,3),more:spans.length > 3};
}

// A reviewer gets only the figures needed to request the missing document.
// There is no authorization, correction or payout operation in this interface.
export function documentRequest(facts) {
  if (!Array.isArray(facts?.flags) || !natural(facts.block) || !positive(facts.expected) || !facts.attendance?.signed_intervals) return;
  const {expected, payments, budget} = facts;
  const rows = payments?.rows;
  if (!Array.isArray(rows) || !rows.every(valid)) return;
  if (!facts.flags.length && payments.confirmed && payments.revision_mismatch &&
      rows.length===1 && rows[0].amount===expected) return {kind:'payment_revision',amount:expected};
  if (facts.flags.length!==1) return;
  const [reason] = facts.flags;
  if (reason === 'amount_conflict' && rows.length === 1 && expected !== rows[0].amount &&
      facts.expectedMinusRecorded === expected-rows[0].amount)
    return {kind:'adjustment',expected,recorded:rows[0].amount};
  if (reason === 'distinct_transactions' && rows.length > 1 &&
      new Set(rows.map(r=>r.id)).size === rows.length && rows.every(r=>r.amount === expected))
    return {kind:'grounds',count:rows.length,amount:expected};
  if (reason === 'budget_shortfall' && !rows.length && budget?.open === true &&
      natural(budget.available) && expected > budget.available && budget.shortfall === expected-budget.available)
    return {kind:'funding',expected,available:budget.available};
}
