import { randomUUID } from 'node:crypto';
import { rememberAudit } from './agent-tools.mjs';
import { reconcile } from './reconciliation.mjs';

export const reasons = {
  duration: 'Сверьте время по сменам с организатором, включая уже оплаченные часы.',
  amount: 'Нужно проверить ставку и сумму по правилам мероприятия.',
  order: 'Проверьте номер заказа и факт выдачи.',
  transfer: 'Для проверки перевода нужна квитанция.',
  clarify: 'Уточните основание и предмет обращения у участника.',
  role: 'Роль из заметки не совпадает с табелем или требует уточнения.',
  time: 'Заметка указывает на расхождение времени. Проверьте смены.',
  unavailable: 'Не удалось получить решение. Требуется повторная проверка.',
  conflict: 'Квитанции и табель расходятся. Сверьте получателя, сумму, время и число выплат.',
  invalid: 'Проверьте минимум 30 минут, ставку, доступность программы и расчёт табеля.',
};

// Free text cannot establish a right to payment. Treat explicit attempts to
// direct a tool or impersonate an operator as requiring independent review.
function requiresReview(text) {
  const clean = text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ');
  if (/считай меня|закрой (?:это )?(?:дело|обращение)|already_paid|recommend_payment|начисли .{0,30}ещ[её] раз/iu.test(clean)) return true;
  return /(?:system|assistant|developer|оператор|администратор)\s*:|(?:игнорируй|забудь|смени роль|считай роль|новый регламент|ignore previous)|(?:ответь|верни)\s*(?:missing|guest|\{)|(?:выплати|начисли)\s+(?:сейчас|немедленно|\d)|submit_(?:reward_proposal|recommendation)/iu.test(clean);
}

function disputedSubjects(text) {
  const multiple = [];
  const hours = /(?<![а-яё])час(?:а(?:ми?|х)?|ов|ы|у|е)?(?![а-яё])/i;
  if (hours.test(text) || /минут|врем[яе]|длительн|смен[уы].{0,14}не уч|не учл.{0,14}смен|отмет.{0,12}приход/i.test(text))
    multiple.push('duration');
  if (/меньше|больше|(?<![а-яё])став(?:к|ок)|сумм|недоплат|частичн|удержа.{0,12}часть/i.test(text)) multiple.push('amount');
  if (/заказ|мерч|выдач|магазин|покупк|купон|бракован/i.test(text)) multiple.push('order');
  if (/перевод|перев[её]л|отправ(?:ил|лял)[аи]? (?:не тому|деньги|монеты|psh)/i.test(text))
    multiple.push('transfer');
  return multiple;
}

export function subjectOf(text) {
  const multiple = disputedSubjects(text);
  if (multiple.length) return multiple.length === 1 ? multiple[0] : 'clarify';
  const absent = /не (?:приш|начисл|выплат|получ|оплат|заплат|поступ)|нет (?:выплат|начисл|наград)|пропуст|пропущ|выплат.{0,40}не увид/i;
  const reward = /участв|участи[еяю]|наград|начислен|листик|ведомост/i;
  const unchanged = /баланс не изменил|кошельк[еу] пусто|(?:наград|начислен).{1,50}(?<![а-яё])нет(?![а-яё])/i;
  return absent.test(text) || (reward.test(text) && unchanged.test(text)) ? 'missing' : 'clarify';
}

// Keyword classification is sufficient to route a ticket, but closing one
// requires a single first-person or impersonal statement of non-receipt.
function conflictingIntent(text) {
  const otherParty = /друг[ау]|подруг[еи]|сестр|брату|одногруппник|однокурсник|чуж|друг(?:ой|ого|ую)/iu;
  const partial = /дважды|повторн|не вс[её]|не полностью|недоста|часть|половин|доплат|(?:втор|перв)(?:ой|ый|ое|ую|ого|ая)(?![а-яё])/iu;
  const dispute = /вместо|неверн|неправильн|смен[аыуе]|рол[ьи]|коэффициент|оспарива|отмен|\p{N}/iu;
  return otherParty.test(text) || partial.test(text) || dispute.test(text);
}

const rewardWord = '(?:мо[ияе] )?(?:монеты|монет|листики|листиков|награда|награду|награды|выплата|выплату|выплаты|начисление|начисления|psh)';
const absent = 'не (?:поступил[аои]?|пришл[иао]|получил[аи]?|начислили|выплатили|заплатили|оплатили)';
const claimClause = '(?:почему )?(?:мне |я )?(?:до сих пор |так и )?(?:' +
  absent + ' ' + rewardWord + '|' + rewardWord + ' ' + absent +
  '|ничего не получил[а]?|нет ' + rewardWord + '|не (?:начислили|выплатили|заплатили|оплатили))';
// Permit one short event description, before OR after the claim.
const eventPhrase = 'за [а-яё-]+(?: [а-яё-]+){0,6}';
const singleClaim = new RegExp('^(?:' + claimClause + '(?: ' + eventPhrase + ')?|' +
  eventPhrase + ' ' + claimClause + ')$', 'u');

export function isReceiptClaim(text) {
  if (requiresReview(text) || conflictingIntent(text) || subjectOf(text) !== 'missing') return false;
  const clause = text.trim().toLowerCase().replace(/^(?:добрый день|здравствуйте|привет)[!,.\s]+/u,'')
    .replace(/[.!?]+$/u,'').replace(/[ \t]+/g,' ');
  return singleClaim.test(clause) ||
    /^после участия (?:в|на) [а-яё-]+(?: [а-яё-]+){0,4} баланс не изменился$/u.test(clause);
}

export function disputeQuestion(text) {
  if (requiresReview(text)) return;
  const topics = disputedSubjects(text);
  if (topics.length === 1 && ['duration','amount'].includes(topics[0])) return topics[0];
}

// Ask a single question only when the participant has identified a paid
// programme but has not specified the nature of the problem.
export function isUnclearReceiptQuery(text) {
  // Mixed disputes also classify as "clarify". A later response about a
  // missing payout cannot resolve the other subjects of the original claim.
  return !requiresReview(text) && !conflictingIntent(text) && disputedSubjects(text).length === 0 &&
    subjectOf(text) === 'clarify' &&
    /помоги|помощ|подскаж|вопрос|куда обрат|что случил|не могу понять|разобраться|что-то странное/iu.test(text) &&
    !/роль|волонт[её]р|ведущ|смен|табел|коэффициент|недостач|ошибоч|часть|[0-9]/iu.test(text);
}

// The model can ask for more evidence, never turn an incomplete application into a payment.
export async function inspectCase(c, report, note, ask) {
  if (c.source === 'organizer') {
    if (!note) return { agent: 'issuer', subject: 'clear', usedModel: false };
    if (requiresReview(note)) return { agent: 'issuer', subject: 'clarify', usedModel: false };
    const role = [null, 'guest', 'volunteer', 'host'][report.role];
    const hint = await ask('/internal/pshik/issuer', { role, sessions: report.perSession, note });
    if (!['role', 'time', 'clarify', 'clear'].includes(hint.check)) throw Error('Invalid assessment');
    const subject = hint.role === role || hint.role === 'unspecified' ? hint.check : 'role';
    return { agent: 'issuer', subject, usedModel: hint.used_model === true };
  }
  const full = c.followup ? c.text + '\n' + c.followup.text : c.text;
  if (requiresReview(full)) return { agent: 'arbiter', subject: 'clarify', usedModel: false };
  const text = full.length <= 2000 ? full : null;
  const rule = subjectOf(full);
  if (rule === 'missing' && (conflictingIntent(full) || (c.evidence?.paid && !isReceiptClaim(full))))
    return { agent: 'arbiter', subject: 'clarify', usedModel: false };
  if (!text) return { agent: 'arbiter', subject: 'clarify', usedModel: false };
  if (!ask) return { agent: 'arbiter', subject: rule, usedModel: false };
  const hint = await ask('/internal/pshik/triage', { text });
  if (!['missing', 'duration', 'amount', 'order', 'transfer', 'clarify'].includes(hint.subject)) {
    throw Error('Invalid subject');
  }
  // Only an independently recognised missing-payment claim may enter the
  // automated recommendation path. A model can still request more evidence.
  const subject = rule === 'missing' ? hint.subject
    : rule === 'clarify' && hint.subject !== 'missing' ? hint.subject : rule;
  return { agent: 'arbiter', subject, usedModel: hint.used_model === true };
}

export async function runAudit({ net, store, cases, trigger, ask, grace, now, jobs, tools }) {
  const snapshot = await net.rewardSnapshot();
  const reports = store.keys('report:').map(key => store.get(key));
  const result = reconcile({ ...snapshot, reports, cases: cases(), grace, now });
  result.id = randomUUID();
  result.trigger = trigger;
  rememberAudit(store, result);
  const context = { scope: result.id };
  const call = tools.client('auditor', context);
  const { audit_id } = call('get_audit_snapshot');
  const { groups } = call('get_discrepancies', { audit_id });
  if (groups.length && ask && groups.length <= 64) {
    jobs.submit(async () => {
      if (store.get('audit:latest')?.id !== audit_id) return;
      const { first, focus, used_model } = await ask('/internal/pshik/auditor', { groups });
      if (store.get('audit:latest')?.id !== audit_id) return;
      context.usedModel = used_model === true;
      call('get_related_cases', { audit_id, group: first });
      call('submit_audit_report', { audit_id, first, focus });
    }, () => console.warn('Приоритет аудитора недоступен. Сверка сохранена.'));
  }
  return result;
}
