// Transport-independent MCP tools. Only the server chooses the principal.
const id = { type: 'string', pattern: '^[a-zA-Z0-9._-]{1,64}$' };
const index = { type: 'integer', minimum: 0, maximum: 1000000 };
const enumeration = (...values) => ({ type: 'string', enum: values });
const report = { report_id: id };
const revision = { ...report, revision: id };
const bundle = { ...revision, bundle_id:id };
const snapshot = { audit_id: id };
const decision = {
  ...revision,
  outcome: enumeration('recommend_payment', 'already_paid', 'needs_review'),
  explanation: { type: 'string', minLength: 1, maxLength: 500 },
};
const tool = (name, description, properties = {}) => ({
  name, description, inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
});

const registry = {
  issuer: [
    tool('list_corrections', 'Расхождения по уже выплаченным наградам для сверки без перевода'),
    tool('list_applications', 'Заявки организатора, ожидающие проверки'),
    tool('get_application', 'Роль и версия подтверждённой заявки', report),
    tool('get_attendance', 'Подтверждённое время по сменам', report),
    tool('get_reward_rules', 'Ставка, минимум участия и правило округления', report),
    tool('check_eligibility', 'Допустимый исход по текущей версии табеля', revision),
    tool('submit_reward_proposal', 'Предложить начисление без перевода средств', decision),
  ],
  auditor: [
    tool('get_audit_snapshot', 'Последний снимок сверки и номер блока'),
    tool('get_discrepancies', 'Группы расхождений в этом снимке', snapshot),
    tool('get_related_cases', 'Связанные дела по индексу группы с нуля', { ...snapshot, group: index }),
    tool('get_audit_history', 'Последние сводки проверок'),
    tool('submit_audit_report', 'Сохранить приоритет проверки группы', {
      ...snapshot, first: index, focus: enumeration('receipts', 'attendance', 'ledger'),
    }),
  ],
  arbiter: [
    tool('list_investigations', 'Открытые споры о наградах, включая дела без готового табеля'),
    tool('get_case_audit', 'Собрать факты и выявить расхождения по текущей версии обращения', revision),
    tool('get_payment_history', 'Операции участника по программе из проверяемого снимка', bundle),
    tool('get_attendance_history', 'Текущая версия табеля и ограничения доступной истории', bundle),
    tool('get_role_history', 'Роль в табеле и текущая роль в программе', bundle),
    tool('get_budget_status', 'Доступность средств в проверяемой программе', bundle),
    tool('list_cases', 'Обращения с проверенными табелями'),
    tool('get_evidence', 'Подтверждённые факты дела', report),
    tool('get_operation', 'Сведения об операции по основанию дела', report),
    tool('get_applicable_rules', 'Применимое правило начисления', report),
    tool('escalate_case', 'Передать дело на ручную проверку', {
      ...revision, reason: enumeration('duration', 'amount', 'order', 'transfer', 'clarify', 'unavailable', 'invalid'),
    }),
    tool('submit_recommendation', 'Сохранить рекомендацию для оператора', decision),
  ],
};

registry.legacy = registry.arbiter.filter(t =>
  ['list_cases','get_evidence','submit_recommendation'].includes(t.name));

export function reject(code, status = 400) {
  throw Object.assign(new Error(code), { code, status });
}

export function toolsFor(role) {
  if (!Object.hasOwn(registry, role)) reject('unknown_role', 403);
  return registry[role];
}

export function validate(role, name, args) {
  const spec = toolsFor(role).find(t => t.name === name);
  if (!spec) reject('forbidden_tool', 403);
  const fields = spec.inputSchema.properties;
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(key => !Object.hasOwn(fields, key))) reject('invalid_arguments');
  for (const [key, schema] of Object.entries(fields)) {
    if (!Object.hasOwn(args, key)) reject('invalid_arguments');
    const value = args[key];
    if (schema.type === 'integer') {
      if (!Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum) reject('invalid_arguments');
    } else if (typeof value !== 'string' || (schema.enum && !schema.enum.includes(value)) ||
      (schema.pattern && !new RegExp(schema.pattern).test(value)) ||
      value.trim().length < schema.minLength || value.length > schema.maxLength) reject('invalid_arguments');
  }
}

// The same request handler serves stdio and the in-process transport.
export function respond(role, request, invoke) {
  const { id, method, params } = request || {};
  const error = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  const result = value => ({ jsonrpc: '2.0', id, result: value });
  if (request?.jsonrpc !== '2.0' || typeof method !== 'string') return error(-32600, 'Invalid Request');
  if (id === undefined) return;
  if (method === 'initialize') return result({
    protocolVersion: '2025-06-18', capabilities: { tools: {} },
    serverInfo: { name: 'pshik-' + (role === 'legacy' ? 'arbiter' : role), version: role === 'legacy' ? '1.0.0' : '2.0.0' },
  });
  if (method === 'ping') return result({});
  if (method === 'tools/list') return result({ tools: toolsFor(role) });
  if (method !== 'tools/call') return error(-32601, 'Method not found');
  const name = params?.name;
  const args = params?.arguments === undefined ? {} : params.arguments;
  try { validate(role, name, args); } catch { return error(-32602, 'Invalid tool or arguments'); }
  const done = data => result({ content: [{ type: 'text', text: JSON.stringify(data) }] });
  const failed = e => result({ isError: true, content: [{ type: 'text', text: e.code || 'tool_failed' }] });
  try {
    const value = invoke(name, args);
    return value instanceof Promise ? value.then(done, failed) : done(value);
  } catch (e) { return failed(e); }
}

export function localClient(role, invoke, limit = 10) {
  let seq = 0;
  const send = (method, params) => respond(role, { jsonrpc: '2.0', id: ++seq, method, params }, invoke);
  send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pshik', version: '1' } });
  respond(role, { jsonrpc: '2.0', method: 'notifications/initialized' }, invoke);
  const names = new Set(send('tools/list').result.tools.map(t => t.name));
  return (name, args = {}) => {
    if (!names.has(name)) reject('forbidden_tool', 403);
    if (--limit < 0) reject('tool_budget', 429);
    const reply = send('tools/call', { name, arguments: args });
    if (reply.error) reject('invalid_arguments');
    const text = reply.result.content[0].text;
    if (reply.result.isError) reject(text);
    return JSON.parse(text);
  };
}
