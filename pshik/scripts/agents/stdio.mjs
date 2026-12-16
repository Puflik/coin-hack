import readline from 'node:readline';
import { respond, toolsFor, reject } from './tool-protocol.mjs';

export async function serve(role, token, endpoint, timeout = 15000) {
  toolsFor(role);
  if (!token) throw Error('Укажите служебный токен выбранной роли.');
  const origin = process.env.HACK_COIN_API_URL || 'http://127.0.0.1:4184';
  async function invoke(name, args) {
    const {path, body} = endpoint(name,args);
    const response = await fetch(new URL('/api/v1/' + path, origin), {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(timeout),
    });
    const result = await response.json();
    if (!response.ok) reject(result.code || 'api_error', response.status);
    return result;
  }

  for await (const line of readline.createInterface({input:process.stdin, crlfDelay:Infinity})) {
    let request;
    try { request = JSON.parse(line); } catch {
      console.log(JSON.stringify({jsonrpc:'2.0', id:null, error:{code:-32700, message:'Parse error'}}));
      continue;
    }
    const response = await respond(role,request,invoke);
    if (response) console.log(JSON.stringify(response));
  }
}
