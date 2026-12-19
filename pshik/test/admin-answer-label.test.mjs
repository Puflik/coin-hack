import test from 'node:test';
import assert from 'node:assert/strict';
import { repository } from '../server/db.mjs';
import { summary } from '../scripts/integration.mjs';

// The answer must match the audit record; automated or stale text is not an admin reply.
test('marks only the recorded administrator resolution', async () => {
  const row = { id: '1', wallet_address: '0x' + '1'.repeat(40), topic: 'other', reference: '', source: 'telegram',
    body: 'test', status: 'resolved', created_at: new Date(), legacy_answer: 'Проверили',
    resolution_actor: 'admin-id', resolution_reason: 'Проверили' };
  const repo = repository({ execute: async () => ({ rows: [row] }) });
  assert.equal(summary(await repo.getCase('1')).answer_by_admin, true);
  row.resolution_actor = 'arbiter';
  assert.equal(summary(await repo.getCase('1')).answer_by_admin, false);
  row.resolution_actor = 'admin-id';
  row.resolution_reason = 'Устаревший ответ';
  assert.equal(summary(await repo.getCase('1')).answer_by_admin, false);
});
