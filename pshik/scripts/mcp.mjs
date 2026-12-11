// One stdio process has one role. Credentials stay in the adapter.
import readline from 'node:readline';
import { respond, toolsFor, reject } from './tool-protocol.mjs';

const origin = process.env.HACK_COIN_API_URL || 'http://127.0.0.1:4184';
const role = process.env.PSH_MCP_ROLE || 'arbiter';
toolsFor(role);
const token = process.env.PSH_MCP_TOKEN || (role === 'arbiter' && process.env.PSH_ARBITER_MCP_TOKEN)
  || process.env['PSH_' + role.toUpperCase() + '_TOKEN'];
if (!token) throw Error('Укажите служебный токен выбранной роли.');

async function invoke(name, args) {
  const response = await fetch(new URL('/api/v1/agents/' + role + '/tools/' + name, origin), {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (!response.ok) reject(result.code || 'api_error', response.status);
  return result;
}

const send = value => process.stdout.write(JSON.stringify(value) + '\n');
for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let request;
  try { request = JSON.parse(line); } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    continue;
  }
  const response = await respond(role, request, invoke);
  if (response) send(response);
}
