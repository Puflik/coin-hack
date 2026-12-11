import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile } from '../../arbiter_demo/js/reconciliation.mjs';

function batch() {
  const reports = Array.from({ length: 24 }, (_, i) => ({
    member: String(i), program: 0, key: 'report:0:' + i, status: 'pending', signature: 's' + i,
    intervals: [[0, 3600]], seconds: 3600, expected: 6,
  }));
  const cases = reports.map(({ key, signature }) => ({ id: key, confirmedAt: 10, evidence: { key, signature } }));
  const payments = reports.slice(1).map((r, i) => {
    Object.assign(r, { status: 'paid', tx: 'tx' + i });
    return { member: r.member, program: 0, seconds: 3600, amount: 6, tx: r.tx };
  });
  return { reports, payments, cases, block: 5, balanced: true, grace: 100, now: 110 };
}
const kinds = input => reconcile(input).issues.map(i => i.kind);

test('24 подтверждения, 23 выплаты, баланс сходится, пропуск связан с одним делом', () => {
  const input = batch();
  const result = reconcile(input);
  assert.deepEqual(result, reconcile(input));
  assert.deepEqual([result.eligible, result.paid, result.issues.length], [24, 23, 1]);
  assert.deepEqual(result.issues[0].caseIds, ['report:0:0']);
  assert.deepEqual(result.groups, [{ kind: 'missing', count: 1, linked: 1, program: 0 }]);
  assert.deepEqual(kinds({ ...input, now: 109 }), []);
  assert.equal(reconcile({ ...input, now: 109 }).waiting.length, 1);
  input.cases[0].status = 'paying';
  assert.deepEqual(kinds(input), ['receipt']);
  input.cases.shift();
  assert.deepEqual(kinds(input), []);
});

test('число выплат совпало, но получатель другой, есть повтор и ошибка суммы', () => {
  const input = batch();
  input.payments.push({ ...input.payments[0], member: 'other' });
  assert.deepEqual(kinds(input), ['missing', 'orphan']);
  input.payments.push({ ...input.payments[0], amount: 7 });
  assert.deepEqual(kinds({ ...input, balanced: false }), ['missing', 'duplicate', 'mismatch', 'orphan', 'balance']);
});

test('изменение версии табеля и пересечение занятости одного участника', () => {
  const input = batch();
  input.reports[0].signature = 'changed';
  assert.deepEqual(kinds(input), ['changed']);
  input.reports.push({ ...input.reports[1], program: 3, key: 'report:3:1' });
  assert.deepEqual(kinds(input), ['changed', 'overlap', 'receipt']);
});
