import test from 'node:test';
import assert from 'node:assert/strict';
import { localClient, respond, toolsFor, validate } from '../scripts/tool-protocol.mjs';

test('таблицы ролей не пересекаются и не содержат команды проведения', () => {
  const names = ['issuer','auditor','arbiter'].flatMap(role => toolsFor(role).map(t => t.name));
  assert.equal(names.length, 18);
  assert.equal(new Set(names).size, 18);
  assert.ok(!names.includes('approve') && !names.includes('settle'));
  assert.throws(() => validate('issuer','submit_recommendation',{}), /forbidden_tool/);
  assert.throws(() => validate('auditor','get_related_cases',{audit_id:'a',group:-1}), /invalid_arguments/);
  assert.throws(() => validate('arbiter','get_evidence',{report_id:'a',amount:3}), /invalid_arguments/);
  assert.throws(() => validate('arbiter','get_evidence',{report_id:''}), /invalid_arguments/);
});

test('локальный клиент ограничивает число шагов, уведомление не вызывает инструмент', () => {
  let calls = 0;
  const invoke = () => ({ n: ++calls });
  assert.equal(respond('arbiter',{jsonrpc:'2.0', method:'tools/call'},invoke), undefined);
  const call = localClient('arbiter',invoke,1);
  assert.deepEqual(call('list_cases'),{n:1});
  assert.throws(() => call('list_cases'), /tool_budget/);
  assert.equal(calls,1);
});
