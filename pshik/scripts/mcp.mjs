// MCP-сервер арбитра (stdio). Оборачивает публичный API Пшика:
// читает очередь дел и сохраняет рекомендацию арбитра.
// Запуск: PSH_ARBITER_TOKEN=... HACK_COIN_API_URL=http://pshik:4184 node scripts/mcp.mjs
import readline from 'node:readline';

const origin = process.env.HACK_COIN_API_URL || 'http://127.0.0.1:4184';
const token = process.env.PSH_ARBITER_TOKEN;
if (!token) throw Error('Укажите PSH_ARBITER_TOKEN в окружении MCP-сервера');

const id = { type: 'string', pattern: '^[a-zA-Z0-9._-]{1,64}$' };
const schema = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const tools = [
  { name: 'list_cases', description: 'Очередь подтверждённых табелей для проверки', inputSchema: schema({}) },
  { name: 'get_evidence', description: 'Подтверждённое время, ставка и факт выплаты по делу', inputSchema: schema({ report_id: id }) },
  {
    name: 'submit_recommendation',
    description: 'Сохранить рекомендацию для администратора',
    inputSchema: schema({
      report_id: id,
      revision: { type: 'string' },
      outcome: { enum: ['recommend_payment', 'already_paid', 'needs_review'] },
      explanation: { type: 'string', minLength: 1, maxLength: 500 },
    }),
  },
];

async function invoke(name, args) {
  const tool = tools.find((t) => t.name === name);
  if (!tool || !args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some((k) => !Object.hasOwn(tool.inputSchema.properties, k)) ||
      tool.inputSchema.required.some((k) => typeof args[k] !== 'string') ||
      (Object.hasOwn(args, 'report_id') && !new RegExp(id.pattern).test(args.report_id)))
    throw Error('Некорректные параметры инструмента');
  const list = name === 'list_cases';
  const submit = name === 'submit_recommendation';
  const suffix = list ? '' : '/' + encodeURIComponent(args.report_id) + (submit ? '/recommendation' : '');
  const { report_id, ...decision } = args;
  const response = await fetch(new URL('/api/v1/arbiter/cases' + suffix, origin), {
    method: submit ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: submit ? JSON.stringify({ ...decision, source: 'external' }) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.code || 'Ошибка API');
  return result;
}

const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    continue;
  }
  if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
    send({ jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32600, message: 'Invalid Request' } });
    continue;
  }
  if (m.id === undefined) continue;
  const reply = { jsonrpc: '2.0', id: m.id };
  if (m.method === 'initialize')
    reply.result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'pshik-arbiter', version: '1.0.0' } };
  else if (m.method === 'ping') reply.result = {};
  else if (m.method === 'tools/list') reply.result = { tools };
  else if (m.method === 'tools/call') {
    if (!tools.some((t) => t.name === m.params?.name)) reply.error = { code: -32602, message: 'Unknown tool' };
    else
      try {
        const data = await invoke(m.params.name, m.params.arguments || {});
        reply.result = { content: [{ type: 'text', text: JSON.stringify(data) }] };
      } catch (e) {
        reply.result = { isError: true, content: [{ type: 'text', text: e.message }] };
      }
  } else reply.error = { code: -32601, message: 'Method not found' };
  send(reply);
}
