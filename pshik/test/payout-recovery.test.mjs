import assert from 'node:assert/strict';
import test from 'node:test';
import { integration } from '../scripts/integration.mjs';

test('после перезапуска существующий Reward завершает дело и табель без второй выплаты', async () => {
  const c = { id: 'case-1', address: 'student', status: 'paying', approvedBy: 'operator', evidence: { program: 0, key: 'report:0:m' } };
  const report = { key: c.evidence.key, status: 'pending', seconds: 12600 };
  const reward = { program: 0, tx: 'confirmed-tx', amount: 21, evidence: 'evidence', block: 91, seconds: 12600, time: 200 };
  const writes = [];
  const repo = {
    pendingPayoutCases: async () => [{ id: c.id }],
    getCase: async () => structuredClone(c),
    getReport: async () => structuredClone(report),
    transaction: async (fn) => fn({
      saveCase: async (value) => writes.push(['case', value]),
      saveReport: async (value) => writes.push(['report', value]),
    }),
  };
  const net = {
    snapshot: async () => ({ rewards: [reward] }),
    operator: () => assert.fail('Подтверждённое начисление уже находится в цепочке'),
  };
  const core = integration({ repo, net });
  await core.recoverPayouts((error) => { throw error; });
  assert.deepEqual(writes.map(([type, value]) => [type, value.status, value.amount, value.tx]), [
    ['report', 'paid', 21, 'confirmed-tx'],
    ['case', 'approved', 21, 'confirmed-tx'],
  ]);
});

test('запоздавшая рекомендация от предыдущей ревизии не меняет дело', async () => {
  const c = { id: 'case-1', status: 'in_review', evidence: { revision: 'new', hourly_rate: 6, paid: false } };
  const tx = {
    lockCase: async () => {},
    getCase: async () => c,
    saveRecommendation: () => assert.fail('Ревизия устарела'),
  };
  const core = integration({ repo: { transaction: (fn) => fn(tx) } });
  await assert.rejects(core.recordRecommendation(c.id, {
    revision: 'old', outcome: 'recommend_payment', source: 'external', explanation: 'Подтверждено',
  }), { status: 409 });
  assert.equal(c.status, 'in_review');
});
