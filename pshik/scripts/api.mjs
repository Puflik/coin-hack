// Публичный REST API «Пшик» (/api/v1).
// Чистый маршрутизатор: аутентификация, валидация входа, сериализация ответа.
// Бизнес-логику (апелляции, арбитраж, линковка) берёт из integration.mjs.
import { randomUUID } from 'node:crypto';
import { replyRevision, summary } from './integration.mjs';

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
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const historyItem = (item) => ({
  amount: item.delta,
  occurred_at: new Date(item.time * 1000).toISOString(),
  description: descriptions[item.kind] || 'Операция PSH',
  transaction_id: item.id,
  tx: item.tx,
  block: item.block,
  event_index: item.index,
  ref: item.ref,
  kind: item.kind,
  counterparty: item.counterparty,
  counterparty_name: item.counterpartyName,
});

export function createApi({ store, net, core }) {
  const { cases } = core;

  return async function handle(req, url, body = {}) {
    const route = url.pathname.slice('/api/v1/'.length);
    const tool = /^agents\/(issuer|auditor|arbiter)\/tools\/([a-z_]+)$/.exec(route);
    if (tool) {
      core.authenticate(req, tool[1]);
      if (req.method !== 'POST') fail(405, 'method_not_allowed');
      return [200, core.invokeTool(tool[1], tool[2], body)];
    }
    const arbiter = route.startsWith('arbiter/');
    core.authenticate(req, arbiter);
    const ok = (data) => [200, data];

    // ---- Арбитр: очередь подтверждённых табелей и рекомендации ----
    if (arbiter) {
      if (route === 'arbiter/cases' && req.method === 'GET')
        return ok(core.invokeTool('arbiter', 'list_cases', {}));
      const m = /^arbiter\/cases\/([\w.-]+)(\/recommendation)?$/.exec(route);
      if (!m) fail(404, 'not_found');
      const report_id = m[1];
      if (!m[2] && req.method === 'GET') return ok(core.invokeTool('arbiter','get_evidence',{ report_id }));
      if (!m[2] || req.method !== 'POST') fail(405, 'method_not_allowed');
      const { revision, outcome, explanation } = body;
      return ok(core.invokeTool('arbiter','submit_recommendation',{ report_id, revision, outcome, explanation }));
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
      if (route === 'reports/programs') return ok({items:core.reportPrograms()});
      if (route === 'reports') {
        const code = url.searchParams.get('reply_code');
        if (code !== null && !/^[0-9a-f]{8}$/i.test(code)) fail(422, 'invalid_reply_code');
        const mine = cases().filter(c => c.address === owner && c.source !== 'organizer');
        if (code === null) return ok({ items: mine.slice(0, limit(3)).map(summary) });
        // A short code selects a candidate only. Do not truncate before checking
        // uniqueness. The write still needs the full, current revision and owner.
        const matches = mine.filter(c => replyRevision(c)?.startsWith(code.toLowerCase()));
        return ok({ items: matches.length === 1 ? matches.map(summary) : [] });
      }
      if (route === 'wallet/balance' || route === 'wallet/history') {
        const snap = await net.snapshot(owner);
        if (route.endsWith('balance')) return ok({ amount: snap.me.balance });
        return ok({
          items: snap.history
            .slice(0, limit(10))
            .map(historyItem),
        });
      }
    }

    if (post && route === 'reports/reply') return ok(await core.replyToCase(owner, body));
    if (post && route === 'reports') {
      if (body.demo_case !== undefined) fail(422, 'invalid_report');
      const key = req.headers['idempotency-key'] || randomUUID();
      const { c, created } = await core.submitReport(
        owner,
        body.text,
        key,
        'telegram',
        body.topic ?? 'other',
        typeof body.ref === 'string' ? body.ref.trim() : body.ref ?? '',
        body.program,
      );
      return [created ? 201 : 200, { report_id: c.id, status: 'accepted' }];
    }

    if (post && route === 'demo/arbiter/chat') {
      const snap = await net.snapshot(owner);
      return ok(await core.askArbiter('/internal/pshik/chat', {
        question: body.question,
        context: body.context,
        balance: snap.me.balance,
        transactions: snap.history.slice(0, 10).map(historyItem),
      }));
    }

    fail(404, 'not_found');
  };
}
