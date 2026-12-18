import { permission } from '../scripts/agents/authorization.mjs';
import { randomUUID } from 'node:crypto';
import { ethers } from 'ethers';
import { fail } from './management-db.mjs';

const isFunded = (event) => event.budget_psh > 0 || event.roles.some((role) => role.rate_psh > 0);
const canEnroll = (event) => event.status === 'published' && !event.chain_pending && Date.parse(event.ends_at) > Date.now();
const current = (value) => {
  if (!value) fail(404, 'event_not_found', 'Мероприятие не найдено');
  return value;
};

function eventSessions(event, attendance) {
  const start = Math.floor(Date.parse(event.starts_at) / 1000);
  const end = Math.floor(Date.parse(event.ends_at) / 1000);
  const sessions = [];
  for (let cursor = start; cursor < end && sessions.length < 32;) {
    const day = attendance.dayStart(cursor);
    const next = Math.min(end, day + attendance.DAY);
    sessions.push({ index: sessions.length, day, start: cursor, end: next });
    cursor = next;
  }
  return sessions;
}

export function programDefinition(event, attendance) {
  const rate = [0, 0, 0, 0];
  const seats = [0, 0, 0, 0];
  event.roles.forEach((role, index) => {
    rate[index + 1] = role.rate_psh;
    seats[index + 1] = role.seats;
  });
  return {
    id: event.chain_program_id, key: event.id, title: event.title, roleNames: [null, ...event.roles.map((role) => role.name)], sessions: eventSessions(event, attendance), rate, seats,
    acceptsReports: ['published', 'closed'].includes(event.status) && !event.chain_pending,
  };
}

function budgetTerms(event, attendance) {
  const program = programDefinition(event, attendance);
  const { sessions, rate, seats } = program;
  const dayCount = sessions.length;
  const dayCap = Math.min(attendance.DAY_CAP, Math.max(...sessions.map((day) => day.end - day.start)));
  const budget = seats.reduce((sum, count, role) => sum + count * Math.floor(rate[role] * dayCount * dayCap / 3600), 0);
  if (!dayCount || dayCount > 31 || dayCap < attendance.MIN_SECONDS || event.roles.length > 3
    || rate.some((value) => value > 65535) || seats.some((value) => value > 65535) || budget <= 0 || budget > 1000000000) {
    fail(422, 'invalid_program_terms', 'Для программы с PSH нужны 1–3 роли, до 65 535 мест и PSH/ч на роль, длительность от 30 минут и до 31 календарного дня, положительный бюджет');
  }
  if (event.budget_psh > 0 && event.budget_psh < budget) {
    fail(422, 'program_budget_too_low', `По ставкам, местам и расписанию требуется резерв ${budget} PSH`);
  }
  return { args: [rate, seats, dayCount, dayCap], budget };
}

export function managedEvents({ data, repo, net, core, attendance, seedCount }) {
  const abi = new ethers.Interface(net.abi);
  const eventForStudent = (id) => data.getEvent(id);
  const eventForAdmin = (id) => data.getEvent(id, true);

  async function reconcile(operation) {
    const tx = ethers.Transaction.from(operation.signed_transaction);
    let receipt = await net.transactionReceipt(operation.tx_hash);
    if (!receipt && await net.nonce(tx.from) === tx.nonce) {
      try {
        receipt = await net.broadcast(operation.signed_transaction);
      } catch (error) {
        receipt = await net.transactionReceipt(operation.tx_hash);
        if (!receipt && ['treasury', 'closed', 'args'].includes(error.code)) {
          await data.finishEventOperation(operation, null);
          return false;
        }
      }
    }
    if (!receipt && await net.nonce(tx.from) <= tx.nonce) return null;
    let result;
    if (receipt?.status === 1) {
      result = operation.action === 'publish' ? await net.programPublication(operation.tx_hash) : { archived: true };
      if (!result) throw new Error('В квитанции отсутствует событие публикации программы');
    }
    await data.finishEventOperation(operation, result);
    net.invalidateSnapshot();
    return Boolean(result);
  }

  async function runOperation(event, actor, action, args) {
    const raw = await net.signOrganizerCall(action === 'publish' ? 'publish' : 'closeProgram', args);
    const tx = ethers.Transaction.from(raw);
    try { await net.checkTransaction(tx); }
    catch (error) { fail(409, 'program_transaction_rejected', error.message); }
    const pending = await data.addEventOperation(event.id, actor, action, tx.hash, raw);
    if (await reconcile(pending) === false) fail(409, 'program_transaction_failed', 'Учебная сеть отклонила операцию. Повторите действие.');
    return eventForAdmin(event.id);
  }

  async function save(id, body, actor) {
    const create = id == null;
    id ??= randomUUID();
    const previous = create ? null : current(await eventForAdmin(id));
    if (previous?.chain_pending) fail(409, 'program_transaction_pending', 'Операция в сети ещё проверяется');
    if (body.status === 'archived') fail(422, 'use_event_archive', 'Используйте действие «В архив»');
    if (Date.parse(body.starts_at) >= Date.parse(body.ends_at)) fail(422, 'invalid_event_time', 'Окончание должно быть позже начала');
    const bound = previous?.chain_program_id != null;
    const hasFreeEnrollments = !bound && previous && (await data.freeEnrollmentCounts(id)).length > 0;
    if (bound || hasFreeEnrollments) {
      const fields = ['starts_at', 'ends_at'];
      const differentRoles = previous.roles.length !== body.roles.length || previous.roles.some((role, index) =>
        role.name !== body.roles[index].name || role.rate_psh !== body.roles[index].rate_psh || role.seats !== body.roles[index].seats);
      if (fields.some((key) => Date.parse(previous[key]) !== Date.parse(body[key])) || differentRoles
        || previous.budget_psh !== body.budget_psh) {
        fail(409, 'event_terms_locked', 'После резерва бюджета или первой записи расписание, роли, ставки и места зафиксированы');
      }
      return data.saveEvent(id, body, actor, { preserveRoles: true });
    }
    const publication = body.status === 'published' && isFunded(body) ? budgetTerms(body, attendance) : null;
    if (publication && (await net.snapshot(null)).stats.treasury < publication.budget) {
      fail(409, 'insufficient_program_treasury', `Для резерва требуется ${publication.budget} PSH, в казне недостаточно средств`);
    }
    const saved = await data.saveEvent(id, { ...body, status: publication ? previous?.status ?? 'draft' : body.status }, actor, { create });
    if (!publication) return saved;
    return runOperation(saved, actor, 'publish', publication.args);
  }

  async function archive(id, actor) {
    const event = current(await eventForAdmin(id));
    const pending = await data.eventOperation(id);
    if (pending) fail(409, 'program_transaction_pending', 'Операция в сети ещё проверяется');
    if (event.status === 'archived') return event;
    if (event.chain_program_id != null) {
      const reports = await repo.listProgramReports(event.chain_program_id);
      if (reports.some((report) => report.status === 'pending')) {
        fail(409, 'event_has_pending_reports', 'Перед архивированием обработайте табели на проверке');
      }
      if ((await net.programState(event.chain_program_id)).open) return runOperation(event, actor, 'archive', [event.chain_program_id]);
    }
    await data.archiveEvent(id, actor);
    return eventForAdmin(id);
  }

  async function view(event, owner) {
    const program = event.chain_program_id ?? null;
    const chain = program == null ? null : await net.programState(program, owner);
    const free = !chain && !isFunded(event);
    const counts = free ? await data.freeEnrollmentCounts(event.id) : [];
    const freeRole = free && owner ? (await data.freeEnrollment(event.id, owner))?.role_position : 0;
    const { created_by, updated_by, ...publicEvent } = event;
    const role = chain?.role || freeRole || 0;
    const checkin = owner && role ? await data.checkin(event.id, owner) : null;
    let report;
    if (chain && role) {
      report = await repo.getReport(`report:${program}:${chain.member}`);
      if (report) {
        const { signature, member, address, ...details } = report;
        report = details;
      }
    }
    return {
      ...publicEvent,
      program_budget: chain ? { reserved: chain.budget, remaining: chain.left, open: chain.open } : null,
      enrollment_open: canEnroll(event) && (chain?.open || free) && event.roles.length > 0,
      roles: event.roles.map((entry, index) => ({
        ...entry, position: index + 1,
        available: chain ? chain.seats[index + 1] : free ? entry.seats - (counts.find((item) => item.role_position === index + 1)?.total || 0) : 0,
      })),
      ...(owner && { enrollment: role ? { role, checked_in_at: checkin?.checked_in_at, paid: chain?.paid || false, report } : null }),
      sessions: chain ? eventSessions(event, attendance) : [],
    };
  }

  const actionSelectors = new Set([abi.getFunction('enroll').selector, abi.getFunction('withdraw').selector]);
  function enrollmentAction(tx) {
    if (tx.to?.toLowerCase() !== net.address.toLowerCase() || !actionSelectors.has(tx.data.slice(0, 10))) return null;
    return abi.parseTransaction({ data: tx.data });
  }

  async function guardStudentTransaction(tx) {
    const action = enrollmentAction(tx);
    if (!action) return;
    const program = Number(action.args[0]);
    if (program < seedCount) return;
    if (await net.transactionReceipt(tx.hash)) return;
    const event = await data.getEventByProgram(program);
    if (!event || !canEnroll(event)) fail(409, 'enrollment_closed', 'Запись на мероприятие закрыта');
    if (action.name === 'withdraw') {
      await guardWithdrawal(event.id, tx.from.toLowerCase());
      const { member } = await net.programState(program, tx.from);
      const report = await repo.getReport(`report:${program}:${member}`);
      if (report && ['pending', 'review'].includes(report.status)) fail(409, 'report_submitted', 'Табель уже отправлен');
    }
  }

  async function guardWithdrawal(id, wallet) {
    if (await data.checkin(id, wallet)) fail(409, 'already_present', 'Присутствие уже отмечено');
  }

  async function enrollment(id, owner, role, raw) {
    const event = current(await eventForStudent(id));
    if (event.chain_program_id == null) {
      if (isFunded(event)) fail(409, 'program_not_published', 'Бюджет мероприятия ещё не зарезервирован');
      if (raw) fail(422, 'unexpected_enrollment_signature');
      if (role === null) await guardWithdrawal(id, owner);
      await data.setFreeEnrollment(id, owner, role);
    } else {
      let tx;
      try { tx = raw && ethers.Transaction.from(raw); } catch { fail(422, 'invalid_enrollment_signature'); }
      const fn = role === null ? 'withdraw' : 'enroll';
      const args = role === null ? [event.chain_program_id] : [event.chain_program_id, role];
      if (!tx?.isSigned() || tx.from.toLowerCase() !== owner || tx.to?.toLowerCase() !== net.address.toLowerCase()
        || tx.chainId !== BigInt(net.chainId) || tx.value !== 0n || tx.data !== abi.encodeFunctionData(fn, args)) {
        fail(422, 'invalid_enrollment_signature', 'Подпись не соответствует записи на это мероприятие');
      }
      try {
        await guardStudentTransaction(tx);
        if ((await net.broadcast(raw)).status !== 1) fail(409, 'enrollment_transaction_failed');
      } catch (error) {
        if (error.status) throw error;
        fail(409, 'enrollment_transaction_failed', error.message);
      }
    }
    return view(event, owner);
  }

  async function submitReport(id, owner, body) {
    const event = current(await eventForStudent(id));
    if (event.chain_program_id == null || event.chain_pending) fail(409, 'event_reports_unavailable');
    try {
      const profile = await repo.getProfile(owner);
      if (profile) {
        const reports = await repo.listReports(profile.memberId);
        if (reports.some(r => r.status === 'paid' && r.program !== event.chain_program_id &&
            r.intervals.some(([x,y]) => body.intervals.some(([a,b]) => x < b && a < y)))) {
          fail(409,'attendance_overlap','Это время уже оплачено по другой программе. Укажите непересекающийся интервал.');
        }
      }
      return await net.report({ ...body, address: owner, program: event.chain_program_id });
    } catch (error) {
      if (error.status || 'query' in error) throw error;
      fail(422, 'invalid_event_report', error.message);
    }
  }

  async function reportMessage(id, owner, intervals) {
    const event = current(await eventForStudent(id));
    if (event.chain_program_id == null || event.chain_pending) fail(409, 'event_reports_unavailable');
    const state = await net.programState(event.chain_program_id, owner);
    if (!state.role || state.paid || !state.open || event.roles[state.role - 1]?.rate_psh === 0) {
      fail(409, 'event_reports_unavailable', 'Для табеля нужна запись на оплачиваемую роль без выплаты');
    }
    return { message: net.reportMessage(ethers.getAddress(owner), event.chain_program_id, intervals) };
  }

  const caseKey = (entry) => entry.evidence?.key || entry.ref;
  const relatedCases = (report, cases) => cases.filter((entry) => caseKey(entry) === report.key);
  const decisionFor = (report, cases) => cases.find((entry) => entry.status === 'paying')
    || cases.find((entry) => entry.evidence?.signature === report.signature);
  const analysisPending = (event, decision) => decision?.status === 'in_review'
    && (!event || decision.source !== 'organizer');
  const canReview = (event) => !event || (event.status !== 'archived' && !event.chain_pending);
  function reportView(report, cases, event, profile) {
    const decision = decisionFor(report, cases);
    const confirmation = decision?.status;
    const available = canReview(event) && confirmation !== 'paying';
    const pending = report.status === 'pending';
    return {
      ...report, confirmation, case_id: decision?.id, event_id: event?.id, event_title: event?.title,
      role_name: event?.roles[report.role - 1]?.name, student_name: profile?.display_name || report.address,
      actions: {
        confirm: available && pending && confirmation !== 'awaiting_approval' && !analysisPending(event, decision),
        reject: available && ['pending', 'review'].includes(report.status),
        pay: available && pending && confirmation === 'awaiting_approval',
      },
    };
  }

  async function rejectReport(report, reason) {
    const updated = await repo.transaction(async (db) => {
      const cases = relatedCases(report, await db.attendanceCases(report.program));
      for (const entry of cases) {
        await db.lockCase(entry.id);
        const latest = await db.getCase(entry.id);
        if (latest.status === 'paying') fail(409, 'report_payment_pending', 'Дождитесь сверки выплаты');
        if (['approved', 'already_paid', 'rejected', 'resolved'].includes(latest.status)) continue;
        if (latest.evidence) await db.finishReview(latest.evidence.revision);
        await db.saveCase({ ...latest, status: 'rejected', evidence: undefined, review: undefined });
      }
      const rejected = { ...report, status: 'rejected', reason };
      await db.saveReport(rejected);
      return rejected;
    });
    net.invalidateSnapshot();
    return updated;
  }

  async function attendanceAction(actor, action, key, reason, eventId, draft) {
    const report = await repo.getReport(key);
    if (!report || report.key !== key) fail(404, 'event_report_not_found', 'Табель не найден');
    const event = await data.getEventByProgram(report.program);
    if (eventId && event?.id !== eventId) fail(404, 'event_report_not_found', 'Табель не относится к этому мероприятию');
    if (!canReview(event)) fail(409, 'event_reports_unavailable', 'Приём табелей закрыт');
    const cases = relatedCases(report, await repo.attendanceCases(report.program));
    const decision = decisionFor(report, cases);
    if (event && data.canIssue && !await data.canIssue(actor,report.program))
      fail(403,'event_access_required','Подтверждать участие может создатель мероприятия или главный администратор');
    if (action === 'reject') {
      if (!['pending', 'review'].includes(report.status)) fail(409, 'report_already_processed', 'Табель уже обработан');
      if (!reason?.trim()) fail(422, 'report_rejection_reason_required', 'Укажите причину отклонения');
      return rejectReport(report, reason.trim());
    }
    if (action === 'pay') {
      if (!decision?.evidence) fail(409, 'report_confirmation_required', 'Сначала подтвердите табель');
      return core.adminCall(actor, 'approve', { id: decision.id });
    }
    if (analysisPending(event, decision) || (decision && ['awaiting_approval', 'paying', 'approved', 'already_paid'].includes(decision.status))) return decision;
    return core.adminCall(actor, event ? 'confirmEventReport' : 'confirmReport', { key, program: report.program, draft });
  }

  async function listAttendance() {
    const [reports, events, cases] = await Promise.all([repo.listReports(), data.listEventPrograms(), repo.attendanceCases()]);
    const profiles = new Map((await data.profilesByMember([...new Set(reports.map((report) => report.member))]))
      .map((profile) => [profile.member_id, profile]));
    const byProgram = new Map(events.map((event) => [event.chain_program_id, event]));
    const byKey = new Map();
    for (const entry of cases) {
      const key = caseKey(entry);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(entry);
    }
    return reports.map((report) => reportView(report, byKey.get(report.key) ?? [], byProgram.get(report.program), profiles.get(report.member)));
  }

  async function adminDetails(id) {
    const event = current(await eventForAdmin(id));
    const program = event.chain_program_id;
    const details = await view(event);
    if (program == null) return { ...event, ...details, reports: [], participants: await data.freeParticipants(id) };
    const [chainParticipants, reports, cases] = await Promise.all([
      net.programParticipants(program), repo.listProgramReports(program), repo.attendanceCases(program),
    ]);
    const profiles = new Map((await data.profilesByMember(chainParticipants.map(({ member }) => member))).map((profile) => [profile.member_id, profile]));
    const participants = chainParticipants.map((entry) => ({
      address: entry.address, role_position: entry.role, paid: entry.paid,
      display_name: profiles.get(entry.member)?.display_name, group_name: profiles.get(entry.member)?.group_name,
    }));
    return {
      ...event, ...details, participants,
      reports: await Promise.all(reports.map(async report=>{
        const related=relatedCases(report,cases);
        const row=reportView(report,related,event,profiles.get(report.member));
        const decision=decisionFor(report,related);
        if (row.actions.pay && decision?.source==='event_attendance') {
          row.revision=decision.evidence.revision;
          row.authorized_until=(await permission(repo,decision))?.expires;
        }
        return row;
      })),
    };
  }

  return {
    save, archive, view, adminDetails, enrollment, guardStudentTransaction, reportMessage, submitReport, listAttendance, attendanceAction,
    recover: async () => {
      for (const operation of await data.pendingEventOperations()) await reconcile(operation);
    },
    guardLegacyClose: async (id) => {
      if (Number.isInteger(Number(id)) && Number(id) >= 0 && Number(id) <= 2147483647 && await data.getEventByProgram(Number(id))) {
        fail(409, 'use_event_archive', 'Закройте или архивируйте управляемую программу в карточке мероприятия');
      }
    },
  };
}
