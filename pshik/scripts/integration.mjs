// Бизнес-логика Пшика: обращения, арбитраж, привязка Telegram, права оператора.
// Чистый модуль без HTTP — HTTP-маршрутизацию ведёт api.mjs.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const now = () => Math.floor(Date.now() / 1000);
const topics = new Set(['reward', 'order', 'transfer', 'other']);
const fail = (status, code, message = code) => {
  throw Object.assign(new Error(message), { status, code });
};
const requireState = (ok, message) => {
  if (!ok) fail(409, 'review_required', message);
};
export const summary = (c) => ({
  report_id: c.id,
  status: c.status === 'open' || !c.status || c.status === 'paying' ? 'in_review' : c.status,
  amount: c.amount,
  review: c.review,
  demo_review: c.review?.source === 'external' ? undefined : c.review,
  topic: c.topic,
  ref: c.ref,
  text: c.text,
  created_at: new Date(c.createdAt * 1000).toISOString(),
});

export function integration({ store, net, seed, env = process.env }) {
  const cases = () =>
    store.keys('appeal:').map((k) => store.get(k)).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  const save = (c, data = store) => {
    data.set('appeal:' + c.id, c);
    return c;
  };
  const get = (id) => store.get('appeal:' + id) || fail(404, 'report_not_found');
  const admin = (address) => Boolean(address && store.get('admin:' + address));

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
    store.transaction((data) => {
      const previous = data.get('link-owner:' + owner);
      if (previous) data.del('link:' + previous);
      data.set('link-owner:' + owner, hash(code));
      data.set('link:' + hash(code), { owner, until: now() + 600 });
    });
    return { code };
  }

  function redeem(id, code) {
    if (typeof code !== 'string' || !/^[a-f0-9]{40}$/.test(code)) fail(422, 'invalid_code');
    return store.transaction((data) => {
      const key = hash(code);
      const entry = data.get('link:' + key);
      if (!entry || entry.until <= now()) fail(422, 'invalid_code');
      if (data.get('linked:' + id) || data.get('telegram:' + entry.owner)) fail(409, 'already_linked');
      data.set('linked:' + id, entry.owner);
      data.set('telegram:' + entry.owner, id);
      data.del('link:' + key);
      data.del('link-owner:' + entry.owner);
      return { linked: true };
    });
  }

  function postReport(owner, text, key, source = 'telegram', topic = 'reward', ref = '', program) {
    text = typeof text === 'string' ? text.trim() : '';
    if (!text || text.length > 2000 || typeof key !== 'string' || !key || key.length > 200) fail(422, 'invalid_report', 'Проверьте текст обращения');
    if (!topics.has(topic) || typeof ref !== 'string' || ref.length > 120) fail(422, 'invalid_report', 'Проверьте тему и номер операции');
    if (topic === 'reward' && source === 'site' && (!Number.isInteger(program) || !seed.programs[program])) fail(422, 'invalid_report', 'Выберите мероприятие');
    if (topic !== 'reward') program = undefined;
    const request = 'case-request:' + hash(JSON.stringify([owner, source, key]));
    const fingerprint = hash(JSON.stringify(program === undefined ? [text, topic, ref] : [text, topic, ref, program]));
    return store.transaction((data) => {
      const existing = data.get(request);
      if (existing && existing.fingerprint !== fingerprint) fail(409, 'idempotency_conflict');
      if (existing) return { c: get(existing.id), created: false };
      const c = save({
        id: randomUUID(),
        address: owner,
        createdAt: now(),
        topic,
        ref,
        program,
        text,
        source,
        status: 'in_review',
      }, data);
      data.set(request, { fingerprint, id: c.id });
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
    requireState(c.topic === 'reward', 'Табель применяется к спору о начислении');
    requireState(!['approved', 'paying', 'already_paid', 'resolved', 'rejected'].includes(c.status), 'Дело уже обработано');
    requireState(r && r.address.toLowerCase() === c.address.toLowerCase() && ['pending', 'paid'].includes(r.status), 'Нужен подписанный табель участника');
    requireState(c.program == null || c.program === r.program, 'Табель относится к другому мероприятию');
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

  function recordRecommendation(c, result) {
    const e = c.evidence;
    if (!e) fail(409, 'attendance_required');
    requireState(result.revision === e.revision, 'Версия табеля изменилась');
    const allowed = e.paid ? 'already_paid' : e.hourly_rate ? 'recommend_payment' : 'needs_review';
    if (![allowed, 'needs_review'].includes(result.outcome) ||
        !['stub', 'gigachat', 'local', 'external'].includes(result.source) ||
        typeof result.explanation !== 'string' || !result.explanation.trim() || result.explanation.length > 500 ||
        (result.model_explanation != null && (typeof result.model_explanation !== 'string' || result.model_explanation.length < 8 || result.model_explanation.length > 400))) {
      fail(422, 'invalid_recommendation');
    }
    const decision = { outcome: result.outcome, source: result.source, explanation: result.explanation };
    if (result.model_explanation) decision.model_explanation = result.model_explanation;
    if (c.review && JSON.stringify(c.review) === JSON.stringify(decision)) return summary(c);
    requireState(c.status === 'in_review', 'Решение уже принято');
    c.review = decision;
    c.reviewedAt = now();
    c.status = { recommend_payment: 'awaiting_approval', already_paid: 'already_paid', needs_review: 'needs_review' }[result.outcome];
    return summary(save(c));
  }

  async function askArbiter(path, body) {
    const token = env.PSH_ARBITER_TOKEN;
    if (!env.PSH_ARBITER_URL || !token || token.length < 32 || token === env.HACK_COIN_API_TOKEN) fail(503, 'arbiter_unavailable');
    const response = await fetch(new URL(path, env.PSH_ARBITER_URL), {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(32000),
    }).catch(() => fail(503, 'arbiter_unavailable'));
    if (response.status === 429) {
      const delay = response.headers.get('Retry-After');
      throw Object.assign(new Error('arbiter_busy'), { status: 429, code: 'arbiter_busy', retryAfter: /^\d{1,5}$/.test(delay || '') ? delay : '2' });
    }
    if (response.status === 402) fail(402, 'arbiter_quota_exhausted');
    if (response.status === 422) fail(422, 'invalid_arbiter_question');
    if (!response.ok) fail(503, 'arbiter_unavailable');
    try { return await response.json(); } catch { fail(503, 'arbiter_unavailable'); }
  }

  function requestReview(c) {
    if (env.PSH_ARBITER_URL) {
      const { revision, minutes, hourly_rate, paid, expected } = evidence(c);
      void askArbiter('/internal/pshik/review', { confirmed_minutes: minutes, hourly_rate, paid, expected })
        .then((result) => recordRecommendation(get(c.id), { ...result, revision }))
        .catch(() => console.warn('Автоматический разбор не завершился. Дело доступно оператору или через MCP.'));
    }
    return c;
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
    store.transaction((data) => {
      data.set(claim, c.id);
      c.status = 'paying';
      c.approvedBy ||= actor;
      c.approvalAt ||= now();
      save(c, data);
    });
    const result = await net.operator('settle', { key: e.key });
    c.status = result.status === 'paid' ? 'approved' : 'needs_review';
    c.amount = result.amount;
    c.tx = result.tx;
    return store.transaction((data) => {
      if (c.status !== 'approved') data.del(claim);
      return save(c, data);
    });
  }

  async function adminCall(actor, action, p = {}) {
    if (!admin(actor)) fail(403, 'forbidden', 'Требуется аккаунт администратора');
    if (action === 'list') {
      const reports = store.keys('report:').map((k) => store.get(k));
      return cases().map((c) => ({
        ...c,
        options: reports
          .filter((r) => c.topic === 'reward' && (c.program == null || c.program === r.program) && r.address.toLowerCase() === c.address.toLowerCase() && ['paid', 'pending'].includes(r.status))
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
      return requestReview(prepare(c, actor, r, await net.snapshot(c.address)));
    }
    const c = get(p.id);
    if (action === 'confirm') return requestReview(prepare(c, actor, store.get(String(p.key)), await net.snapshot(c.address)));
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
    evidence,
    adminCall,
    authenticate,
    recordRecommendation,
    askArbiter,
  };
}
