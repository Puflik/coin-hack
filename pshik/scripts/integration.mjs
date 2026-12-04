// Бизнес-логика Пшика: обращения, арбитраж, привязка Telegram, права оператора.
// Чистый модуль без HTTP — HTTP-маршрутизацию ведёт api.mjs.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const now = () => Math.floor(Date.now() / 1000);
const descriptions = {
  grant: 'Начисление из казны',
  transfer: 'Перевод PSH',
  reward: 'Награда за участие',
  order: 'Оплата заказа',
  'order-refund': 'Возврат за заказ',
  sale: 'Выручка за заказ',
};
const fail = (status, code, message = code) => {
  throw Object.assign(new Error(message), { status, code });
};
const requireState = (ok, message) => {
  if (!ok) fail(409, 'review_required', message);
};
const summary = (c) => ({
  report_id: c.id,
  status: c.status === 'open' || !c.status || c.status === 'paying' ? 'in_review' : c.status,
  amount: c.amount,
  review: c.review,
  demo_review: c.review?.source === 'external' ? undefined : c.review,
});
function validId(id) {
  return Number.isSafeInteger(id) && id > 0;
}

export function integration({ store, net, seed, env = process.env }) {
  const cases = () =>
    store.keys('appeal:').map((k) => store.get(k)).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  const save = (c) => {
    store.set('appeal:' + c.id, c);
    return c;
  };
  const get = (id) => store.get('appeal:' + id) || fail(404, 'report_not_found');
  const admin = (address) => Boolean(address && store.get('admin:' + address));

  // node:sqlite заменён на JSON-KV; каждая запись атомарна, транзакция не нужна.
  function atomic(fn) {
    return fn();
  }

  function authenticate(req, arbiter) {
    const bot = env.HACK_COIN_API_TOKEN;
    const reviewer = env.PSH_ARBITER_TOKEN;
    const secret = arbiter ? reviewer : bot;
    const supplied = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1];
    if (!secret || secret.length < 32 || bot === reviewer || !supplied ||
        !timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(hash(supplied)))) fail(401, 'unauthorized');
  }

  function newLink(owner) {
    if (store.get('telegram:' + owner)) fail(409, 'already_linked', 'Telegram уже привязан');
    const code = randomBytes(20).toString('hex');
    atomic(() => {
      const previous = store.get('link-owner:' + owner);
      if (previous) store.del('link:' + previous);
      store.set('link-owner:' + owner, hash(code));
      store.set('link:' + hash(code), { owner, until: now() + 600 });
    });
    return { code };
  }

  function redeem(id, code) {
    if (typeof code !== 'string' || !/^[a-f0-9]{40}$/.test(code)) fail(422, 'invalid_code');
    return atomic(() => {
      const key = hash(code);
      const entry = store.get('link:' + key);
      if (!entry || entry.until <= now()) fail(422, 'invalid_code');
      if (store.get('linked:' + id) || store.get('telegram:' + entry.owner)) fail(409, 'already_linked');
      store.set('linked:' + id, entry.owner);
      store.set('telegram:' + entry.owner, id);
      store.del('link:' + key);
      store.del('link-owner:' + entry.owner);
      return { linked: true };
    });
  }

  function postReport(owner, text, key, source = 'telegram', topic = 'reward', ref = '') {
    text = typeof text === 'string' ? text.trim() : '';
    if (!text || text.length > 2000 || typeof key !== 'string' || !key || key.length > 200) fail(422, 'invalid_report', 'Проверьте текст обращения');
    const request = 'case-request:' + hash(JSON.stringify([owner, source, key]));
    const fingerprint = hash(JSON.stringify([text, topic, ref]));
    return atomic(() => {
      const existing = store.get(request);
      if (existing && existing.fingerprint !== fingerprint) fail(409, 'idempotency_conflict');
      if (existing) return { c: get(existing.id), created: false };
      const c = save({
        id: randomUUID(),
        address: owner,
        createdAt: now(),
        topic,
        ref,
        text,
        source,
        status: 'in_review',
      });
      store.set(request, { fingerprint, id: c.id });
      return { c, created: true };
    });
  }

  function facts(r, snap) {
    const program = snap.programs[r.program];
    const hourly_rate = program.rate[r.role];
    const paid = snap.rewards.some((reward) => reward.program === r.program);
    let seconds = 0;
    const minutes = r.perSession.map((n) => {
      const before = Math.floor(seconds / 60);
      seconds += n;
      return Math.floor(seconds / 60) - before;
    });
    const expected = r.expected;
    const payable = expected > 0 && Math.floor(minutes.reduce((a, b) => a + b, 0) * hourly_rate / 60) === expected;
    return { minutes, hourly_rate: payable ? hourly_rate : null, paid, expected, signature: r.signature };
  }

  function prepare(c, actor, r, snap) {
    requireState(!['approved', 'paying', 'already_paid'].includes(c.status), 'Дело уже обработано');
    requireState(r && r.address.toLowerCase() === c.address.toLowerCase() && ['pending', 'paid'].includes(r.status), 'Нужен подписанный табель участника');
    const f = facts(r, snap);
    c.evidence = { key: r.key, program: r.program, revision: randomUUID(), ...f };
    c.confirmedBy = actor;
    c.confirmedAt = now();
    c.status = 'in_review';
    delete c.review;
    delete c.amount;
    delete c.tx;
    return save(c);
  }

  function evidence(c) {
    const { revision, minutes, hourly_rate, paid, expected } = c.evidence;
    return { report_id: c.id, revision, minutes, hourly_rate, paid, expected };
  }

  async function approve(c, actor) {
    if (c.status === 'approved') return c;
    requireState(c.status === 'paying' || (c.status === 'awaiting_approval' && c.review?.outcome === 'recommend_payment'), 'Сначала требуется рекомендация арбитра');
    const snap = await net.snapshot(c.address);
    const e = c.evidence;
    const prior = snap.rewards.find((x) => x.program === e.program);
    if (prior) {
      c.status = c.status === 'paying' ? 'approved' : 'already_paid';
      c.amount = prior.amount;
      c.tx = prior.tx;
      return save(c);
    }
    const r = store.get(e.key);
    if (!r || r.signature !== e.signature || r.status !== 'pending' || !snap.me.active) {
      if (store.get('payout-case:' + e.key) === c.id) store.del('payout-case:' + e.key);
      c.status = 'needs_review';
      delete c.review;
      save(c);
      fail(409, 'stale_evidence', 'Табель изменился. Подтвердите участие ещё раз.');
    }
    const claim = 'payout-case:' + e.key;
    requireState(!store.get(claim) || store.get(claim) === c.id, 'Другая выплата по этому табелю уже на сверке');
    atomic(() => {
      store.set(claim, c.id);
      c.status = 'paying';
      c.approvedBy ||= actor;
      c.approvalAt ||= now();
      save(c);
    });
    const result = await net.operator('settle', { key: e.key });
    c.status = result.status === 'paid' ? 'approved' : 'needs_review';
    c.amount = result.amount;
    c.tx = result.tx;
    return atomic(() => {
      if (c.status !== 'approved') store.del(claim);
      return save(c);
    });
  }

  async function adminCall(actor, action, p = {}) {
    if (!admin(actor)) fail(403, 'forbidden', 'Требуется аккаунт администратора');
    if (action === 'list') {
      const reports = store.keys('report:').map((k) => store.get(k));
      return cases().map((c) => ({
        ...c,
        options: reports
          .filter((r) => r.address.toLowerCase() === c.address.toLowerCase() && ['paid', 'pending'].includes(r.status))
          .map((r) => ({
            key: r.key,
            title: seed.programs[r.program].title || seed.programs[r.program].key,
            minutes: Math.floor(r.seconds / 60),
            amount: r.expected,
          })),
      }));
    }
    if (action === 'confirmReport') {
      const r = store.get(String(p.key));
      requireState(r?.key === p.key && r?.status === 'pending', 'Табель не найден');
      const c = postReport(r.address, 'Проверка табеля участия', r.key, 'organizer').c;
      return prepare(c, actor, r, await net.snapshot(c.address));
    }
    const c = get(p.id);
    if (action === 'confirm') return prepare(c, actor, store.get(String(p.key)), await net.snapshot(c.address));
    if (action === 'approve') return approve(c, actor);
    if (action === 'manual') {
      requireState(!['approved', 'already_paid', 'paying'].includes(c.status), 'Выплата уже обработана');
      c.status = 'needs_review';
      delete c.review;
      delete c.evidence;
      c.checkedBy = actor;
      return save(c);
    }
    fail(404, 'unknown_action');
  }

  return {
    admin,
    newLink,
    redeem,
    postReport,
    cases,
    get,
    save,
    prepare,
    evidence,
    approve,
    adminCall,
    authenticate,
    facts,
  };
}
