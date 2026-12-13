// Бизнес-логика Пшика: обращения, арбитраж, привязка Telegram, права оператора.
// Чистый модуль без HTTP — HTTP-маршрутизацию ведёт api.mjs.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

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

export function integration({ repo, net, seed, env = process.env }) {
  const cases = repo.listCases;
  const admin = repo.isAdmin;
  const get = async (id, data = repo) => await data.getCase(id) || fail(404, 'report_not_found');

  function authenticate(req, arbiter) {
    const bot = env.HACK_COIN_API_TOKEN;
    const reviewer = env.PSH_ARBITER_TOKEN;
    const secret = arbiter ? reviewer : bot;
    const supplied = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1];
    if (!secret || secret.length < 32 || bot === reviewer || !supplied ||
        !timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(hash(supplied)))) fail(401, 'unauthorized');
  }

  async function postReport(owner, text, key, source = 'telegram', topic = 'reward', ref = '', program) {
    text = typeof text === 'string' ? text.trim() : '';
    if (!text || text.length > 2000 || typeof key !== 'string' || !key || key.length > 200) fail(422, 'invalid_report', 'Проверьте текст обращения');
    if (!topics.has(topic) || typeof ref !== 'string' || ref.length > 120) fail(422, 'invalid_report', 'Проверьте тему и номер операции');
    if (topic === 'reward' && source === 'site' && (!Number.isInteger(program)
      || !(seed.programs[program] || await net.getProgram?.(program)))) fail(422, 'invalid_report', 'Выберите мероприятие');
    if (topic !== 'reward') program = undefined;
    const fingerprint = hash(JSON.stringify(program === undefined ? [text, topic, ref] : [text, topic, ref, program]));
    return repo.transaction(async (data) => {
      await data.lockWallet(owner);
      const existing = await data.getRequest(owner, source, key);
      if (existing && existing.fingerprint !== fingerprint) fail(409, 'idempotency_conflict');
      if (existing) return { c: await get(existing.id, data), created: false };
      const c = await data.saveCase({
        id: randomUUID(),
        address: owner,
        createdAt: now(),
        topic,
        ref,
        program,
        text,
        source,
        status: 'in_review',
      });
      await data.saveRequest(owner, source, key, fingerprint, c.id);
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

  async function prepare(id, actor, key, manual = false) {
    const snapshot = await net.snapshot((await get(id)).address);
    return repo.transaction(async (data) => {
      await data.lockCase(id);
      const c = await get(id, data);
      const r = await data.getReport(key);
      requireState(c.topic === 'reward', 'Табель применяется к спору о начислении');
      requireState(r && r.address === c.address && ['pending', 'paid'].includes(r.status), 'Нужен подписанный табель участника');
      requireState(c.program == null || c.program === r.program, 'Табель относится к другому мероприятию');
      if (manual && c.evidence?.signature === r.signature && ['awaiting_approval', 'paying', 'approved', 'already_paid'].includes(c.status)) return c;
      const reopenedAttendance = c.status === 'rejected' && r.status === 'pending'
        && (manual || c.source === 'organizer');
      requireState(reopenedAttendance || !['approved', 'paying', 'already_paid', 'resolved', 'rejected'].includes(c.status), 'Дело уже обработано');
      c.evidence = { key: r.key, program: r.program, revision: randomUUID(), ...facts(r, snapshot) };
      c.confirmedBy = actor;
      c.confirmedAt = now();
      c.status = 'in_review';
      delete c.review;
      delete c.amount;
      delete c.tx;
      if (manual) {
        const program = snapshot.programs[r.program];
        requireState(c.evidence.paid || (program?.open && program.my?.role === r.role && snapshot.me?.active && r.expected > 0),
          'Для выплаты нужна активная запись и табель с начислением');
        c.evidence.hourly_rate = program.rate[r.role];
        c.status = c.evidence.paid ? 'already_paid' : 'awaiting_approval';
        c.review = {
          outcome: c.evidence.paid ? 'already_paid' : 'recommend_payment',
          source: 'manual',
          explanation: c.evidence.paid ? 'Выплата уже проведена' : 'Табель подтверждён администратором мероприятия',
        };
        c.reviewedAt = now();
      }
      await data.saveRevision(c);
      await data.saveCase(c);
      if (manual) await data.saveRecommendation(c);
      else await data.enqueueReview(c.evidence.revision);
      return c;
    });
  }

  function evidence(c) {
    const { revision, minutes, hourly_rate, paid, expected } = c.evidence;
    return { report_id: c.id, revision, minutes, hourly_rate, paid, expected };
  }

  function recordRecommendation(id, result) {
    return repo.transaction(async (data) => {
      await data.lockCase(id);
      const c = await get(id, data);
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
      await data.saveRecommendation(c);
      await data.finishReview(e.revision);
      return summary(await data.saveCase(c));
    });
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

  async function runReview() {
    if (!env.PSH_ARBITER_URL) return;
    const job = await repo.claimReview();
    if (!job) return;
    try {
      const result = await askArbiter('/internal/pshik/review', {
        confirmed_minutes: job.confirmed_minutes, hourly_rate: job.hourly_rate_psh == null ? null : Number(job.hourly_rate_psh),
        paid: job.already_paid, expected: Number(job.expected_psh),
      });
      await recordRecommendation(job.case_id, { ...result, revision: job.revision_id });
    } catch (error) {
      if (error.status === 409) await repo.finishReview(job.revision_id);
      else await repo.retryReview(job, error.code || 'arbiter_unavailable');
    }
  }

  async function approve(c, actor) {
    if (c.status === 'approved') return c;
    requireState(c.status === 'paying' || (c.status === 'awaiting_approval' && c.review?.outcome === 'recommend_payment'), 'Сначала требуется рекомендация арбитра');
    const snap = await net.snapshot(c.address);
    const e = c.evidence;
    const r = await repo.getReport(e.key);
    const prior = snap.rewards.find((x) => x.program === e.program);
    if (prior) {
      c.status = c.status === 'paying' ? 'approved' : 'already_paid';
      c.amount = prior.amount;
      c.tx = prior.tx;
      return repo.transaction(async (data) => {
        if (r?.status !== 'paid' && r) {
          await data.saveReport({ ...r, status: 'paid', seconds: prior.seconds, amount: prior.amount,
            evidence: prior.evidence, tx: prior.tx, block: prior.block, confirmedAt: prior.time });
        }
        return data.saveCase(c);
      });
    }
    if (!r || r.signature !== e.signature || r.status !== 'pending' || !snap.me?.active || snap.programs[e.program]?.my?.role !== r.role) {
      await repo.transaction(async (data) => {
        await data.lockCase(c.id);
        await data.payoutError(e.revision, 'stale_evidence', true);
        c.status = 'needs_review';
        delete c.evidence;
        delete c.review;
        await data.saveCase(c);
      });
      fail(409, 'stale_evidence', 'Табель изменился. Подтвердите участие ещё раз.');
    }
    await repo.transaction(async (data) => {
      await data.lockCase(c.id);
      const latest = await get(c.id, data);
      requireState(latest.evidence?.revision === e.revision && ['paying', 'awaiting_approval'].includes(latest.status),
        'Состояние дела изменилось');
      requireState(await data.claimPayout(c, actor, r), 'Другая выплата по этому табелю уже на сверке');
      c.status = 'paying';
      c.approvedBy ||= actor;
      c.approvalAt ||= now();
      await data.saveCase(c);
    });
    let result;
    try {
      result = await net.operator('settle', { key: e.key, persist: false });
    } catch (error) {
      const definitive = ['closed', 'inactive', 'minimum', 'budget', 'cap', 'days'].includes(error.code);
      await repo.transaction(async (data) => {
        await data.payoutError(e.revision, error.code || 'settlement_unavailable', definitive);
        if (definitive) await data.saveCase({ ...c, status: 'needs_review' });
      });
      throw error;
    }
    c.status = result.status === 'paid' ? 'approved' : 'needs_review';
    c.amount = result.amount;
    c.tx = result.tx;
    return repo.transaction(async (data) => {
      await data.saveReport(result);
      if (c.status !== 'approved') await data.payoutError(e.revision, result.reason || result.status, true);
      return data.saveCase(c);
    });
  }

  async function adminCall(actor, action, p = {}) {
    if (!await admin(actor)) fail(403, 'forbidden', 'Требуется аккаунт администратора');
    if (action === 'list') {
      const [reports, list] = await Promise.all([repo.listReports(), cases()]);
      const managedTitles = new Map(await Promise.all([...new Set(reports.map((report) => report.program))]
        .filter((program) => !seed.programs[program])
        .map(async (program) => [program, (await net.getProgram?.(program))?.title])));
      return list.map((c) => ({
        ...c,
        options: reports
          .filter((r) => c.topic === 'reward' && (c.program == null || c.program === r.program) && r.address.toLowerCase() === c.address.toLowerCase() && ['paid', 'pending'].includes(r.status))
          .map((r) => ({
            key: r.key,
            title: seed.programs[r.program]?.title || seed.programs[r.program]?.key || managedTitles.get(r.program) || `Программа №${r.program}`,
            minutes: Math.floor(r.seconds / 60),
            amount: r.expected,
          })),
      }));
    }
    if (action === 'confirmEventReport') {
      const r = await repo.getReport(String(p.key));
      requireState(r?.key === p.key && r?.program === p.program, 'Табель не найден');
      requireState((await net.getProgram?.(r.program))?.sessions, 'Табель относится к другой программе');
      const { c } = await postReport(r.address, 'Подтверждение табеля мероприятия', r.key, 'event_attendance', 'reward', r.key, r.program);
      return prepare(c.id, actor, r.key, true);
    }
    if (action === 'confirmReport') {
      const r = await repo.getReport(String(p.key));
      requireState(r?.key === p.key && r?.status === 'pending', 'Табель не найден');
      const { c } = await postReport(r.address, 'Проверка табеля участия', r.key, 'organizer');
      return prepare(c.id, actor, r.key);
    }
    if (action === 'confirm') return prepare(p.id, actor, String(p.key));
    const c = await get(p.id);
    if (action === 'approve') return approve(c, actor);
    if (action === 'manual') {
      return repo.transaction(async (data) => {
        await data.lockCase(c.id);
        const latest = await get(c.id, data);
        requireState(!['approved', 'already_paid', 'paying'].includes(latest.status), 'Выплата уже обработана');
        if (latest.evidence) await data.finishReview(latest.evidence.revision);
        latest.status = 'needs_review';
        delete latest.review;
        delete latest.evidence;
        latest.checkedBy = actor;
        return data.saveCase(latest);
      });
    }
    fail(404, 'unknown_action');
  }

  async function recoverPayouts(onError) {
    for (const { id } of await repo.pendingPayoutCases()) {
      const c = await get(id);
      try { await approve(c, c.approvedBy); } catch (error) { onError(error, id); }
    }
  }

  return {
    admin,
    postReport,
    cases,
    get,
    evidence,
    adminCall,
    authenticate,
    recordRecommendation,
    askArbiter,
    runReview,
    recoverPayouts,
  };
}
