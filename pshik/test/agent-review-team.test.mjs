import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewTogether } from '../scripts/agents/review-team.mjs';

function example() {
  const payment = { program: 0, member: 'm', amount: 5, seconds: 3600, tx: 'tx', evidence: 'sig' };
  const report = { ...payment, address: 'a', status: 'paid', role: 1, perSession: [3600],
    expected: 5, intervals: [[0,3600]], key: 'report:0:m' };
  const input = { report, subject: 'duration', evidence: { seconds: 3600, hourly_rate: 5, expected: 5 } };
  const view = { block: 1, me: { address: 'a', memberId: 'm' }, rewards: [payment],
    programs: [{ rate: [0,5], my: { role: 1, paid: true } }] };
  const ledger = { block: 1, balanced: true, payments: [payment] };
  return { input, view, ledger, ports: { issuer: async () => view, auditor: async () => ledger } };
}

test('issuer and auditor run concurrently, only structured facts reach the arbiter', async () => {
  const { input, view, ledger } = example();
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  const result = await reviewTogether(input, {
    issuer: async () => { await gate; return view; },
    auditor: async () => { unblock(); return ledger; },
  }, undefined, 100);
  assert.equal(result.arbiter.recommendation, 'ask_duration');
  assert.equal(result.attempts, 1);
  assert.equal(JSON.stringify(result).includes('sig'), false);
});

test('organizer input only changes advice, fresh conflicts take precedence', async () => {
  const { input, ports, ledger, view } = example();
  const advice = async answer => (await reviewTogether(input, ports, answer)).arbiter.recommendation;
  assert.equal(await advice({ choice: 'minutes', minutes: 120 }), 'check_timesheet');
  assert.equal(await advice({ choice: 'minutes', minutes: 60 }), 'explain_record');
  input.subject = 'amount';
  assert.equal(await advice(), 'ask_rate');
  assert.equal(await advice({ choice: 'different' }), 'check_assignment');
  assert.equal(await advice({ choice: 'manual' }), 'manual');
  view.programs[0].my.role = 2;
  assert.equal(await advice({ choice: 'matches' }), 'check_records');
  view.programs[0].my.role = 1;
  ledger.payments.push({ ...ledger.payments[0], tx: 'second' });
  assert.equal(await advice({ choice: 'matches' }), 'check_records');
});

test('bounded retry, inconsistent block and timeout cannot confirm a record', async () => {
  const { input, ports, ledger } = example();
  let calls = 0;
  ports.auditor = async () => { if (!calls++) throw Error('offline'); return ledger; };
  assert.equal((await reviewTogether(input, ports)).attempts, 2);
  ledger.block = 2;
  assert.equal((await reviewTogether(input, ports)).arbiter.recommendation, 'retry_checks');
  let signal;
  ports.issuer = s => { signal = s; return new Promise(() => {}); };
  assert.equal((await reviewTogether(input, ports, undefined, 15)).arbiter.recommendation, 'retry_checks');
  assert.ok(signal.aborted);
});
