// Публичный REST API «Пшик» (/api/v1).
// Чистый маршрутизатор: аутентификация, валидация входа, сериализация ответа.
// Бизнес-логику (апелляции, арбитраж, линковка) берёт из integration.mjs.
import { randomUUID } from 'node:crypto';
import { integration as createIntegration } from './integration.mjs';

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
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const summary = (c) => ({
  report_id: c.id,
  status: c.status === 'open' || !c.status || c.status === 'paying' ? 'in_review' : c.status,
  amount: c.amount,
  review: c.review,
  demo_review: c.review?.source === 'external' ? undefined : c.review,
});

export function createApi({ store, net, seed, env = process.env }) {
  const core = createIntegration({ store, net, seed, env });
  const { cases, get, save } = core;
  const evidence = (c) => {
    const { revision, minutes, hourly_rate, paid, expected } = c.evidence;
    return { report_id: c.id, revision, minutes, hourly_rate, paid, expected };
  };

  return async function handle(req, url, body = {}) {
    const route = url.pathname.slice('/api/v1/'.length);
    const arbiter = route.startsWith('arbiter/');
    core.authenticate(req, arbiter);
    const ok = (data) => [200, data];

    // ---- Арбитр: очередь подтверждённых табелей и рекомендации ----
    if (arbiter) {
      if (route === 'arbiter/cases' && req.method === 'GET')
        return ok({ items: cases().filter((c) => c.evidence && c.status === 'in_review').map(evidence) });
      const m = /^arbiter\/cases\/([\w.-]+)(\/recommendation)?$/.exec(route);
      if (!m) fail(404, 'not_found');
      const c = get(m[1]);
      if (!c.evidence) fail(409, 'attendance_required');
      if (!m[2] && req.method === 'GET') return ok(evidence(c));
      if (!m[2] || req.method !== 'POST') fail(405, 'method_not_allowed');
      const b = body;
      requireState(b.revision === c.evidence.revision, 'Версия табеля изменилась');
      const allowed = c.evidence.paid
        ? 'already_paid'
        : c.evidence.hourly_rate
          ? 'recommend_payment'
          : 'needs_review';
      if (
        ![allowed, 'needs_review'].includes(b.outcome) ||
        !['stub', 'gigachat', 'external'].includes(b.source) ||
        typeof b.explanation !== 'string' ||
        !b.explanation.trim() ||
        b.explanation.length > 500 ||
        (b.model_explanation != null &&
          (typeof b.model_explanation !== 'string' || b.model_explanation.length < 8 || b.model_explanation.length > 400))
      )
        fail(422, 'invalid_recommendation');
      const decision = { outcome: b.outcome, source: b.source, explanation: b.explanation };
      if (b.model_explanation) decision.model_explanation = b.model_explanation;
      if (c.review && JSON.stringify(c.review) === JSON.stringify(decision)) return ok(summary(c));
      requireState(c.status === 'in_review', 'Решение уже принято');
      c.review = decision;
      c.reviewedAt = Math.floor(Date.now() / 1000);
      c.status = { recommend_payment: 'awaiting_approval', already_paid: 'already_paid', needs_review: 'needs_review' }[b.outcome];
      save(c);
      return ok(summary(c));
    }

    // ---- Бот/кошелёк ----
    const post = req.method === 'POST';
    const id = post ? body.telegram_user_id : Number(url.searchParams.get('telegram_user_id'));
    if (!validId(id) || (post && body.chat_id !== id)) fail(422, 'invalid_report');
    if (post && route === 'links') return ok(core.redeem(id, body.code));
    const owner = store.get('linked:' + id);
    if (!owner) fail(404, 'wallet_not_found');
    const limit = (max) => {
      const value = Number(url.searchParams.get('limit') ?? max);
      if (!Number.isInteger(value) || value < 1) fail(422, 'invalid_limit');
      return Math.min(max, value);
    };

    if (req.method === 'GET') {
      if (route === 'reports')
        return ok({ items: cases().filter((c) => c.address === owner).slice(0, limit(3)).map(summary) });
      if (route === 'wallet/balance' || route === 'wallet/history') {
        const snap = await net.snapshot(owner);
        if (route.endsWith('balance')) return ok({ amount: snap.me.balance });
        return ok({
          items: snap.history
            .slice(0, limit(10))
            .map((x) => ({ amount: x.delta, occurred_at: new Date(x.time * 1000).toISOString(), description: descriptions[x.kind] || 'Операция PSH' })),
        });
      }
    }

    if (post && route === 'reports') {
      if (body.demo_case !== undefined) fail(422, 'invalid_report');
      const key = req.headers['idempotency-key'] || randomUUID();
      const { c, created } = core.postReport(
        owner,
        body.text,
        key,
        'telegram',
        String(body.topic || 'other').slice(0, 60),
        String(body.ref || '').slice(0, 120),
      );
      return [created ? 201 : 200, { report_id: c.id, status: 'accepted' }];
    }

    // Прокси диалога с арбитром (режим gigachat) — бот стучится в Пшик, Пшик → арбитр.
    if (post && route === 'demo/arbiter/chat') {
      const base = env.PSH_ARBITER_URL;
      if (!base) fail(503, 'arbiter_unavailable');
      const r = await fetch(new URL('/api/v1/demo/arbiter/chat', base), {
        method: 'POST',
        headers: { Authorization: req.headers.authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      const data = await r.json();
      if (!r.ok) fail(r.status, data.code || 'error');
      return [200, data];
    }

    fail(404, 'not_found');
  };
}
