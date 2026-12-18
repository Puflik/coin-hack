import { Type } from '@sinclair/typebox';
import { ethers } from 'ethers';
import { fail } from './management-db.mjs';

const object = (fields) => Type.Object(fields, { additionalProperties: false });
const text = (maxLength) => Type.String({ minLength: 1, maxLength });
const address = Type.String({ pattern: '^0x[0-9a-fA-F]{40}$' });
const credentials = {
  login: Type.String({ pattern: '^[a-zA-Z0-9_.-]{3,48}$' }),
  proof: Type.String({ pattern: '^[a-f0-9]{64}$', description: 'PBKDF2-SHA256, 210000 итераций, соль pshik-local-login-v1/<логин в нижнем регистре>, 32 байта hex' }),
};
const signed = { address, signature: Type.String({ pattern: '^0x[0-9a-fA-F]{130}$' }) };
const date = Type.Optional(Type.String({ format: 'date-time' }));
const page = Type.Optional(Type.String({ pattern: '^(?:[1-9]|[1-9][0-9]|100)$' }));

function balance({ me, programs, peers }) {
  const expected = programs.reduce((sum, { my }) =>
    sum + (my?.report?.status === 'pending' && !my.paid ? Number(my.report.expected) : 0), 0);
  return { address: me.address, active: me.active, available: me.balance, reserved: me.held,
    total: me.balance + me.held, earned: me.earned, expected, peers };
}

function transaction(entry, snapshot) {
  const reserved = entry.kind === 'order' && snapshot.orders.some(o => o.id === entry.ref && o.stage === 1);
  const result = { ...entry, status: reserved ? 'reserved' : 'confirmed' };
  if (entry.kind === 'reward') {
    const program = snapshot.programs[entry.ref];
    const reward = snapshot.rewards.find(r => r.tx === entry.tx);
    const role = program?.my?.role;
    result.reward = { program: entry.ref, title: program?.title, role: program?.roleNames?.[role],
      seconds: reward?.seconds, rate: program?.rate[role] };
  }
  return result;
}

export function studentRoutes({ route, repo, data, net, call, enqueue, enrollments, core }) {
  const abi = new ethers.Interface(net.abi);
  const signing = async wallet => ({ chainId: net.chainId, contract: net.address, nonce: await net.nonce(wallet),
    gasPrice: 0, gasLimit: 3000000, type: 0 });
  const invoke = (req, reply, method, ...args) => enqueue(() => call(req, reply, method, args));

  function auth(path, summary, fields, method) {
    route('POST', '/auth/' + path, 'public', summary, {
      tags: ['Вход студента'], body: object(fields),
    }, (req, reply) => {
      if (req.body.address && !ethers.isAddress(req.body.address)) fail(422, 'invalid_address', 'Проверьте адрес кошелька');
      return invoke(req, reply, method, method === 'challenge' ? req.body.address : req.body);
    });
  }
  auth('challenge', 'Получить одноразовое сообщение для подписи кошельком', { address }, 'challenge');
  auth('register', 'Зарегистрировать кошелёк по подписи challenge и открыть сессию', {
    ...credentials, ...signed, name: text(60), group: Type.Optional(Type.String({ maxLength: 24 })), keystore: text(65536),
  }, 'join');
  auth('keystore', 'Получить зашифрованный ключ для входа по логину и proof', credentials, 'account');
  auth('login', 'Открыть сессию после подписи challenge существующим кошельком', signed, 'join');
  route('POST', '/auth/logout', 'public', 'Закрыть студенческую сессию', { tags: ['Вход студента'] },
    async (req, reply) => {
      await invoke(req, reply, 'logout');
      return reply.code(204).send();
    });
  const profile = async (_req, _reply, wallet) => {
    const [account, info] = await Promise.all([repo.accountForWallet(wallet), repo.getProfile(wallet)]);
    return { address: wallet, login: account?.login_normalized, ...info };
  };
  route('GET', '/auth/me', 'student', 'Текущая сессия студента', { tags: ['Вход студента'] }, profile);
  route('GET', '/student/profile', 'student', 'Профиль студента', {}, profile);
  route('GET', '/student/wallet', 'student', 'Баланс, резерв, ожидаемые начисления и тестовые получатели', {},
    async (_req, _reply, wallet) => balance(await net.snapshot(wallet)));
  route('GET', '/student/dashboard', 'student', 'Кошелёк, последние операции, записи, табели и заказы', {},
    async (_req, _reply, wallet) => {
      const [snapshot, orders] = await Promise.all([net.snapshot(wallet), data.readyOrders(wallet)]);
      const events = await enrollments(wallet, snapshot);
      return {
        wallet: balance(snapshot), orders,
        transactions: snapshot.history.slice(0, 6).map(entry => transaction(entry, snapshot)),
        events: events.filter(event => Date.parse(event.ends_at) > Date.now()),
        pending_reports: snapshot.programs.filter(p => p.my?.report?.status === 'pending' && !p.my.paid)
          .map(p => ({ program: p.id, title: p.title, expected: p.my.report.expected })),
      };
    });
  route('GET', '/student/transactions', 'student', 'Операции кошелька за период [from, to)', {
    querystring: object({ from: date, to: date, limit: page,
      offset: Type.Optional(Type.String({ pattern: '^[0-9]{1,9}$' })),
      kind: Type.Optional(Type.String({ enum: ['grant', 'reward', 'transfer', 'order-payment', 'order', 'order-refund', 'sale'] })),
      status: Type.Optional(Type.String({ enum: ['confirmed', 'reserved'] })) }),
  }, async (req, _reply, wallet) => {
    const { from, to, kind, status, limit = 50, offset = 0 } = req.query;
    const start = from ? Date.parse(from) : -Infinity;
    const end = to ? Date.parse(to) : Infinity;
    if (start >= end) fail(422, 'invalid_period', 'Начало периода должно быть раньше окончания');
    const snapshot = await net.snapshot(wallet);
    const entries = snapshot.history.filter(e => (!kind || e.kind === kind) && e.time * 1000 >= start && e.time * 1000 < end)
      .map(e => transaction(e, snapshot)).filter(e => !status || e.status === status);
    return { total: entries.length, items: entries.slice(Number(offset), Number(offset) + Number(limit)) };
  });
  route('GET', '/student/transactions/:id', 'student', 'Квитанция по идентификатору операции', {
    params: object({ id: text(100) }),
  }, async (req, _reply, wallet) => {
    const snapshot = await net.snapshot(wallet);
    const entry = snapshot.history.find(e => e.id === req.params.id);
    if (!entry) fail(404, 'transaction_not_found', 'Операция не найдена');
    return transaction(entry, snapshot);
  });
  route('GET', '/student/wallet/signing', 'student', 'Параметры подписи вызова контракта', {},
    (_req, _reply, wallet) => signing(wallet));
  route('POST', '/student/transfers/prepare', 'student', 'Проверить перевод и подготовить транзакцию для подписи', {
    body: object({ to: address, amount: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) }),
  }, (req, _reply, wallet) => enqueue(async () => {
    const { to, amount } = req.body;
    if (!ethers.isAddress(to)) fail(422, 'invalid_address', 'Проверьте адрес получателя');
    const data = abi.encodeFunctionData('transfer', [to, amount, ethers.randomBytes(32)]);
    const { contract, ...params } = await signing(wallet);
    const tx = { ...params, to: contract, data };
    try { await net.checkTransaction({ ...tx, from: wallet }); }
    catch (error) { fail(422, 'transfer_rejected', error.message); }
    return tx;
  }));
  route('POST', '/student/transfers/submit', 'student', 'Отправить подписанный перевод', {
    body: object({ raw_transaction: Type.String({ pattern: '^0x[0-9A-Fa-f]+$', maxLength: 2000 }) }),
  }, async (req, reply, wallet) => {
    const raw = req.body.raw_transaction;
    let tx;
    try { tx = ethers.Transaction.from(raw); } catch { fail(422, 'invalid_transaction', 'Ошибка чтения транзакции'); }
    if (tx.to !== net.address || tx.from?.toLowerCase() !== wallet || tx.chainId !== BigInt(net.chainId)
      || tx.value !== 0n || tx.data.length !== 202 || !tx.data.startsWith(abi.getFunction('transfer').selector)) {
      fail(422, 'invalid_transfer', 'Ожидается перевод, подписанный вашим кошельком');
    }
    try { return await invoke(req, reply, 'submit', raw); }
    catch (error) {
      if (error.status || !error.code || error.cause) throw error;
      fail(422, 'transfer_rejected', 'Перевод отклонён. Проверьте сумму, адрес и номер транзакции.');
    }
  });
  route('POST', '/student/arbiter/chat', 'student', 'Задать вопрос арбитру без создания обращения',
    { body: object({ question: text(1000), context: Type.Optional(Type.Object({}, { additionalProperties:true })) }) },
    async (req, _reply, wallet) => {
      const snap = await net.snapshot(wallet);
      const descriptions = { grant:'Начисление', transfer:'Перевод', 'order-payment':'Оплата заказа',
        reward:'Награда за участие', order:'Оплата заказа', 'order-refund':'Возврат за заказ', sale:'Выручка' };
      const transactions = snap.history.slice(0,10).map(row => ({
        occurred_at:new Date(row.time * 1000).toISOString(), amount:row.delta,
        description:descriptions[row.kind] || 'Операция PSH', kind:row.kind,
      }));
      return core.askArbiter('/internal/pshik/chat', { ...req.body, balance:snap.me.balance, transactions });
    });
  route('GET', '/student/appeals', 'student', 'Мои обращения', {},
    async (_req, _reply, wallet) => (await repo.listCases({ wallet })).filter(c => ['site','telegram'].includes(c.source)));
  route('GET', '/student/appeals/:id', 'student', 'Карточка обращения', { params: object({ id: text(128) }) },
    async (req, _reply, wallet) => {
      const item = await repo.getCase(req.params.id);
      if (item?.address?.toLowerCase() !== wallet) fail(404, 'appeal_not_found', 'Обращение не найдено');
      return item;
    });
  route('POST', '/student/appeals', 'student', 'Отправить обращение', {
    body: object({ text: text(1000), requestId: Type.Optional(text(100)), ref: Type.Optional(Type.String({ maxLength: 120 })),
      topic: Type.Optional(Type.String({ enum: ['reward', 'order', 'transfer', 'other'] })),
      program: Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()])),
      confirmedMissing: Type.Optional(Type.Boolean()) }),
  }, (req, reply, wallet) => invoke(req, reply, 'appeal', { ...req.body, address: wallet }));
}
