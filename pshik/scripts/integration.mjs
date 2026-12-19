// Бизнес-логика Пшика: обращения, арбитраж, привязка Telegram, права оператора.
// Чистый модуль без HTTP — HTTP-маршрутизацию ведёт api.mjs.
import { isReceiptClaim } from './agents/intent.mjs';
import { reconcileParticipation } from './agents/participation-journal.mjs';
import { linkVenue, reconcileVenues } from './agents/venue-workflow.mjs';
import { rememberGrant, pendingPayment, consumeGrant, changePermission } from './agents/authorization.mjs';
import { issuerCheck, reconcileDispute, verifyDecision } from './agents/settlement.mjs';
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
  resolution: c.answer?.slice(0,400),
  answer_by_admin: c.answerByAdmin === true,
  review: c.review,
  demo_review: c.review?.source === 'external' ? undefined : c.review,
  topic: c.topic,
  ref: c.ref,
  text: c.text,
  created_at: new Date(c.createdAt * 1000).toISOString(),
});

export function integration({ repo, net, seed, ledger, provider, data:management, env = process.env }) {
  const automatic = env.PSH_AUTO_ISSUER === '1' && !!env.PSH_ARBITER_URL && env.PSH_REVIEW_MODE !== 'roles';
  const ports = {repo,net,ledger,provider,data:management};
  const cases = repo.listCases;
  const admin = repo.isAdmin;
  const get = async (id, data = repo) => await data.getCase(id) || fail(404, 'report_not_found');

  function authenticate(req, arbiter) {
    const bot = env.HACK_COIN_API_TOKEN;
    const reviewer = env.PSH_ARBITER_TOKEN;
    const secret = arbiter ? reviewer : bot;
    const supplied = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '')?.[1];
    if (!secret || secret.length < 32 || bot === reviewer || secret === env.PSH_CHAT_TOKEN || !supplied ||
        !timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(hash(supplied)))) fail(401, 'unauthorized');
  }

  async function postReport(owner, text, key, source = 'telegram', topic = 'reward', ref = '', program, venue, confirmedMissing = false) {
    text = typeof text === 'string' ? text.trim() : '';
    if (!text || text.length > 2000 || typeof key !== 'string' || !key || key.length > 200) fail(422, 'invalid_report', 'Проверьте текст обращения');
    if (!topics.has(topic) || typeof ref !== 'string' || ref.length > 120) fail(422, 'invalid_report', 'Проверьте тему и номер операции');
    if (topic === 'reward' && source === 'site' && (!Number.isInteger(program)
      || !(seed.programs[program] || await net.getProgram?.(program)))) fail(422, 'invalid_report', 'Выберите мероприятие');
    if (topic !== 'reward') program = undefined;
    const fingerprint = hash(JSON.stringify(confirmedMissing ? [text,topic,ref,program,venue,true] : venue ? [text,topic,ref,program,venue] : program === undefined ? [text, topic, ref] : [text, topic, ref, program]));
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
      if (['site','telegram'].includes(source) && topic === 'reward' && program != null) {
        const profile = await data.getProfile(owner);
        const report = profile && await data.getReport('report:' + program + ':' + profile.memberId);
        if (report) {
          await data.setSetting('claim-signature:' + c.id, report.signature);
          await rememberGrant(data,c,report);
          // Only new, unambiguous claims against an already confirmed revision can
          // enter automatic review. Never promote old disputes on deployment.
          if (automatic && data.attendanceCases && text.length <= 340 && !ref && !venue && isReceiptClaim(text) && report.status === 'pending') {
            const proposal = (await data.attendanceCases(program)).find(item =>
              item.source === 'event_attendance' && item.status === 'awaiting_approval' &&
              item.review?.outcome === 'recommend_payment' && item.address === c.address &&
              item.evidence?.key === report.key && item.evidence.signature === report.signature &&
              item.evidence.expected === report.expected && !item.evidence.paid);
            if (proposal && !await data.getSetting('issuer-authorization:' + proposal.evidence.revision)) {
              c.evidence = { ...proposal.evidence, revision: randomUUID() };
              c.confirmedBy = proposal.confirmedBy;
              c.confirmedAt = proposal.confirmedAt;
              await data.saveRevision(c);
              await data.saveCase(c);
              await data.setSetting('auto-issuer:' + c.evidence.revision,
                { id: proposal.id, revision: proposal.evidence.revision });
              await data.enqueueReview(c.evidence.revision);
            }
          }
        }
      }
      if (confirmedMissing && ['site','telegram'].includes(source) && topic === 'reward' && program != null && !ref)
        await data.setSetting('claim-confirmed-missing:' + c.id, true);
      if (venue) await linkVenue(data,c,venue);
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

  async function requireScope(actor,program) {
    if (program == null || !management?.canIssue || !await management.getEventByProgram(program)) return;
    if (!/^[0-9a-f-]{36}$/i.test(actor) || !await management.canIssue(actor,program))
      fail(403,'event_access_required','Подтверждать участие может создатель мероприятия или главный администратор');
  }

  async function prepare(id, actor, key, managed = false, draft) {
    await requireScope(actor,(await repo.getReport(key))?.program);
    const snapshot = await net.snapshot((await get(id)).address);
    return repo.transaction(async (data) => {
      await data.lockCase(id);
      const c = await get(id, data);
      const r = await data.getReport(key);
      if (actor.toLowerCase() === c.address.toLowerCase()) fail(403,'self_review');
      requireState(c.topic === 'reward', 'Табель применяется к спору о начислении');
      requireState(r && r.address === c.address && ['pending', 'paid'].includes(r.status), 'Нужен подписанный табель участника');
      requireState(c.program == null || c.program === r.program, 'Табель относится к другому мероприятию');
      if (draft && r.signature !== draft.signature) fail(409,'draft_changed');
      if (managed && c.evidence?.signature === r.signature && ['awaiting_approval', 'paying', 'approved', 'already_paid'].includes(c.status)) return c;
      const reopenedAttendance = c.status === 'rejected' && r.status === 'pending'
        && (managed || c.source === 'organizer');
      requireState(reopenedAttendance || !['approved', 'paying', 'already_paid', 'resolved', 'rejected'].includes(c.status), 'Дело уже обработано');
      c.evidence = { key: r.key, program: r.program, revision: randomUUID(), ...facts(r, snapshot) };
      c.confirmedBy = actor;
      c.confirmedAt = now();
      c.status = 'in_review';
      delete c.review;
      delete c.amount;
      delete c.tx;
      if (managed) c.evidence.hourly_rate = snapshot.programs[r.program].rate[r.role];
      await data.saveRevision(c);
      if (draft) await data.setSetting('issuer-request:'+c.evidence.revision,
        {case_id:c.id,actor,reason:draft.reason,confirmed_at:c.confirmedAt});
      await data.saveCase(c);
      await data.enqueueReview(c.evidence.revision);
      return c;
    });
  }

  function evidence(c) {
    const { revision, minutes, hourly_rate, paid, expected } = c.evidence;
    return { report_id: c.id, revision, minutes, hourly_rate, paid, expected };
  }

  function recordRecommendation(id, result, reviewedByIssuer = false) {
    return repo.transaction(async (data) => {
      await data.lockCase(id);
      const c = await get(id, data);
      const e = c.evidence;
      if (!e) fail(409, 'attendance_required');
      requireState(result.revision === e.revision, 'Версия табеля изменилась');
      if (result.outcome === 'recommend_payment' && !reviewedByIssuer &&
          await data.getSetting?.('auto-issuer:' + e.revision)) fail(409, 'issuer_review_required');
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
      if (ledger && result.outcome !== 'needs_review') {
        const r = await data.getReport(e.key);
        requireState(await verifyDecision({...ports,repo:data},c,r,e.paid), 'Требуется независимая проверка обращения');
        if (e.paid) { c.tx = r.tx; c.amount = r.amount; }
      }
      c.review = decision;
      c.reviewedAt = now();
      c.status = { recommend_payment: 'awaiting_approval', already_paid: 'already_paid', needs_review: 'needs_review' }[result.outcome];
      await data.saveRecommendation(c);

      await data.finishReview(e.revision);
      return summary(await data.saveCase(c));
    });
  }

  async function askArbiter(path, body, timeout = 45000) {
    // A standalone conversation service must never enable the review queue.
    const chat = path === '/internal/pshik/chat' && !!env.PSH_CHAT_URL;
    const url = chat ? env.PSH_CHAT_URL : env.PSH_ARBITER_URL;
    const token = chat ? env.PSH_CHAT_TOKEN : env.PSH_ARBITER_TOKEN;
    if (!url || !token || token.length < 32 || token === env.HACK_COIN_API_TOKEN || (!chat && token === env.PSH_CHAT_TOKEN) ||
        (chat && [env.PSH_ARBITER_TOKEN,env.PSH_ARBITER_MCP_TOKEN,env.PSH_ISSUER_TOKEN,
          env.PSH_AUDITOR_TOKEN,env.PSH_TELEGRAM_LINK_TOKEN].includes(token))) fail(503, 'arbiter_unavailable');
    const response = await fetch(new URL(path, url), {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(timeout),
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
    if (!env.PSH_ARBITER_URL || env.PSH_REVIEW_MODE === 'roles') return;
    const job = await repo.claimReview();
    if (!job) return;
    try {
      const auto = await repo.getSetting?.('auto-issuer:' + job.revision_id);
      const claim = auto && await get(job.case_id);
      const report = claim?.evidence && await repo.getReport(claim.evidence.key);
      const result = await askArbiter('/internal/pshik/review', {
        ...(report && { seconds:report.seconds }),
        confirmed_minutes: job.confirmed_minutes, hourly_rate: job.hourly_rate_psh == null ? null : Number(job.hourly_rate_psh),
        paid: job.already_paid, expected: Number(job.expected_psh),
      });
      if (auto && result.outcome === 'recommend_payment') {
        requireState(report?.status === 'pending' && report.signature === claim.evidence.signature,
          'Табель изменился');
        // Managed events can name and order their roles freely. Never infer the
        // student's role from its array index. Only send the billing facts.
        const title = (await net.getProgram(report.program))?.roleNames?.[report.role];
        const role = seed.roles.find(item => item && item.name === title)?.key || 'custom';
        const assessment = await askArbiter('/internal/pshik/issuer',
          { role, sessions:report.perSession, note:
            'Организатор подтвердил участие по табелю. Арбитр проверил отсутствие выплаты. ' +
            'Время и роль не оспариваются. Обращение участника — ' + claim.text }, 20000);
        if (assessment.check !== 'clear' || !['unspecified',role].includes(assessment.role)) {
          result.outcome = 'needs_review';
          result.explanation = 'Эмитент запросил ручную сверку роли и времени участия.';
          delete result.model_explanation;
        } else {
          result.explanation = 'Арбитр подтвердил пропуск начисления и передал табель эмитенту.';
        }
      }
      await recordRecommendation(job.case_id, { ...result, revision: job.revision_id }, !!auto);
    } catch (error) {
      if ((error.status === 409 || job.attempts >= 3) && await repo.getSetting?.('auto-issuer:' + job.revision_id)) {
        await escalate(job.case_id, job.revision_id, 'Арбитр не смог проверить данные. Нужна проверка администратора.');
      } else if (error.status === 409) await repo.finishReview(job.revision_id);
      else await repo.retryReview(job, error.code || 'arbiter_unavailable');
    }
  }

  async function escalate(id, revision, message) {
    await repo.transaction(async db => {
      await db.lockCase(id);
      const current = await get(id, db);
      if (current.evidence?.revision !== revision || !['in_review','awaiting_approval'].includes(current.status)) return;
      await db.finishReview(revision);
      await db.saveCase({ ...current, status:'needs_review', answer:message });
    });
  }

  async function dispatchReward(c) {
    if (!automatic || c.status !== 'awaiting_approval' || !c.evidence) return;
    const link = await repo.getSetting('auto-issuer:' + c.evidence.revision);
    if (!link) return;
    const proposal = await get(link.id);
    try {
      requireState(proposal.status === 'awaiting_approval' && proposal.evidence?.revision === link.revision &&
        proposal.confirmedBy === c.confirmedBy && proposal.evidence.signature === c.evidence.signature &&
        proposal.address === c.address && proposal.program === c.program &&
        !await repo.getSetting('issuer-authorization:' + link.revision) &&
        await admin(c.confirmedBy), 'Подтверждение табеля изменилось');
      await approve(c, c.confirmedBy);
    } catch (error) {
      await escalate(c.id, c.evidence.revision, error.code === 'attendance_overlap' ? error.message : 'Эмитент не смог подтвердить начисление. Нужна проверка администратора.');
      throw error;
    }
  }

  async function approve(c, actor, authorization) {
    if (c.status === 'approved') return c;
    requireState(c.status === 'paying' || (c.status === 'awaiting_approval' && c.review?.outcome === 'recommend_payment'), 'Сначала требуется рекомендация арбитра');
    const snap = await net.snapshot(c.address);
    const e = c.evidence;
    const r = await repo.getReport(e.key);
    const instruction = await repo.getSetting?.('manual-issuer:' + e.revision);
    // A structured administrator decision replaces only intent classification.
    // Identity, signature, eligibility, scope and ledger checks remain mandatory.
    const basis = instruction && instruction.id === c.id && instruction.actor === actor
      ? { ...c, source:'event_attendance', text:instruction.reason, ref:'' } : c;
    const prior = snap.rewards.find((x) => x.program === e.program);
    if (prior) {
      if (ledger) {
        const recovered = r?.status === 'pending' ? {...r,status:'paid',amount:prior.amount,evidence:prior.evidence,
          tx:prior.tx,block:prior.block} : r;
        requireState(prior.tx === recovered?.tx && await verifyDecision(ports,basis,recovered,true),
          'Не удалось сверить квитанцию с основанием начисления');
      }
      c.status = c.status === 'paying' ? 'approved' : 'already_paid';
      c.amount = prior.amount;
      c.tx = prior.tx;
      return repo.transaction(async (data) => {
        if (ledger) {
          await data.lockCase(c.id);
          const latest = await get(c.id,data);
          requireState(latest.evidence?.revision === e.revision && latest.status !== 'resolved'
            && (await data.getReport(e.key))?.signature === e.signature, 'Основание изменилось');
        }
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
    await requireScope(actor,r.program);
    requireState(await verifyDecision(ports,basis,r,false), 'Обращение требует проверки');
    await issuerCheck(ports,basis,r);
    await repo.transaction(async (data) => {
      await data.lockCase(c.id);
      const latest = await get(c.id, data);
      requireState(latest.evidence?.revision === e.revision && latest.status === c.status &&
        (await data.getReport(e.key))?.signature === e.signature,
        'Состояние дела изменилось');
      if (authorization) await consumeGrant(data,authorization);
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
      if (c.status === 'approved' && data.attendanceCases && ['site','telegram'].includes(c.source)) {
        for (const ticket of await data.attendanceCases(e.program)) {
          if (ticket.status !== 'awaiting_approval' || ticket.evidence?.key !== e.key ||
              ticket.evidence.signature !== e.signature) continue;
          await data.saveCase({ ...ticket, status:'already_paid', amount:c.amount, tx:c.tx });
        }
      }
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
      return Promise.all(list.map(async (c) => ({
        automatic: !!(automatic && c.status === 'awaiting_approval' && c.evidence &&
          await repo.getSetting('auto-issuer:' + c.evidence.revision)),
        ...c,
        options: reports
          .filter((r) => c.topic === 'reward' && (c.program == null || c.program === r.program) && r.address.toLowerCase() === c.address.toLowerCase() && ['paid', 'pending'].includes(r.status))
          .map((r) => ({
            key: r.key,
            title: seed.programs[r.program]?.title || seed.programs[r.program]?.key || managedTitles.get(r.program) || `Программа №${r.program}`,
            minutes: Math.floor(r.seconds / 60),
            amount: r.expected, status: r.status, version: hash(r.signature),
          })),
      })));
    }
    if (action === 'confirmEventReport') {
      const r = await repo.getReport(String(p.key));
      requireState(r?.key === p.key && r?.program === p.program, 'Табель не найден');
      requireState((await net.getProgram?.(r.program))?.sessions, 'Табель относится к другой программе');
      await requireScope(actor,r.program);
      const { c } = await postReport(r.address, 'Подтверждение табеля мероприятия', r.key, 'event_attendance', 'reward', r.key, r.program);
      const queued = await prepare(c.id, actor, r.key, true, p.draft);
      if (queued.status !== 'in_review') return queued;
      // The confirmed application is durable before invoking the issuer.
      // An unavailable issuer leaves a pending job for the next worker pass.
      let proposal;
      try { proposal = await issuerCheck(ports,queued,r); }
      catch (error) {
        if (error.code === 'attendance_overlap') {
          await escalate(queued.id,queued.evidence.revision,error.message);
          throw error;
        }
        return queued;
      }
      await recordRecommendation(c.id,{...proposal,revision:queued.evidence.revision});
      return get(c.id);
    }
    if (action === 'confirmReport') {
      const r = await repo.getReport(String(p.key));
      requireState(r?.key === p.key && r?.status === 'pending', 'Табель не найден');
      await requireScope(actor,r.program);
      const { c } = await postReport(r.address, 'Проверка табеля участия', r.key, 'organizer');
      return prepare(c.id, actor, r.key);
    }
    if (action === 'confirm') return prepare(p.id, actor, String(p.key));
    const c = await get(p.id);
    if (actor.toLowerCase() === c.address.toLowerCase()) fail(403,'self_review');
    await requireScope(actor,c.evidence?.program ?? c.program);
    if (action === 'authorizeMissing') {
      if (!management?.canIssue || !await management.getEventByProgram(c.program) ||
          typeof p.enabled!=='boolean' || !p.revision) fail(422,'invalid_authorization');
      return changePermission(repo,c,actor,p);
    }
    if (action === 'issue' || action === 'checkIssue') {
      const reason = p.reason?.trim();
      requireState(['telegram','site'].includes(c.source) && c.topic === 'reward' &&
        ['in_review','needs_review','waiting_organizer','open','awaiting_approval'].includes(c.status),
        'Это обращение нельзя передать эмитенту');
      if (!reason || reason.length > 400) fail(422,'resolution_required','Опишите основание начисления');
      const report = await repo.getReport(String(p.key));
      requireState(report && report.key === p.key && report.address === c.address &&
        (c.program == null || c.program === report.program) && report.status === 'pending' &&
        hash(report.signature) === p.version, 'Табель изменился или недоступен. Обновите список.');
      await requireScope(actor, report.program);
      const event = await management?.getEventByProgram?.(report.program);
      requireState(event && !event.chain_pending && event.status !== 'archived', 'Мероприятие недоступно');
      const snapshot = await net.snapshot(c.address);
      const evidence = { key:report.key, program:report.program, revision:randomUUID(), ...facts(report,snapshot) };
      const decision = await issuerCheck(ports,{ ...c, source:'event_attendance', text:reason, ref:'', evidence },report);
      if (action === 'checkIssue') return {amount:report.expected};
      const approved = await repo.transaction(async db => {
        await db.lockCase(c.id);
        const current = await get(c.id,db);
        const fresh = await db.getReport(report.key);
        requireState(current.status === c.status && current.evidence?.revision === c.evidence?.revision &&
          fresh?.signature === report.signature && fresh.status === 'pending', 'Обновите обращение');
        if (c.evidence) await db.finishReview(c.evidence.revision);
        const entry = { ...c, evidence, confirmedBy:actor, confirmedAt:now(), checkedBy:actor,
          review:decision, reviewedAt:now(), status:'awaiting_approval', answer:reason };
        await db.saveRevision(entry);
        await db.saveRecommendation(entry);
        await db.setSetting('manual-issuer:' + evidence.revision, { id:c.id, actor, reason });
        return db.saveCase(entry);
      });
      try { return await approve(approved, actor); }
      catch (error) {
        await escalate(c.id,evidence.revision,'Эмитент не смог выполнить операцию. Нужна повторная проверка.');
        throw error;
      }
    }
    if (action === 'resolve') {
      const reason = typeof p.reason === 'string' ? p.reason.trim() : '';
      if (!reason || reason.length > 400) fail(422,'resolution_required','Укажите причину решения');
      return repo.transaction(async db => {
        await db.lockCase(c.id);
        const latest = await get(c.id,db);
        if (latest.status === 'resolved' && latest.checkedBy === actor && latest.answer === reason) return latest;
        requireState(['telegram','site'].includes(latest.source) &&
          ['in_review','open','needs_review','waiting_organizer','awaiting_approval'].includes(latest.status),
          'Это обращение нельзя закрыть без выплаты');
        if (latest.evidence) await db.finishReview(latest.evidence.revision);
        await db.recordResolution(c.id,actor,reason);
        return db.saveCase({...latest,status:'resolved',checkedBy:actor,answer:reason,evidence:undefined,review:undefined});
      });
    }
    if (action === 'approve') {
      if (['site','telegram'].includes(c.source) && c.evidence &&
          await repo.getSetting?.('auto-issuer:' + c.evidence.revision))
        fail(409, 'issuer_pending', 'Обращение уже передано эмитенту');
      return approve(c, actor);
    }
    if (action === 'manual') {
      return repo.transaction(async (data) => {
        await data.lockCase(c.id);
        const latest = await get(c.id, data);
        requireState(!['approved', 'already_paid', 'paying','resolved','rejected'].includes(latest.status), 'Выплата уже обработана');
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

  async function retryIssuer(onError) {
    // When a worker owns the queue it also owns retries. In a standalone
    // installation the stored application must survive a transient read failure.
    if (env.PSH_REVIEW_MODE==='roles' || env.PSH_ARBITER_URL || env.PSH_ISSUER_TOKEN) return;
    for (const c of await cases({queue:true})) {
      if (c.source!=='event_attendance') continue;
      try {
        const r=await repo.getReport(c.evidence.key);
        if (!r || r.signature!==c.evidence.signature || !await admin(c.confirmedBy)) continue;
        await requireScope(c.confirmedBy,r.program);
        const decision=await issuerCheck(ports,c,r);
        await recordRecommendation(c.id,{...decision,revision:c.evidence.revision});
      } catch (error) { onError(error,c.id); }
    }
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
    retryIssuer,
    async reconcileClaims(onError = () => {}) {
      await retryIssuer(onError);
      let closed = 0;
      for (const c of await cases({reconciliation:true})) {
        try {
          const pair=await repo.disputes?.pair(c.id);
          if (pair) {
            if (pair.first_case===c.id && await reconcileVenues(ports,pair,pendingPayment,approve)) closed++;
            continue;
          }
          if (await reconcileParticipation(ports,c)) { closed++; continue; }
          if (await reconcileDispute(ports,c)) { closed++; continue; }
          if (c.status === 'awaiting_approval') {
            await dispatchReward(c);
            continue;
          }
          const authorization=await pendingPayment(repo,c);
          if (authorization) {
            const {grant,proposal}=authorization;
            if (!await admin(grant.actor)) continue;
            await approve(proposal,grant.actor,authorization);
          }
          if (authorization && await reconcileDispute(ports,c)) closed++;
        }
        catch (error) { onError(error,c.id); }
      }
      return closed;
    },
  };
}
