import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from 'node:process';
import { ethers } from 'ethers';
import ganache from 'ganache';
import { compile } from './compile.mjs';
import { createStore } from './store.js';
import { integration as createIntegration } from './integration.mjs';
import { createApi } from './api.mjs';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (fs.existsSync(envFile)) loadEnvFile(envFile);

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../dist/', import.meta.url));
if (!fs.existsSync(path.join(root, 'index.html'))) throw Error('Сначала выполните pnpm build');
const data = path.resolve(process.env.PSH_LOCAL_DATA || path.join(process.env.LOCALAPPDATA || os.homedir(), 'PshikLocalV2'));
const port = Number(process.env.PORT || 4184);
const origin = 'http://127.0.0.1:' + port;
const localOnly = process.env.PSH_LISTEN !== '0.0.0.0'; // в контейнере разрешаем внешний host
fs.mkdirSync(data, { recursive: true, mode: 0o700 });
const store = createStore(data);
const artifact = await compile();
let config = store.get('config');
if (!config) {
  config = { mnemonic: ethers.Wallet.createRandom().mnemonic.phrase, time: Date.now(), source: artifact.sourceHash };
  store.set('config', config);
}
if (config.source !== artifact.sourceHash) throw Error('Для новой версии контракта требуется миграция данных');
const seed = require('../web/js/seed.js');
const core = createIntegration({ store, net, seed });
const provider = ganache.provider({
  database: { dbPath: path.join(data, 'ledger') },
  logging: { quiet: true },
  wallet: { mnemonic: config.mnemonic, totalAccounts: 8 },
  chain: { chainId: 734903, networkId: 734903, hardfork: 'berlin', time: new Date(config.time) },
  miner: { defaultGasPrice: 0, timestampIncrement: 1 },
});
const net = require('../web/js/network.js').create({
  ethers,
  artifact,
  store,
  origin,
  mnemonic: config.mnemonic,
  seed: require('../web/js/seed.js'),
  attendance: require('../web/js/attendance.js'),
  request: (method, params) => provider.request({ method, params }),
});
await net.loadMeta();
await net.ensureSetup();

const digest = (value) => createHash('sha256').update(value).digest('hex');
const sessions = new Map();
const publicCalls = new Set(['challenge', 'status', 'explorer', 'nonce', 'reportMessage']);
function reject(message) {
  throw Error(message);
}
function loginName(value) {
  if (typeof value !== 'string' || !/^[a-z0-9_.-]{3,48}$/i.test(value)) reject('Логин должен содержать 3–48 латинских букв, цифр или знаков . _ -');
  return value.toLowerCase();
}
function token(req) {
  return /(?:^|; *)pshik_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
}
function grant(req, res, address) {
  sessions.delete(token(req));
  const id = randomBytes(32).toString('hex');
  sessions.set(id, { address, until: Date.now() + 86400000 });
  res.setHeader('Set-Cookie', 'pshik_session=' + id + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400');
}
async function call(req, res, method, args) {
  const [p] = args;
  const session = sessions.get(token(req));
  const owner = session && session.until > Date.now() && session.address;
  if (method === 'init') return net.status();
  if (method === 'snapshot') return net.snapshot(owner && p && ethers.getAddress(p) === owner ? p : null);
  if (method === 'logout') {
    sessions.delete(token(req));
    res.setHeader('Set-Cookie', 'pshik_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
    return true;
  }
  if (method === 'account') {
    const account = store.get('login:' + loginName(p.login));
    if (!account || !timingSafeEqual(Buffer.from(account.proof, 'hex'), Buffer.from(digest(String(p.proof)), 'hex'))) reject('Неверный логин или пароль');
    return { keystore: account.keystore };
  }
  if (method === 'join') {
    const address = ethers.getAddress(p.address);
    let login;
    if (p.login) {
      login = loginName(p.login);
      if (store.get('login:' + login) || store.get('alias:' + address)) reject('Логин или кошелёк уже зарегистрирован');
      if (!/^[a-f0-9]{64}$/.test(p.proof) || !ethers.isKeystoreJson(p.keystore) || ethers.getAddress(JSON.parse(p.keystore).address) !== address) reject('Некорректная копия кошелька');
    }
    const existing = store.get('profile:' + address.toLowerCase());
    if (!existing && !login) reject('Для нового кошелька укажите логин при регистрации');
    const result = await net.join({ ...p, name: existing?.name || p.name, group: existing?.group ?? p.group });
    if (login) {
      store.transaction((s) => {
        s.set('login:' + login, { proof: digest(p.proof), keystore: p.keystore });
        s.set('alias:' + address, login);
      });
    }
    grant(req, res, address);
    return result;
  }
  if (method === 'operator' || method === 'operatorView') {
    if (!owner || !core.admin(owner)) reject('Требуется аккаунт администратора');
    if (method === 'operator' && args[0] === 'settle') reject('Подтвердите табель и получите рекомендацию арбитра');
    if (method === 'operatorView') return { ...(await net.operatorView()), cases: await core.adminCall(owner, 'list') };
    return net[method](...args);
  }
  if (publicCalls.has(method)) return net[method](...args);
  if (!owner) reject('Войдите в кошелёк');
  if (method === 'telegramLink') return core.newLink(owner);
  if (method === 'caseAdmin') return core.adminCall(owner, ...args);
  if (method === 'submit') {
    if (ethers.Transaction.from(p).from !== owner) reject('Подпись другого кошелька');
    return net.broadcast(p);
  }
  if (method === 'appeals') return net.appeals(owner);
  if (method === 'report' || method === 'appeal') {
    if (ethers.getAddress(p.address) !== owner) reject('Нужен собственный кошелёк');
    const result = await net[method](p);
    if (method !== 'appeal' || result.topic !== 'reward') return result;
    let review = null;
    try {
      const arbiterUrl = process.env.PSH_ARBITER_URL || 'http://127.0.0.1:8080';
      const arbiterToken = process.env.PSH_ARBITER_TOKEN;
      if (arbiterToken) {
        const facts = await net.appealFacts(result.id);
        const response = await fetch(new URL('/internal/pshik/review', arbiterUrl), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + arbiterToken },
          body: JSON.stringify({ paid: facts.paid, confirmed_minutes: facts.confirmed_minutes, hourly_rate: facts.hourly_rate }),
          signal: AbortSignal.timeout(12000),
        });
        if (response.ok) review = await response.json();
      }
    } catch {
      /* Обращение сохранено; организатор проверит его вручную. */
    }
    return net.appealReview(result.id, review);
  }
  reject('Метод недоступен');
}
let queue = Promise.resolve();
function enqueue(fn) {
  const job = queue.then(fn);
  queue = job.catch(() => {});
  return job;
}

const api = createApi({ store, net, seed, env: process.env });

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);

    // ---- Публичный REST API ----
    if (url.pathname.startsWith('/api/v1/')) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (localOnly && req.headers.host !== '127.0.0.1:' + port) {
        res.writeHead(403).end();
        return;
      }
      if (req.headers.origin) {
        res.writeHead(403).end(JSON.stringify({ code: 'forbidden' }));
        return;
      }
      let body = {};
      if (req.method === 'POST') {
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
          res.writeHead(415).end(JSON.stringify({ code: 'invalid_report' }));
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const part of req) {
          size += part.length;
          if (size > 16384) {
            res.writeHead(413).end(JSON.stringify({ code: 'invalid_report' }));
            return;
          }
          chunks.push(part);
        }
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
        } catch {
          res.writeHead(422).end(JSON.stringify({ code: 'invalid_report' }));
          return;
        }
      }
      try {
        const [status, value] = await enqueue(() => api(req, url, body));
        res.writeHead(status).end(JSON.stringify(value));
      } catch (error) {
        res.writeHead(error.status || 500).end(JSON.stringify({ code: error.code || 'internal_error' }));
      }
      return;
    }

    if (localOnly && req.headers.host !== '127.0.0.1:' + port) {
      res.writeHead(403).end();
      return;
    }
    if (url.pathname === '/api') {
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
        res.writeHead(403).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      let body = '';
      for await (const part of req) {
        body += part;
        if (body.length > 100000) reject('Слишком большой запрос');
      }
      const { method, args } = JSON.parse(body);
      const result = await enqueue(() => call(req, res, method, args));
      res.end(JSON.stringify({ result }));
      return;
    }
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    const rel = path.relative(root, file);
    if (req.method !== 'GET' || rel.startsWith('..') || path.isAbsolute(rel) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch (e) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: e.message }));
  }
});
server.listen(port, process.env.PSH_LISTEN || '127.0.0.1', () =>
  console.log('Пшик: ' + origin + '\nДанные: ' + data + '\nПрава администратора кабинета: python3 run_pshik.py admin ЛОГИН (или node scripts/admin.mjs grant ЛОГИН)'),
);
async function stop() {
  server.close();
  await queue;
  await provider.disconnect();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGMTERM', stop);
process.on('message', (message) => {
  if (message === 'shutdown') stop();
});
