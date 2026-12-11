import { localClient, reject, validate } from './tool-protocol.mjs';

export const roleOf = c => c.source === 'organizer' ? 'issuer' : 'arbiter';
const brief = c => ({ report_id: c.id, status: c.status, revision: c.evidence.revision });
const overview = a => ({
  audit_id: a.id, trigger: a.trigger || 'unknown', block: a.block, checked_at: a.checkedAt, balanced: a.balanced,
  eligible: a.eligible, payments: a.paid, waiting: a.waiting.length, issues: a.issues.length,
  priority: a.priority,
});

export function rememberAudit(store, result) {
  const prior = store.get('audit:latest');
  const history = store.get('audit:history') || [];
  store.transaction(data => {
    if (prior) data.set('audit:history', [overview(prior), ...history].slice(0, 29));
    data.set('audit:latest', result);
  });
}

function auditTool(store, name, args, context) {
  const a = store.get('audit:latest');
  if (name === 'get_audit_history') {
    return { items: [...(a ? [overview(a)] : []), ...(store.get('audit:history') || [])] };
  }
  if (!a) reject('audit_pending', 409);
  if ((args.audit_id && args.audit_id !== a.id) || (context.scope && context.scope !== a.id))
    reject('stale_audit', 409);
  if (name === 'get_audit_snapshot') return overview(a);
  if (name === 'get_discrepancies') return { groups: a.groups };
  const group = a.groups[args.group ?? args.first];
  if (!group) reject('unknown_group');
  if (name === 'get_related_cases') {
    const ids = a.issues.filter(i => i.program === group.program && i.kind === group.kind).flatMap(i => i.caseIds);
    return { case_ids: [...new Set(ids)] };
  }
  if (name !== 'submit_audit_report') reject('forbidden_tool', 403);
  const focus = ['balance','duplicate','orphan'].includes(group.kind) ? 'ledger'
    : ['overlap','changed','unverified'].includes(group.kind) ? 'attendance' : 'receipts';
  if (args.focus !== focus) reject('invalid_focus');
  if (a.priority && a.priority.first !== args.first) reject('priority_recorded', 409);
  const priority = a.priority || { first: args.first, focus, usedModel: context.usedModel === true,
    source: context.external ? 'external' : 'internal' };
  store.set('audit:latest', { ...a, priority });
  return { audit_id: a.id, priority };
}

// Substitute these ports when changing the store or the payment service.
export function createTools({ store, cases, get, evidence, recommend, clarify, minimum }) {
  function execute(role, name, args, context) {
    if (role === 'auditor') return auditTool(store, name, args, context);
    if (name === 'list_cases' || name === 'list_applications') {
      return { items: cases().filter(c => roleOf(c) === role && c.evidence && !c.inspecting &&
        c.status === 'in_review' && !c.automaticReview && (!context.scope || c.id === context.scope)).map(evidence) };
    }
    const c = get(args.report_id);
    if (roleOf(c) !== role || (context.scope && context.scope !== c.id)) reject('case_scope', 403);
    const e = c.evidence;
    if (!e || (args.revision && e.revision !== args.revision) ||
        (context.revision && e.revision !== context.revision)) reject('stale_evidence', 409);
    const r = store.get(e.key);
    if (!r || r.signature !== e.signature) reject('stale_evidence', 409);
    const settled = r.status === 'paid' || ['approved', 'already_paid'].includes(c.status);
    const paid = settled || e.paid;
    switch (name) {
      case 'get_evidence': return evidence(c);
      case 'get_operation': return {
        paid, amount: paid ? c.amount ?? r.amount ?? e.paidAmount ?? null : null,
        tx: paid ? c.tx ?? r.tx ?? e.receipt ?? null : null,
      };
      case 'get_application': return { ...brief(c), role: r.role, program: e.program };
      case 'get_attendance': return { seconds: e.seconds, sessions: r.perSession };
      case 'get_applicable_rules':
      case 'get_reward_rules': return { minimum_seconds: minimum, hourly_rate: e.hourly_rate, rounding: 'floor_total_seconds' };
      case 'check_eligibility': return { eligible: !paid && !!e.hourly_rate, paid, expected: e.expected };
    }
    if (c.inspecting || (context.external && c.automaticReview)) reject('review_in_progress',409);
    if (name === 'request_clarification') {
      clarify(c, args.reason);
      return brief(c);
    }
    if (!['submit_reward_proposal','submit_recommendation','escalate_case'].includes(name)) reject('forbidden_tool',403);
    if (name === 'escalate_case') {
      if (c.status !== 'in_review') reject('case_closed',409);
      c.analysis = { ...c.analysis, subject: args.reason };
    }
    const outcome = args.outcome ?? 'needs_review';
    if (outcome === 'recommend_payment' && settled) reject('already_settled',409);
    recommend(c, { revision: args.revision, outcome, explanation: args.explanation || 'Нужна проверка.',
      source: context.external ? 'external' : context.source || 'stub' });
    return brief(c);
  }

  function run(role, name, args, context = { external: true }) {
    validate(role, name, args);
    const start = Date.now();
    let result = 'ok';
    try {
      return execute(role, name, args, context);
    } catch (e) {
      result = typeof e.code === 'string' ? e.code : 'failed';
      throw e;
    } finally {
      // Do not log prompts, credentials, wallet IDs, arguments or free text.
      const event = { at: start, ms: Date.now() - start, role, name, result,
        external: !!context.external, ref: result === 'ok' ? args.report_id || args.audit_id || context.scope : undefined };
      store.set('agents:log', [event, ...(store.get('agents:log') || [])].slice(0, 300));
    }
  }
  return {
    external: (role, name, args) => run(role, name, args),
    client: (role, context) => localClient(role, (name, args) => run(role, name, args, context)),
  };
}
