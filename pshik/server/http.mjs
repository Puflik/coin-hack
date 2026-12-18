import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { ethers } from 'ethers';
import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { authorize } from '../scripts/agents/tools.mjs';
import { createApi } from '../scripts/api.mjs';
import { fail } from './management-db.mjs';
import { managementRoutes } from './management-http.mjs';

const JsonObject = Type.Record(Type.String(), Type.Unknown());
const Address = Type.String({ pattern: '^0x[0-9a-fA-F]{40}$' });
const Hash = Type.String({ pattern: '^[a-f0-9]{64}$' });
const Integer = Type.Integer();
const Text = Type.String();
const Args = Type.Array(Type.Unknown());
const BrowserCall = Type.Object({ method: Type.String({ minLength: 1 }), args: Args });
const PrivateChat = { telegram_user_id: Type.Integer({ minimum: 1 }), chat_id: Type.Integer({ minimum: 1 }) };
const TelegramQuery = Type.Object({ telegram_user_id: Type.Optional(Text), limit: Type.Optional(Text) });
const CaseParams = Type.Object({ id: Type.String({ pattern: '^[\\w.-]+$' }) });

const browserArgs = new Map([
  ['challenge', Type.Tuple([Address])],
  ['account', Type.Tuple([Type.Object({ login: Text, proof: Hash })])],
  ['join', Type.Tuple([Type.Object({ address: Address, signature: Text, login: Type.Optional(Text), proof: Type.Optional(Hash),
    keystore: Type.Optional(Text), name: Type.Optional(Text), group: Type.Optional(Text) })])],
  ['nonce', Type.Tuple([Address])],
  ['submit', Type.Tuple([Text])],
  ['reportMessage', Type.Tuple([Address, Integer, Type.Array(Type.Tuple([Integer, Integer]))])],
  ['report', Type.Tuple([Type.Object({ address: Address, program: Integer, message: Text, signature: Text,
    intervals: Type.Array(Type.Tuple([Integer, Integer])) })])],
  ['appeal', Type.Tuple([Type.Object({ address: Address, text: Text, requestId: Type.Optional(Text),
    topic: Type.Optional(Text), ref: Type.Optional(Text), program: Type.Optional(Type.Union([Integer, Type.Null()])) })])],
]);

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const digest = (value) => createHash('sha256').update(value).digest('hex');
const readCookie = (req) => /(?:^|; *)pshik_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
const reject = (message, status = 422) => fail(status, 'request_rejected', message);
const publicCalls = new Set(['challenge', 'status', 'nonce', 'reportMessage']);
const loginName = (value) => {
  if (typeof value !== 'string' || !/^[a-z0-9_.-]{3,48}$/i.test(value)) reject('Логин должен содержать 3–48 латинских букв, цифр или знаков . _ -');
  return value.toLowerCase();
};

export async function buildHttp({ ledger, repo, data, payments, events, net, core, root, origin, listenHost, port, logger = false }) {
  const app = Fastify({ logger, exposeHeadRoutes: false, ajv: { customOptions: { coerceTypes: false, removeAdditional: false } } });
  const api = createApi({ repo, net, core, ledger, data });
  const cookieFlags = 'Path=/; HttpOnly; SameSite=Strict' + (origin.startsWith('https:') ? '; Secure' : '');
  let queue = Promise.resolve();
  const enqueue = (fn) => {
    const job = queue.then(fn);
    queue = job.catch(() => {});
    return job;
  };
  const publicHostAllowed = (req) => listenHost === '0.0.0.0' || req.headers.host === '127.0.0.1:' + port;
  await app.register(swagger, {
    openapi: {
      info: { title: 'Пшик API', version: '1.0.0' },
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer' },
          studentCookie: { type: 'apiKey', in: 'cookie', name: 'pshik_session', description: 'Войдите на сайте в этой вкладке или в том же браузере.' },
          adminCookie: { type: 'apiKey', in: 'cookie', name: 'pshik_admin', description: 'Откройте сессию через /admin/ или POST /api/v1/admin/auth/login.' },
        },
      },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs', staticCSP: true });
  managementRoutes(app, { call, data, repo, net, core, payments, events, enqueue, origin, publicHostAllowed, readCookie });
  app.get('/admin', { schema: { hide: true } }, (_req, reply) => reply.redirect('/admin/'));

  async function grant(req, reply, address) {
    const token = randomBytes(32).toString('hex');
    await repo.transaction(async (data) => {
      await data.deleteSession(readCookie(req));
      await data.addSession(token, address);
    });
    reply.header('set-cookie', `pshik_session=${token}; ${cookieFlags}; Max-Age=86400`);
  }

  async function call(req, reply, method, args) {
    const [p] = args;
    const owner = await repo.sessionOwner(readCookie(req));
    if (method === 'init') return net.status();
    if (method === 'snapshot') return net.snapshot(owner && p && ethers.getAddress(p) === owner ? p : null);
    if (method === 'logout') {
      await repo.deleteSession(readCookie(req));
      reply.header('set-cookie', `pshik_session=; ${cookieFlags}; Max-Age=0`);
      return true;
    }
    if (method === 'account') {
      const account = await repo.getAccount(loginName(p.login));
      if (!account || !timingSafeEqual(Buffer.from(account.proof, 'hex'), Buffer.from(digest(p.proof), 'hex'))) reject('Неверный логин или пароль', 401);
      return { keystore: account.keystore };
    }
    if (method === 'join') {
      if (!ethers.isAddress(p.address)) reject('Проверьте адрес кошелька');
      const address = ethers.getAddress(p.address);
      let login;
      if (p.login) {
        login = loginName(p.login);
        if (await repo.getAccount(login) || await repo.accountForWallet(address)) reject('Логин или кошелёк уже зарегистрирован', 409);
        const keyAddress = p.keystore && ethers.isKeystoreJson(p.keystore) && JSON.parse(p.keystore).address;
        if (!p.proof || !ethers.isAddress(keyAddress) || ethers.getAddress(keyAddress) !== address) reject('Некорректная копия кошелька');
      }
      const existing = await repo.getProfile(address);
      if (!existing && !login) reject('Для нового кошелька укажите логин при регистрации');
      const result = await net.join({ ...p, name: existing?.name || p.name, group: existing?.group ?? p.group })
        .catch(error => {
          if (error.code === 'INVALID_ARGUMENT') reject('Проверьте подпись');
          if (error.message.startsWith('Запрос подписи') || error.message.startsWith('Подпись не')) reject(error.message);
          throw error;
        });
      if (login) await repo.saveAccount(login, address, digest(p.proof), p.keystore);
      await grant(req, reply, address);
      return result;
    }
    if (method === 'operator' || method === 'operatorView') {
      if (!owner || !await core.admin(owner)) reject('Требуется аккаунт администратора');
      if (method === 'operator' && ['settle','resolveAppeal','grant','reject'].includes(args[0]))
        reject('Используйте табели и заявки эмитента в админке');
      if (method === 'operator' && args[0] === 'closeProgram') await events.guardLegacyClose(args[1]?.id);
      if (method === 'operatorView') return { ...(await net.operatorView()), cases: await core.adminCall(owner, 'list') };
      return net[method](...args);
    }
    if (publicCalls.has(method)) return net[method](...args);
    if (!owner) reject('Войдите в кошелёк');
    if (method === 'telegramLink') reject('Создание новых привязок Telegram пока недоступно');
    if (method === 'caseAdmin') return core.adminCall(owner, ...args);
    if (method === 'submit') {
      const tx = ethers.Transaction.from(p);
      if (tx.from !== owner) reject('Подпись другого кошелька');
      await events.guardStudentTransaction(tx);
      return net.broadcast(p);
    }
    if (method === 'appeals') return repo.listCases({ wallet: owner });
    if (method === 'report' || method === 'appeal') {
      if (ethers.getAddress(p.address) !== owner) reject('Нужен собственный кошелёк');
      if (method === 'report') return net.report(p);
      const result = await core.postReport(owner, p.text, p.requestId || randomBytes(16).toString('hex'), 'site', p.topic || 'other', p.ref || '', p.program, undefined, p.confirmedMissing === true);
      return result.c;
    }
    reject('Метод недоступен');
  }

  async function browserHeaders(req, reply) {
    reply.header('cache-control', 'no-store');
    if (!publicHostAllowed(req) || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') reply.code(403).send();
  }

  app.post('/api', { bodyLimit: 100000, onRequest: browserHeaders, schema: {
    summary: 'Вызов учебного узла из студенческого сайта', tags: ['Студенческий сайт'], body: BrowserCall,
  } }, async (req, reply) => {
    const { method, args } = req.body;
    if (method === 'explorer') return reply.code(403).send({ error: 'Обозреватель доступен в кабинете администратора' });
    const shape = browserArgs.get(method);
    if (shape && !Value.Check(shape, args)) reject(method === 'account' ? 'Неверный логин или пароль' : 'Проверьте параметры запроса');
    const result = await enqueue(() => call(req, reply, method, args));
    return { result };
  });

  async function restHeaders(req, reply) {
    reply.header('cache-control', 'no-store');
    if (!publicHostAllowed(req) || (req.headers.origin && req.headers.origin !== origin)) {
      reply.code(403).send({ code: 'forbidden' });
      return;
    }
    if (req.method === 'POST' && req.headers['content-type']?.split(';')[0] !== 'application/json') reply.code(415).send({ code: 'invalid_report' });
  }

  async function rest(req, reply) {
    const url = new URL(req.url, origin);
    const chat = req.method === 'POST' && url.pathname === '/api/v1/demo/arbiter/chat';
    const handle = () => api(req.raw, url, req.body ?? {});
    // Independent, version-checked evidence reads share a bounded dispatcher.
    // Keep recommendation writes and audit snapshots in the original queue.
    // /checks revalidates the binding and grants after collecting evidence.
    // It must not block writes while other readers wait for Ganache.
    const read = (req.method === 'GET' && url.pathname === '/api/v1/reviews/checks') ||
      (req.method === 'POST' && /^\/api\/v1\/agents\/(arbiter|issuer)\/tools\/(get_|list_|check_)/.test(url.pathname));
    const [status, value] = await (chat || read ? handle() : enqueue(handle));
    return reply.code(status).send(value);
  }

  function addRest(method, suffix, schema = {}) {
    app.route({ method, url: '/api/v1/' + suffix, bodyLimit: 16384, onRequest: restHeaders, schema: {
      tags: [suffix.startsWith('agents/') ? 'Агенты' : suffix.startsWith('arbiter/') ? 'Арбитр' : 'Telegram'],
      security: [{ bearerAuth: [] }], ...schema,
    }, handler: rest });
  }

  const selection = Type.Array(Type.String({pattern:'^[a-zA-Z0-9._-]{1,70}$'}), {maxItems:128});
  addRest('GET','subscriptions',{summary:'Активные подписки бота'});
  addRest('GET','subscriptions/rewards',{summary:'Дочитать награды после квитанции или проверить одну операцию',
    querystring:Type.Object({telegram_user_id:Text,after:Type.Optional(Type.String({pattern:'^(start|0x[0-9a-f]{64})$'})),
      tx:Type.Optional(Type.String({pattern:'^0x[0-9a-f]{64}$'}))})});
  addRest('GET','subscriptions/current',{querystring:Type.Object({telegram_user_id:Text})});
  addRest('POST','subscriptions',{body:Type.Object({...PrivateChat, binding_id:Type.String({format:'uuid'}),
    state:Type.Object({rewards:Type.Optional(selection), reviews:Type.Optional(selection),
      followed:Type.Optional(selection)}, {additionalProperties:false})})});
  addRest('GET', 'wallet/balance', { querystring: TelegramQuery });
  addRest('GET', 'wallet/history', { querystring: TelegramQuery });
  addRest('GET', 'reports', { querystring: Type.Object({ ...TelegramQuery.properties,
    page: Type.Optional(Text), report_id: Type.Optional(Text), reply_code: Type.Optional(Text) }) });
  addRest('GET', 'reports/programs', { querystring: TelegramQuery });
  const venue=Type.Object({id:Type.String({maxLength:64,minLength:1}),
    token:Type.String({pattern:'^[a-zA-Z0-9_-]{32}$'})},{additionalProperties:false});
  addRest('POST','reports/venues',{summary:'Подтвердить предмет проверки по двум мероприятиям',
    body:Type.Object({...PrivateChat,...venue.properties},{additionalProperties:false})});
  const journalEntry=Type.Object({kind:Type.Union([Type.Literal('visit'),Type.Literal('assignment')]),
    program:Integer,wallet:Address,version:Integer,role:Type.Optional(Integer),period:Type.Optional(Text),
    complete:Type.Optional(Type.Boolean()),revoke:Type.Optional(Type.Boolean())},{additionalProperties:false});
  addRest('POST','reviews/records',{summary:'Записать или отозвать подтверждения ответственного за мероприятие',
    body:Type.Object({...PrivateChat,items:Type.Array(journalEntry,{minItems:1,maxItems:25})},{additionalProperties:false})});
  addRest('POST', 'reports/choice', {
    summary: 'Уточнить предмет обращения в Telegram или проверить имеющуюся квитанцию',
    body: Type.Object({ ...PrivateChat, token: Type.String({pattern:'^[a-f0-9]{24}[A-Za-z0-9_-]{24}$'}) },
      {additionalProperties:false}),
  });
  addRest('POST', 'reports/reply', { body: Type.Object({ ...PrivateChat, id: Text, revision: Text, text: Text }) });
  for (const suffix of ['reviews', 'reviews/answered', 'reviews/checks'])
    addRest('GET', suffix, { querystring: Type.Object({ telegram_user_id: Text, page: Type.Optional(Text) }) });
  addRest('POST', 'reviews/reply', { body: Type.Object({ ...PrivateChat, token: Text, choice: Text, minutes: Type.Optional(Integer) }) });
  addRest('POST', 'agents/:role/tools/:tool', { params: Type.Object({
    role: Type.String({ pattern: '^(arbiter|issuer|auditor)$' }), tool: Type.String({ pattern: '^[a-z_]+$' }),
  }), body: JsonObject });
  addRest('POST', 'reports', { body: Type.Object({ ...PrivateChat, text: Text, confirmedMissing: Type.Optional(Type.Boolean()), venue: Type.Optional(venue), program: Type.Optional(Integer), topic: Type.Optional(Text), ref: Type.Optional(Type.Union([Text, Type.Null()])) }) });
  // Only the Telegram Login service can attest an identity after OIDC confirmation.
  // Never accept a wallet address or a client-supplied account from the browser.
  app.post('/api/v1/links/confirm', { bodyLimit: 512, onRequest: restHeaders, schema: {
    tags: ['Telegram'], security: [{ bearerAuth: [], studentCookie: [] }],
    body: Type.Object(PrivateChat, { additionalProperties: false }),
  } }, async (req, reply) => {
    if (!process.env.PSH_TELEGRAM_LINK_TOKEN) return reply.code(503).send({ code: 'telegram_link_unavailable' });
    authorize(req.raw, 'login', process.env);
    const id = req.body.telegram_user_id;
    if (req.headers.origin !== origin || !Number.isSafeInteger(id) || req.body.chat_id !== id)
      return reply.code(403).send({ code: 'forbidden' });
    try {
      const status = await enqueue(() => repo.transaction(async tx => {
        const owner = await tx.sessionOwner(readCookie(req));
        if (!owner || !await tx.lockWallet(owner)) return 401;
        const linked = await tx.linkedWallet(id);
        if (linked) return linked === owner ? 200 : 409;
        await tx.telegramLink(id, owner);
        return 200;
      }));
      if (status === 200) return { linked: true };
      return reply.code(status).send({ code: status === 401 ? 'login_required' : 'already_linked' });
    } catch (error) {
      // Concurrent requests for the same wallet or Telegram id are serialized by PostgreSQL.
      if ((error.cause?.code ?? error.code) === '23505') return reply.code(409).send({ code: 'already_linked' });
      throw error;
    }
  });
  addRest('POST', 'links', { deprecated:true, body: Type.Object({ ...PrivateChat, code: Text }) });
  addRest('POST', 'demo/arbiter/chat', { body: Type.Object({ ...PrivateChat, question: Text,
    context: Type.Optional(Type.Union([JsonObject, Type.Null()])) }) });
  addRest('GET', 'arbiter/cases');
  addRest('GET', 'arbiter/cases/:id', { params: CaseParams });
  addRest('POST', 'arbiter/cases/:id/recommendation', { params: CaseParams, body: Type.Object({
    revision: Text, source: Text, outcome: Text, explanation: Text, model_explanation: Type.Optional(Type.Union([Text, Type.Null()])),
  }) });

  app.setErrorHandler((error, req, reply) => {
    const databaseError = 'query' in error && 'params' in error;
    if (req.url.startsWith('/api/v1/')) {
      let status = error.status || error.statusCode || 500;
      if (error.validation || error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || error instanceof SyntaxError) status = 422;
      if (error.retryAfter) reply.header('retry-after', error.retryAfter);
      if (status === 500) req.log.error({ code: databaseError ? error.cause?.code : error.code }, 'REST request failed');
      if (req.routeOptions.config.management) {
        return reply.code(status).send({
          code: status === 500 ? 'internal_error' : error.status ? error.code : 'invalid_request',
          ...(status < 500 && { message: error.validation ? 'Проверьте параметры запроса' : error.message }),
        });
      }
      return reply.code(status).send({ code: status === 500 ? 'internal_error' : error.status ? error.code : 'invalid_report' });
    }
    if (databaseError) {
      req.log.error({ code: error.cause?.code }, 'PostgreSQL request failed');
      return reply.code(500).send({ error: 'Ошибка прикладного хранилища' });
    }
    const message = error.validation ? 'Проверьте параметры запроса' : error.message;
    return reply.code(400).send({ error: message });
  });

  app.setNotFoundHandler(async (req, reply) => {
    if (!publicHostAllowed(req)) return reply.code(403).send();
    const url = new URL(req.url, origin);
    if (url.pathname === '/api') return reply.code(403).send();
    if (url.pathname.startsWith('/api/v1/')) {
      if (req.headers.origin) return reply.code(403).send({ code: 'forbidden' });
      return rest(req, reply);
    }
    const staticPath = url.pathname === '/' ? '/index.html' : url.pathname === '/admin/' ? '/admin/index.html' : url.pathname;
    const file = path.resolve(root, '.' + decodeURIComponent(staticPath));
    const relative = path.relative(root, file);
    if (req.method !== 'GET' || relative.startsWith('..') || path.isAbsolute(relative) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return reply.code(404).send();
    return reply.type(types[path.extname(file)] || 'application/octet-stream').send(fs.createReadStream(file));
  });

  return { app, enqueue, drain: () => queue };
}
