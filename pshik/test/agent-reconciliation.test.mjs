import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile } from '../scripts/agents/reconciliation.mjs';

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

test('разница сумм не заменяет проверку длительности и ссылки на квитанцию', () => {
  const data = batch();
  const report = data.reports[1];
  const row = data.payments[0];
  const issue = () => reconcile(data).issues.find(i => i.kind === 'mismatch');
  report.expected = 10;
  row.amount = 8;
  assert.deepEqual(issue().review, { check: 'verify_adjustment', expectedMinusRecorded: 2 });
  assert.deepEqual(issue().payments, [{ tx: row.tx, amount: 8 }]);
  assert.deepEqual(issue().caseIds, [report.key]);
  row.amount = 12;
  assert.equal(issue().review.expectedMinusRecorded, -2);
  row.seconds = 60;
  assert.deepEqual(issue().review, { check: 'verify_attendance', reportedSeconds: 3600, receiptSeconds: 60 });
  row.tx = 'other';
  assert.deepEqual(issue().review, { check: 'verify_receipt' });
});

test('аудит различает разные транзакции, повторы идентификатора и неполные данные', () => {
  const data = batch();
  data.reports[1].expected = 5;
  const row = data.payments[0];
  row.tx = data.reports[1].tx = '0xAb';
  row.amount = 5;
  const second = { ...row, tx: '0xCd' };
  data.payments.push(second);
  const review = () => reconcile(data).issues.find(i => i.kind === 'duplicate').review;
  assert.deepEqual(review(), { check: 'verify_reversal_or_separate_basis', distinctTransactions: 2 });
  second.tx = '0xab';
  assert.deepEqual(review(), { check: 'verify_repeated_transaction', distinctTransactions: 1 });
  second.amount = 7;
  assert.deepEqual(reconcile(data).issues.find(i => i.kind === 'mismatch').review, review());
  second.tx = '';
  assert.deepEqual(review(), { check: 'verify_transaction_ids' });
  assert.deepEqual(reconcile(data).groups.find(g => g.kind === 'duplicate'),
    { kind: 'duplicate', program: 0, count: 1, linked: 1 });
});
