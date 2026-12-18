import { studentRoutes } from './student-http.mjs';
import { studentQr, qrOwner, pickupProof, pickupOwner } from './student-qr.mjs';
import { canIssue, preview, confirmDraft, importLocal } from './issuer-intake.mjs';
import { verifyMessage } from 'ethers';
import { randomUUID } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { adminAuth, adminLoginPattern } from './admin-auth.mjs';
import { fail } from './management-db.mjs';

const text = (maxLength, minLength = 0) => Type.String({ minLength, maxLength });
const int = (maximum, minimum = 0) => Type.Integer({ minimum, maximum });
const object = (fields) => Type.Object(fields, { additionalProperties: false });
const options = (...values) => Type.Union(values.map((value) => Type.Literal(value)));
const uuid = Type.String({ format: 'uuid' });
const date = Type.String({ format: 'date-time' });
const token = Type.String({ pattern: '^[a-f0-9]{64}$' });
const login = Type.String({ pattern: adminLoginPattern });
const password = text(128, 12);
const photo = Type.Optional(Type.Union([Type.Null(), Type.String({
  maxLength: 2048, pattern: '^(?:https://[^\\s]+|/assets/[a-zA-Z0-9_./-]+)$',
})]));
const address = Type.String({ pattern: '^0x[0-9A-Fa-f]{40}$' });
const idParams = object({ id: uuid });
const hasBody = (body) => ({ body });
const byId = (body) => ({ params: idParams, ...(body ? { body } : {}) });
const productFields = {
  title: text(160, 1), description: text(6000), photo_url: photo,
  category: options('canteen', 'shops', 'services'), price_psh: int(1000000, 1),
  pickup_location: text(240, 1), pickup_details: text(500),
  status: options('draft', 'active', 'archived'),
};
const eventBody = object({
  title: text(160, 1), description: text(6000), photo_url: photo, location: text(240, 1), organizer: text(160, 1),
  rules: text(6000), starts_at: date, ends_at: date, budget_psh: int(1000000000),
  status: options('draft', 'published', 'closed', 'archived'),
  roles: Type.Array(object({ name: text(120, 1), rate_psh: int(1000000), seats: int(100000, 1) }), { maxItems: 24 }),
});
const rawTransaction = Type.String({ pattern: '^0x[0-9a-fA-F]+$', maxLength: 2000 });
const instant = int(Number.MAX_SAFE_INTEGER);
const reportIntervals = Type.Array(Type.Tuple([instant, instant]), { minItems: 1, maxItems: 62 });
const reportKey = text(160, 1);
const blockNumber = Type.String({ pattern: '^\\d{1,15}$' });
const pageLimit = Type.String({ pattern: '^(?:[1-9]|[1-4][0-9]|50)$' });
const transactionKinds = options('transfer', 'order-payment', 'grant', 'reward', 'mint',
  'order', 'order-refund', 'sale', 'program-reserve', 'program-release');
const found = (value) => {
  if (!value) fail(404, 'not_found', 'Запись не найдена');
  return value;
};
const studentEvent = ({ created_by, updated_by, ...event }) => event;

export function managementRoutes(app, { call, data, repo, net, core, payments, events, origin, publicHostAllowed, readCookie, enqueue }) {
  const auth = adminAuth(data, origin, fail);
  const group = {
    public: ['Каталог', null],
    student: ['Кабинет студента', 'studentCookie'],
    auth: ['Вход администратора', null],
    admin: ['Администрирование', 'adminCookie'],
    managers: ['Администрирование', 'adminCookie'],
  };
  const primaryOrigin = new URL(origin).origin;
  const identity = {
    admin: auth.requireAdmin,
    managers: auth.requireManager,
    student: async (req) => {
      const owner = await repo.sessionOwner(readCookie(req));
      if (!owner) fail(401, 'student_session_required', 'Войдите в студенческий аккаунт');
      return owner.toLowerCase();
    },
  };
  function route(method, path, access, summary, schema, action) {
    const [tag, security] = group[access];
    app.route({
      method, url: '/api/v1' + path,
      config: { management: true },
      schema: { summary, tags: [tag], security: security ? [{ [security]: [] }] : [], ...schema },
      onRequest: (req, reply, done) => {
        reply.header('cache-control', 'no-store');
        if (!publicHostAllowed(req) || (req.headers.origin && req.headers.origin !== primaryOrigin)
          || req.headers['sec-fetch-site'] === 'cross-site') {
          reply.code(403).send({ code: 'forbidden' });
          return;
        }
        done();
      },
      handler: async (req, reply) => {
        const actor = await identity[access]?.(req);
        return action(req, reply, actor);
      },
    });
  }
  const noContent = (reply) => reply.code(204).send();
  const registerAuth = (path, summary, action, body) => route('POST', '/admin/auth/' + path, 'auth', summary,
    body ? hasBody(body) : {}, action);
  registerAuth('login', 'Открыть админскую сессию', auth.login, object({ login, password: text(128, 1) }));
  registerAuth('logout', 'Закрыть админскую сессию', auth.logout);
  registerAuth('activate', 'Активировать приглашение', auth.activate, object({ login, token, password }));
  route('GET', '/admin/auth/me', 'admin', 'Текущий администратор', {}, (_req, _reply, admin) => admin);
  route('GET', '/admin/accounts', 'managers', 'Список администраторов', {}, () => data.listAdmins());
  route('POST', '/admin/accounts', 'managers', 'Пригласить администратора', hasBody(object({ login, name: text(120, 1) })), auth.invite);
  route('DELETE', '/admin/accounts/:id', 'managers', 'Отключить администратора', byId(),
    (req) => data.disableAdmin(req.params.id));

  const unlinkMessage = (owner, link) =>
    [primaryOrigin, 'Отвязать Telegram от кошелька ' + owner, 'Привязка ' + link.binding_id].join('\n');
  route('GET', '/student/telegram', 'student', 'Статус привязки Telegram', {}, async (_req, _reply, owner) => {
    const link = await repo.telegramStatus(owner);
    return link ? { linked: true, suffix: link.uid.slice(-4), message: unlinkMessage(owner, link) } : { linked: false };
  });
  route('POST', '/student/telegram/unlink', 'student', 'Отвязать Telegram по подписи и завершить сессии',
    hasBody(object({ signature: text(132, 132) })), (req, _reply, owner) => enqueue(() => repo.transaction(async tx => {
      if (req.headers.origin !== primaryOrigin || !await tx.lockWallet(owner)) fail(403,'forbidden');
      const link = await tx.telegramStatus(owner);
      if (!link || (await tx.sessionOwner(readCookie(req)))?.toLowerCase() !== owner) fail(409,'link_changed');
      let signer;
      try { signer = verifyMessage(unlinkMessage(owner, link), req.body.signature); } catch { fail(422,'invalid_signature'); }
      if (signer.toLowerCase() !== owner) fail(403,'invalid_signature');
      if (!await tx.unlinkTelegram(owner, link.binding_id)) fail(409,'link_changed');
      return { linked: false };
    })));
  route('PUT', '/admin/events/:id/reviewers', 'managers', 'Назначить или снять организатора Telegram',
    byId(object({ uid: Type.String({pattern:'^[1-9][0-9]{0,15}$'}), enabled: Type.Boolean() })),
    (req, _reply, admin) => enqueue(async () => {
      const event = found(await data.getEvent(req.params.id, true));
      if (event.chain_program_id == null || !Number.isSafeInteger(Number(req.body.uid))) fail(422,'invalid_assignment');
      if (!await repo.assignReviewer(event.chain_program_id, req.body.uid, admin.id, req.body.enabled))
        fail(404, 'reviewer_not_found', 'Проверьте Telegram ID и привязку участника');
      return { enabled: req.body.enabled };
    }));
  route('GET', '/events', 'public', 'Опубликованные мероприятия', {}, async () => (await data.listEvents(false)).map(studentEvent));
  route('GET', '/events/:id', 'public', 'Карточка мероприятия и места по ролям', byId(),
    async (req) => events.view(found(await data.getEvent(req.params.id))));
  route('GET', '/admin/events', 'admin', 'Список мероприятий', {}, () => data.listEvents(true));
  route('GET', '/admin/events/:id', 'admin', 'Карточка мероприятия, участники, табели и резерв', byId(),
    async (req, _reply, admin) => {
      const event = await events.adminDetails(req.params.id);
      const marks = await data.checkins(req.params.id);
      const times = new Map(marks.map((row) => [row.wallet_address, row.checked_in_at]));
      for (const student of event.participants) student.checked_in_at = times.get(student.address.toLowerCase());
      if (admin.can_manage_admins && event.chain_program_id != null)
        event.reviewers = await repo.eventReviewers(event.chain_program_id);
      event.can_issue = canIssue(admin,event);
      return event;
    });

  const scan = object({ token: text(512, 1) });
  route('POST', '/student/qr', 'student', 'QR студента на 60 секунд', {},
    (_req, _reply, wallet) => studentQr(wallet));
  route('POST', '/admin/events/:id/check-in', 'admin', 'Отметить участника по QR', byId(scan),
    (req, _reply, admin) => enqueue(async () => {
      const wallet = await qrOwner(req.body.token);
      const event = found(await data.getEvent(req.params.id));
      if (event.chain_pending) fail(409, 'event_busy', 'Дождитесь завершения операции с мероприятием');
      const { enrollment } = await events.view(event, wallet);
      if (!enrollment) fail(409, 'not_enrolled', 'Студент не записан на это мероприятие');
      const student = found(await data.studentProfile(wallet));
      const mark = await data.markPresent(event.id, wallet, admin.id);
      if (!mark) fail(409, 'already_present', 'Присутствие уже отмечено');
      return { ...student, ...mark };
    }));
  route('POST', '/admin/orders/by-qr', 'admin', 'Заказы студента к выдаче по QR', hasBody(scan),
    async (req, _reply, admin) => {
      const wallet = await qrOwner(req.body.token);
      const student = found(await data.studentProfile(wallet));
      const orders = await data.readyOrders(wallet);
      for (const order of orders) order.confirmation = await pickupProof(wallet, admin.id, order.id);
      return { student, orders };
    });
  route('POST', '/admin/orders/:id/pickup', 'admin', 'Выдать заказ по подтверждению из by-qr',
    byId(object({ confirmation: text(512, 1) })), async (req, _reply, admin) => {
      const wallet = await pickupOwner(req.body.confirmation, admin.id, req.params.id);
      const result = await data.pickup(req.params.id, wallet, admin.id);
      if (!result) fail(409, 'pickup_unavailable', 'Заказ уже выдан или недоступен');
      return result;
    });
  route('POST','/admin/events/:id/issuer/import','admin','Прочитать Excel или голосовой файл локально',
    byId(object({kind:options('xlsx','voice'),encoded:text(800000,1)})),async (req,_reply,admin)=>{
      const event=found(await data.getEvent(req.params.id,true));
      if (!canIssue(admin,event)) fail(403,'event_access_required');
      return importLocal(req.body.kind,req.body.encoded);
    });
  route('POST','/admin/events/:id/issuer/preview','admin','Рассчитать заявки по подписанным табелям',
    byId(object({text:text(10000,1)})),async (req,_reply,admin)=>
      preview(admin,await events.adminDetails(req.params.id),req.body.text));
  route('POST','/admin/events/:id/issuer/confirm','admin','Передать проверенный табель эмитенту без выплаты',
    byId(object({reason:text(400,1),expires:instant,token})),(req,_reply,admin)=>enqueue(async ()=>
      confirmDraft(events,admin,await events.adminDetails(req.params.id),req.body)));
  async function saveEvent(req, reply, admin, create = false) {
    const event = await enqueue(() => events.save(create ? null : req.params.id, req.body, admin.id));
    return reply.code(event.chain_pending ? 202 : create ? 201 : 200).send(event);
  }
  route('POST', '/admin/events', 'admin', 'Создать мероприятие', hasBody(eventBody),
    (req, reply, admin) => saveEvent(req, reply, admin, true));
  route('PUT', '/admin/events/:id', 'admin', 'Изменить мероприятие', byId(eventBody), saveEvent);
  route('DELETE', '/admin/events/:id', 'admin', 'Архивировать мероприятие и вернуть остаток резерва', byId(), async (req, reply, admin) => {
    const event = await enqueue(() => events.archive(req.params.id, admin.id));
    return event.chain_pending ? reply.code(202).send(event) : noContent(reply);
  });
  route('GET', '/student/events/:id', 'student', 'Мероприятие и моя запись', byId(),
    async (req, _reply, owner) => events.view(found(await data.getEvent(req.params.id)), owner));
  async function enrollments(owner, snapshot) {
    const [listed, free] = await Promise.all([data.listEvents(false), data.freeStudentEnrollments(owner)]);
    const ids = new Set(free.map((entry) => entry.event_id));
    return listed.filter((event) => ids.has(event.id) || snapshot.programs[event.chain_program_id]?.my?.role).map(studentEvent);
  }
  studentRoutes({ route, repo, data, net, call, enqueue, enrollments, core });
  route('GET', '/student/events/enrollments', 'student', 'Мои мероприятия', {},
    async (_req, _reply, owner) => enrollments(owner, await net.snapshot(owner)));
  route('PUT', '/student/events/:id/enrollment', 'student', 'Записаться на роль', byId(object({
    role: int(24, 1), raw_transaction: Type.Optional(rawTransaction),
  })), (req, _reply, owner) => enqueue(() => events.enrollment(req.params.id, owner, req.body.role, req.body.raw_transaction)));
  route('POST', '/student/events/:id/enrollment/withdraw', 'student', 'Отменить свою запись', byId(object({
    raw_transaction: Type.Optional(rawTransaction),
  })), (req, _reply, owner) => enqueue(() => events.enrollment(req.params.id, owner, null, req.body.raw_transaction)));
  route('POST', '/student/events/:id/report-message', 'student', 'Подготовить текст для подписи табеля',
    byId(object({ intervals: reportIntervals })), (req, _reply, owner) => events.reportMessage(req.params.id, owner, req.body.intervals));
  route('POST', '/student/events/:id/reports', 'student', 'Принять подписанный табель', byId(object({
    intervals: reportIntervals, message: text(8000, 1), signature: Type.String({ pattern: '^0x[0-9a-fA-F]{130}$' }),
  })), (req, _reply, owner) => enqueue(() => events.submitReport(req.params.id, owner, req.body)));
  route('POST', '/admin/events/:id/reports/confirm', 'admin', 'Подтвердить табель мероприятия', byId(object({ key: reportKey })),
    (req, _reply, admin) => enqueue(() => events.attendanceAction(admin.id, 'confirm', req.body.key, undefined, req.params.id)));
  route('POST', '/admin/events/:id/reports/pay', 'admin', 'Начислить PSH по подтверждённому табелю', byId(object({ key: reportKey })),
    (req, _reply, admin) => enqueue(() => events.attendanceAction(admin.id, 'pay', req.body.key, undefined, req.params.id)));
  route('POST', '/admin/events/:id/reports/reject', 'admin', 'Отклонить табель мероприятия',
    byId(object({ key: reportKey, reason: text(200, 1) })),
    (req, _reply, admin) => enqueue(() => events.attendanceAction(admin.id, 'reject', req.body.key, req.body.reason, req.params.id)));

  route('GET', '/products', 'public', 'Товары каталога', {}, () => data.listProducts(false));
  route('GET', '/products/:id', 'public', 'Карточка товара', byId(), async (req) => found(await data.getProduct(req.params.id)));
  route('GET', '/admin/products', 'admin', 'Товары с черновиками', {}, () => data.listProducts(true));
  route('GET', '/admin/products/:id', 'admin', 'Карточка товара', byId(), async (req) => found(await data.getProduct(req.params.id, true)));
  route('POST', '/admin/products', 'admin', 'Создать товар', hasBody(object({ ...productFields, stock: int(1000000) })),
    async (req, reply, admin) => reply.code(201).send(await data.saveProduct(randomUUID(), req.body, admin.id, true)));
  route('PUT', '/admin/products/:id', 'admin', 'Изменить карточку товара', byId(object(productFields)), async (req, _reply, admin) => {
    found(await data.getProduct(req.params.id, true));
    return data.saveProduct(req.params.id, req.body, admin.id);
  });
  route('POST', '/admin/products/:id/restock', 'admin', 'Пополнить остаток товара', byId(object({ quantity: int(1000000, 1) })),
    async (req, _reply, admin) => found(await data.restockProduct(req.params.id, req.body.quantity, admin.id)));
  route('DELETE', '/admin/products/:id', 'admin', 'Архивировать товар', byId(), async (req, reply, admin) => {
    await data.archiveProduct(req.params.id, admin.id);
    return noContent(reply);
  });

  const cartView = (items) => ({
    items, total_psh: items.reduce((sum, item) => sum + item.price_psh * item.quantity, 0),
  });
  route('GET', '/student/cart', 'student', 'Корзина студента', {}, async (_req, _reply, owner) => cartView(await data.cartItems(owner)));
  route('PUT', '/student/cart/:id', 'student', 'Задать количество товара', byId(object({ quantity: int(99, 1) })),
    async (req, _reply, owner) => cartView(await data.setCartItem(owner, req.params.id, req.body.quantity)));
  route('DELETE', '/student/cart/:id', 'student', 'Убрать товар из корзины', byId(),
    async (req, _reply, owner) => cartView(await data.setCartItem(owner, req.params.id, 0)));
  route('POST', '/student/cart/checkout', 'student', 'Подготовить заказ и параметры подписи', hasBody(object({ checkout_id: uuid })),
    async (req, _reply, owner) => payments.quoted(await data.quoteOrder(owner, req.body.checkout_id)));
  route('GET', '/student/orders', 'student', 'Мои заказы', {}, (_req, _reply, owner) => data.listOrders(owner));
  route('GET', '/student/orders/:id', 'student', 'Детали заказа и квитанция Ganache', byId(),
    async (req, _reply, owner) => payments.details(found(await data.getOrder(req.params.id, owner))));
  route('POST', '/student/orders/:id/payment', 'student', 'Отправить подписанную оплату заказа',
    byId(object({ raw_transaction: rawTransaction })),
    async (req, reply, owner) => {
      const order = await enqueue(() => payments.pay(owner, req.params.id, req.body.raw_transaction));
      return reply.code(order.status === 'paying' ? 202 : 200).send(order);
    });
  route('GET', '/admin/orders', 'admin', 'Заказы каталога и статусы оплаты', {}, () => data.listOrders());

  route('GET', '/admin/attendance', 'admin', 'Табели и доступные действия', {}, () => events.listAttendance());
  route('POST', '/admin/attendance/confirm', 'admin', 'Подтвердить табель', hasBody(object({ key: reportKey })),
    (req, _reply, admin) => enqueue(() => events.attendanceAction(admin.id, 'confirm', req.body.key)));
  route('POST', '/admin/attendance/pay', 'admin', 'Начислить PSH по подтверждённому табелю', hasBody(object({ key: reportKey })),
    (req, _reply, admin) => enqueue(() => events.attendanceAction(admin.id, 'pay', req.body.key)));
  route('POST', '/admin/attendance/reject', 'admin', 'Отклонить табель', hasBody(object({ key: reportKey, reason: text(200, 1) })),
    (req, _reply, admin) => enqueue(() => events.attendanceAction(admin.id, 'reject', req.body.key, req.body.reason)));
  route('GET', '/admin/cases', 'admin', 'Обращения и результаты арбитража', {},
    (_req, _reply, admin) => core.adminCall(admin.id, 'list'));
  route('PUT','/admin/cases/:id/authorization','admin','Разрешить или отменить восполнение пропущенной выплаты на 24 часа',
    byId(object({revision:uuid,enabled:Type.Boolean()})),(req,_reply,admin)=>enqueue(()=>
      core.adminCall(admin.id,'authorizeMissing',{id:req.params.id,...req.body})));
  route('POST', '/admin/cases/:id/actions', 'admin', 'Действие по обращению', {
    params: object({ id: text(100, 1) }),
    body: object({ action: options('confirm', 'manual', 'approve', 'resolve', 'issue', 'checkIssue'), version: Type.Optional(token), reason: Type.Optional(text(400,1)), key: Type.Optional(text(160, 1)) }),
  }, (req, _reply, admin) => enqueue(() => core.adminCall(admin.id, req.body.action, { ...req.body, id: req.params.id })));
  route('GET', '/admin/network', 'admin', 'Состояние сети и существующие программы', {},
    async () => ({ status: await net.status(), ...await net.operatorView() }));
  route('GET', '/admin/network/blocks', 'admin', 'Блоки и транзакции Ganache', { querystring: object({
    before: Type.Optional(blockNumber), limit: Type.Optional(pageLimit),
  }) }, (req) => {
    const { before, limit } = req.query;
    return net.explorer({ before: before == null ? undefined : Number(before), limit: Number(limit ?? 15) });
  });
  route('GET', '/admin/transactions', 'admin', 'Общий журнал движения PSH', { querystring: object({
    cursor: Type.Optional(Type.String({ pattern: '^\\d{1,15}(?::\\d{1,15})?$' })),
    limit: Type.Optional(pageLimit), kind: Type.Optional(transactionKinds), wallet: Type.Optional(address),
  }) }, async (req) => {
    const { cursor, limit, kind, wallet } = req.query;
    const [block, index] = cursor ? cursor.split(':').map(Number) : [];
    const size = Number(limit ?? 30);
    const { entries, older } = await net.financialWindow(block);
    const transfers = entries.filter((entry) => entry.kind === 'transfer').map((entry) => entry.hash);
    const orders = new Map((await data.ordersByPaymentHashes(transfers)).map((order) => [order.payment_tx_hash, order]));
    const matching = entries.filter((entry) => {
      if (index != null && entry.block === block && entry.index >= index) return false;
      if (wallet && !entry.movements.some((movement) => movement.address.toLowerCase() === wallet.toLowerCase())) return false;
      const order = orders.get(entry.hash);
      if (order && entry.kind === 'transfer' && entry.amount === Number(order.total_psh)
        && entry.movements.some((movement) => movement.address.toLowerCase() === order.wallet_address && movement.delta === -entry.amount)
        && entry.movements.some((movement) => movement.address === net.roles.partner.address && movement.delta === entry.amount)) {
        entry.kind = 'order-payment';
        entry.order_id = order.id;
      }
      return !kind || entry.kind === kind;
    });
    const items = matching.slice(0, size);
    const last = items.at(-1);
    return { items, next_cursor: matching.length > size ? `${last.block}:${last.index}`
      : older == null ? null : String(older) };
  });
  route('POST', '/admin/network/actions', 'admin', 'Действие с участником, казной или программой', {
    body: Type.Union([
      object({ action: Type.Literal('mint'), amount: int(1000000000, 1) }),
      object({ action: options('suspend', 'restore'), address }),
      object({ action: options('closeProgram', 'issue', 'refund'), id: int(1000000000) }),
    ]),
  }, (req) => enqueue(async () => {
    if (req.body.action === 'closeProgram') await events.guardLegacyClose(req.body.id);
    return net.operator(req.body.action, req.body);
  }));
}
