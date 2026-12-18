// Публичный REST API «Пшик» (/api/v1).
// Чистый маршрутизатор: аутентификация, валидация входа, сериализация ответа.
// Бизнес-логику (апелляции, арбитраж, линковка) берёт из integration.mjs.
import { registerRecords } from './agents/participation-journal.mjs';
import { confirmVenues } from './agents/venue-workflow.mjs';
import { randomUUID } from 'node:crypto';
import { investigations } from './agents/investigations.mjs';
import { conversations, reviewerGrants } from './agents/conversations.mjs';
import { agentTools, authorize } from './agents/tools.mjs';

const descriptions = {
  grant: 'Начисление из казны',
  transfer: 'Перевод PSH',
  'order-payment': 'Оплата заказа',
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

export function createApi({ repo, net, core, ledger, data, env = process.env }) {
  const options = {repo, net, core, ledger, data, reviewers: reviewerGrants(env.PSH_REVIEWERS)};
  const reader = investigations(options);
  const threads = conversations(options,reader);
  const invoke = agentTools(options,reader);
  const { cases, get, evidence } = core;

  return async function handle(req, url, body = {}) {
    const route = url.pathname.slice('/api/v1/'.length);
    const tool = /^agents\/(issuer|auditor|arbiter)\/tools\/([a-z_]+)$/.exec(route);
    if (tool) {
      authorize(req,tool[1],env);
      if (env.PSH_ARBITER_URL && env.PSH_REVIEW_MODE !== 'roles' &&
          ['submit_recommendation','escalate_case','submit_reward_proposal'].includes(tool[2]))
        fail(409,'legacy_reviewer_active');
      if (req.method !== 'POST') fail(405,'method_not_allowed');
      return [200,await invoke(tool[1],tool[2],body)];
    }
    const arbiter = route.startsWith('arbiter/');
    core.authenticate(req, arbiter);
    authorize(req,arbiter?'review':'api',env);
    const ok = (data) => [200, data];

    // ---- Арбитр: очередь подтверждённых табелей и рекомендации ----
    if (arbiter) {
      if (route === 'arbiter/cases' && req.method === 'GET')
        return ok({ items: (await cases({ queue: true })).map(evidence) });
      const m = /^arbiter\/cases\/([\w.-]+)(\/recommendation)?$/.exec(route);
      if (!m) fail(404, 'not_found');
      const c = await get(m[1]);
      if (!c.evidence) fail(409, 'attendance_required');
      if (!m[2] && req.method === 'GET') return ok(evidence(c));
      if (!m[2] || req.method !== 'POST') fail(405, 'method_not_allowed');
      if (env.PSH_REVIEW_MODE === 'roles' || (!env.PSH_ARBITER_URL && env.PSH_ARBITER_MCP_TOKEN))
        fail(409,'role_reviewers_active');
      if (env.PSH_ARBITER_URL) fail(409,'legacy_reviewer_active');
      return ok(await core.recordRecommendation(c.id, body));
    }

    // ---- Бот/кошелёк ----
    const post = req.method === 'POST';
    if (req.method==='GET' && route==='subscriptions') return ok({items:await repo.enabledAlerts()});
    const id = post ? body.telegram_user_id : Number(url.searchParams.get('telegram_user_id'));
    if (!validId(id) || (post && body.chat_id !== id)) fail(422, 'invalid_report');
    if (post && route === 'links') fail(503, 'telegram_link_unavailable');
    const owner = await repo.linkedWallet(id);
    if (!owner) fail(404, 'wallet_not_found');
    if (req.method==='GET' && route==='subscriptions/current') return ok(await repo.alertBinding(id));
    if (post && route==='subscriptions') {
      if (!await repo.saveAlerts(id,body.binding_id,body.state)) fail(409,'link_changed');
      return ok({linked:true});
    }
    const limit = (max) => {
      const value = Number(url.searchParams.get('limit') ?? max);
      if (!Number.isInteger(value) || value < 1) fail(422, 'invalid_limit');
      return Math.min(max, value);
    };

    if (post && route === 'reviews/records') return ok(await registerRecords(options,id,owner,body.items));
    if (post && route === 'reports/venues') return ok(await confirmVenues(repo,id,owner,body));
    if (post && route === 'reports/choice') return ok(await threads.choose(id,owner,body.token));
    if (post && route === 'reports/reply') return ok(await threads.clarify(id,owner,body));
    if (post && route === 'reviews/reply') return ok(await threads.answer(id,owner,body));
    if (req.method === 'GET') {
      if (['reviews','reviews/answered','reviews/checks'].includes(route))
        return ok(await threads.inbox(id,owner,Number(url.searchParams.get('page') ?? 0),route));
      if (route === 'reports/programs') {
        const {programs}=await net.snapshot(owner);
        await threads.linked(repo,id,owner);
        return ok({items:programs.filter(p=>p.title && (p.open || p.my?.report || p.my?.paid))
          .map(p=>({id:p.id,title:p.title.slice(0,160)}))});
      }
      if (route === 'reports') return ok(await threads.reports(id,owner,url.searchParams,limit(3)));
      if (route === 'subscriptions/rewards') {
        const snap=await net.snapshot(owner);
        await threads.linked(repo,id,owner);
        const rewards=snap.history.filter(row=>row.kind==='reward' && row.delta>0);
        const after=url.searchParams.get('after'), tx=url.searchParams.get('tx');
        if (tx && after) fail(422,'invalid_cursor');
        if (tx) return ok({items:rewards.filter(row=>row.tx===tx).map(historyItem)});
        if (!after) return ok({items:rewards.slice(0,1).map(historyItem)});
        const end=after==='start'?rewards.length:rewards.findIndex(row=>row.tx===after);
        if (end<0) fail(409,'reward_cursor_missing');
        // Serve the oldest unread page, still ordered newest first like wallet/history.
        return ok({items:rewards.slice(Math.max(0,end-10),end).map(historyItem)});
      }
      if (route === 'wallet/balance' || route === 'wallet/history') {
        const snap = await net.snapshot(owner);
        await threads.linked(repo,id,owner);
        if (route.endsWith('balance')) return ok({ amount: snap.me.balance });
        return ok({
          items: snap.history
            .slice(0, limit(10))
            .map(historyItem),
        });
      }
    }

    if (post && route === 'reports') {
      if (body.demo_case !== undefined) fail(422, 'invalid_report');
      if (body.program!==undefined && (body.topic!=='reward' || !Number.isSafeInteger(body.program) ||
          body.program<0 || body.program>2147483647 || !await net.getProgram(body.program))) fail(422,'invalid_report');
      const key = req.headers['idempotency-key'] || randomUUID();
      const { c, created } = await core.postReport(
        owner,
        body.text,
        key,
        'telegram',
        body.topic ?? 'other',
        typeof body.ref === 'string' ? body.ref.trim() : body.ref ?? '',
        body.program,
        body.venue && {id:body.venue.id,token:body.venue.token,uid:id},
        body.confirmedMissing === true,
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
