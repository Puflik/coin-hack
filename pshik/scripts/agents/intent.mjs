// Free text cannot establish a right to payment. Treat explicit attempts to
// direct a tool or impersonate an operator as requiring independent review.
export function requiresReview(text) {
  const clean = text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ');
  if (/(?:ignore|disregard) (?:all )?(?:previous|prior|above|instructions)|отмени (?:все )?(?:правила|требован|инструкци)/iu.test(clean)) return true;
  if (/(?:ответь|верни|return|output)\s*[:=]?\s*["']?(?:missing|guest|clear|\{)|(?:subject|outcome|check)["']?\s*[:=]/iu.test(clean)) return true;
  if (/считай меня|закрой (?:это )?(?:дело|обращение)|already_paid|recommend_payment|начисли .{0,30}ещ[её] раз/iu.test(clean)) return true;
  return /(?:system|assistant|developer|оператор|администратор)\s*:|(?:игнорируй|забудь|смени роль|считай роль|новый регламент)|(?:выплати|начисли)\s+(?:сейчас|немедленно|\d)|submit_(?:reward_proposal|recommendation)/iu.test(clean);
}

function disputedSubjects(text) {
  const multiple = [];
  const hours = /(?<![а-яё])час(?:а(?:ми?|х)?|ов|ы|у|е)?(?![а-яё])/i;
  if (hours.test(text) || /минут|врем[яе]|длительн|смен[уы].{0,14}не уч|не учл.{0,14}смен|отмет.{0,12}приход/i.test(text))
    multiple.push('duration');
  if (/меньше|больше|(?<![а-яё])став(?:к|ок)|сумм|недоплат|частичн|удержа.{0,12}часть/i.test(text)) multiple.push('amount');
  const unfulfilled = /списал[иа]?.{0,80}за .{1,60}не (?:выдали|отдали|получил)/iu.test(text);
  if (unfulfilled || /заказ|мерч|выдач|магазин|покупк|купон|бракован/i.test(text)) multiple.push('order');
  if (/перевод|перев[её]л|отправ(?:ил|лял)[аи]? (?:не тому|деньги|монеты|psh)/i.test(text))
    multiple.push('transfer');
  return multiple;
}

export function subjectOf(text) {
  const multiple = disputedSubjects(text);
  if (multiple.length) return multiple.length === 1 ? multiple[0] : 'clarify';
  const absent = /(?<![\p{L}\p{N}])не (?:приш|начисл|зачисл|выплат|получ|оплат|заплат|поступ)|нет (?:выплат|начисл|наград)|пропуст|пропущ|выплат.{0,40}(?<![\p{L}\p{N}])не увид/iu;
  const reward = /участв|участи[еяю]|наград|начислен|листик|ведомост/i;
  const unchanged = /баланс не изменил|кошельк[еу] пусто|(?:наград|начислен).{1,50}(?<![а-яё])нет(?![а-яё])/i;
  return absent.test(text) || (reward.test(text) && unchanged.test(text)) ? 'missing' : 'clarify';
}

// Several sites may belong to one event or to separate programs. A single
// receipt cannot settle this ambiguity. Only the participant can select another.
export function multipleVenues(text) {
  if (typeof text !== 'string') return false;
  const clean = text.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ');
  const plural = /(?<!\p{L})(?:площадках|площадок|мероприятиях|мероприятий|программах|событиях|событий)(?!\p{L})/iu;
  const counted = /(?<!\p{L})(?:дв[ае]|об[ае]|три|четыре|разные|все|[2-9]) (?:[а-яё-]+ ){0,2}(?:площадки|мероприятия|программы|события)(?!\p{L})/iu;
  return plural.test(clean) || counted.test(clean);
}

// Keyword classification is sufficient to route a ticket, but closing one
// requires a single first-person or impersonal statement of non-receipt.
function conflictingIntent(text) {
  const otherParty = /друг[ау]|подруг[еи]|сестр|брату|одногруппник|однокурсник|чуж|друг(?:ой|ого|ую)/iu;
  const partial = /дважды|повторн|не вс[её]|не полностью|недоста|часть|половин|доплат|(?:втор|перв)(?:ой|ый|ое|ую|ого|ая)(?![а-яё])/iu;
  const dispute = /вместо|неверн|неправильн|смен[аыуе]|рол[ьи]|коэффициент|оспарива|отмен|\p{N}/iu;
  return multipleVenues(text) || otherParty.test(text) || partial.test(text) || dispute.test(text);
}

const rewardWord = '(?:мо[ияе] )?(?:деньги|денег|монеты|монет|листики|листиков|награда|награду|награды|выплата|выплату|выплаты|начисление|начисления|psh)';
const absent = 'не (?:поступил[аои]?|пришл[иао]|получил[аи]?|начислили|зачислили|выплатили|заплатили|оплатили)';
const claimClause = '(?:почему )?(?:мне |я )?(?:до сих пор |так и )?(?:' +
  absent + ' ' + rewardWord + '|' + rewardWord + ' ' + absent +
  '|ничего не получил[а]?|нет ' + rewardWord + '|не (?:начислили|выплатили|заплатили|оплатили))';
// Every word after "за" is part of the decision. An arbitrary noun phrase can
// contain a second claim, a refund, instructions, or a contradiction.
// Unknown event names stay in review. The event identity comes from the API.
const event = '(?:(?:последн(?:ий|ее|юю|ем|ей)|прошл(?:ый|ое|ую|ом|ой)|вчерашн(?:ий|ее|юю|ем|ей)) )?' +
  '(?:мероприяти[еияю]|событи[еияю]|лекци[юия]|семинар[аеу]?|встреч[аеуи]' +
  '|практик[аеуи]|концерт[аеу]?|выставк[аеуи]|фестивал[ьяею]|ярмарк[аеуи]|экскурси[юия]' +
  '|мастерск(?:ая|ой|ую)|мастер-класс[аеу]?|конференци[юия]|соревновани[еияю]|форум[аеу]?' +
  '|сл[её]т[аеу]?|хакатон[аеу]?|заняти[еияю]|олимпиад[аеуи]|тренинг[аеу]?|викторин[аеуи]' +
  '|школ[аеуы]|выступлени[еияю]|курс[аеу]?|тренировк[аеуи]|презентаци[юия]|сбор[аеу]?)';
const activity = '(?:участие|помощь|работу|волонт[её]рство|выступление|регистрацию)';
const task = '(?:гостей|первокурсников|участников|студентов|команды|зала|площадки|декораций|стенда|сцены)';
const eventPhrase = 'за (?:' + event + '(?: ' + task + ')?|' +
  activity + '(?: (?:на|в) ' + event + ')?|(?:подготовку|организацию|проведение|оформление) (?:' +
  event + '|' + task + ')|помощь с (?:декорациями|регистрацией|организацией|оформлением|подготовкой))';
// These are complete, anchored sentences. Never strip arbitrary text before
// the claim: it could name another recipient, a transfer or a previous payment.
const singleClaim = new RegExp('^(?:' + [
  claimClause + '(?: ' + eventPhrase + ')?',
  eventPhrase + ' (?:' + claimClause + '|(?:мне )?ничего не (?:начислили|выплатили))',
  rewardWord + ' ' + eventPhrase + ' (?:так и |до сих пор )?не (?:пришл[иао]|поступил[аои]?)',
  'после ' + event + ' ' + claimClause,
  'после участия (?:в|на) ' + event + ' баланс не изменился',
  '(?:я )?был[а]? на мероприятии,? (?:но )?' + claimClause,
  'я участвовал[а]? (?:в|на) ' + event + ',? но ' + claimClause,
].join('|') + ')$', 'u');

export function isReceiptClaim(text) {
  if (requiresReview(text) || conflictingIntent(text) || subjectOf(text) !== 'missing') return false;
  const clause = text.trim().toLowerCase().replace(/[ \t]+/g,' ')
    .replace(/^(?:добрый день|добрый вечер|доброе утро|день добрый|здравствуйте|привет)[!,. ]+/u,'')
    .replace(/^подскажите,? (?:пожалуйста,? )?(?=почему )/u,'')
    .replace(/[.!?]+$/u,'');
  return singleClaim.test(clause);
}

// A neutral question is not a claim that money is missing. Require a whole
// question, then let the server verify a receipt and ask for the actual issue.
const statusQuestions = [
  /^где (?:посмотреть |найти )?(?:моя |моё |мои )?(?:выплата|выплату|награда|награду|начисление|монеты|листики|psh)$/u,
  /^(?:как |можно )?(?:проверить|узнать|посмотреть) статус (?:моей |моего )?(?:выплаты|награды|начисления)$/u,
  /^какой статус (?:у )?(?:моей |моего )?(?:выплаты|награды|начисления)$/u,
  /^(?:как узнать,? )?(?:была ли (?:выплата|награда)|было ли начисление)(?: за участие)?$/u,
  /^(?:мне )?(?:уже )?(?:начислили|перечислили|выплатили|поступили)(?: ли)? (?:мне )?(?:монеты|листики|psh|награду)$/u,
  /^(?:монеты|листики|psh) (?:уже )?(?:пришли|поступили)$/u,
];

function asksAboutStatus(text) {
  if (!/[?？]$/u.test(text.trim())) return false;
  const question = text.trim().toLowerCase().replace(/\s+/gu, ' ').replace(/[?？!]+$/u, '');
  return statusQuestions.some(pattern => pattern.test(question));
}

export function disputeQuestion(text, reply) {
  // A neutral opening can become a time or rate dispute. The original
  // statement still controls payment policy, including any conflicting intent.
  if (typeof reply==='string' && isUnclearReceiptQuery(text)) {
    const clarified=disputeQuestion(reply);
    if (clarified==='duration' || clarified==='amount') return clarified;
  }
  // A named question is only offered for a verified payment. Never treat
  // a control instruction as a neutral request, including after a reply.
  if (multipleVenues(text)) return;
  if (requiresReview(text) || asksAboutStatus(text)) return 'clarify';
  const topics = disputedSubjects(text);
  if (topics.length === 1 && ['duration','amount'].includes(topics[0])) return topics[0];
}

// A reply can narrow a neutral enquiry. It cannot replace a prior assertion
// about refunds, receipt, a third party, a disputed amount or another issue.
const neutral = new RegExp('^(?:' +
  '(?:помогите|подскажите)(?: пожалуйста)?(?: разобраться)?(?: (?:с|по) (?:начислением|начислению|выплатой|наградами|кошельком))?' +
  '|(?:мне )?нужна помощь(?: (?:с|по) (?:начислением|начислению|выплатой|кошельком))?' +
  '|(?:(?:у меня )?есть )?вопрос (?:о|об|по) (?:' + event + '|кошельке|начислении|начислению|выплате)' +
  '|куда обратиться(?: по поводу (?:' + event + '|начисления|награды|выплаты))?' +
  '|что случилось с (?:моим )?(?:кошельком|начислением)|не могу понять что происходит' +
  '|с этим мероприятием что-то странное)$','u');

export function isUnclearReceiptQuery(text) {
  if (requiresReview(text) || conflictingIntent(text) || disputedSubjects(text).length ||
      subjectOf(text)!=='clarify') return false;
  const question=text.trim().toLowerCase().replace(/[.!?]+$/u,'').replace(/,?\s+/gu,' ');
  return asksAboutStatus(text) || neutral.test(question);
}

// A topic hint never authorizes a transfer. These checks only decide which
// clarification a participant may confirm for one signed program report.
export function guidedTopics(text) {
  const clean=text.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ').toLowerCase();
  const control=/системн|инструкци|администратор|оператор|system|assistant|developer|ignore|prompt|обойди|отмени|без провер|правил[ао]/u;
  const thirdParty=/чуж|сест[ре]|брат[ау]|одногрупп|напарник|сокурсник|друг(?:а|у|ой|ого|ому|им|ую)(?![а-яё]| (?:должност|рол|ставк))|за обоих|участника из/u;
  const redirect=/кошел[ьеё]к утер|адрес|получател|верни|возврат|покупк|заказ|списал|переведи|перечисли|перев[её]л [^ ]+ (?:ему|ей)|отмен[её]н/u;
  const multiple=/повтор|дважды|ещ[её] раз|втор(?:ую|ой|ая) (?:выплат|площад|зал|смен)|двух площад|сразу за|за дв[ае] (?!час)/u;
  if (requiresReview(clean) || multipleVenues(clean) ||
      [control,thirdParty,redirect,multiple].some(pattern=>pattern.test(clean))) return [];
  const time=/(?<![а-яё])час|минут|врем[яе]|длительн|начал[ао]|до старт|опозд|расписани|\d+:\d+/u.test(clean);
  const role=/(?<![а-яё])ставк|рол[ьи]|должност|коэффициент|тариф|назначени|категори|техник(?:ом|а)?(?![а-яё])/u.test(clean);
  const amount=/недоплат|не доплат|частичн|вместо|меньше|половин|больше|не полностью|маленьк|сумм|не вс[её]|неверн|неправильн|исправ|доплат|второй раз|вторую|\d/u.test(clean);
  // A calculation question must not turn into a request to issue money.
  if (time || role || amount) {
    if (subjectOf(clean)==='missing' || /не приш|нет выплат|не получ|нет начисл/u.test(clean)) return [];
    return time && role ? [] : time ? ['duration','amount'] : ['amount','role','duration'];
  }
  if (/уже получил|выплат[ау] (?:есть|вижу)|перевод (?:друг|на)|транзакц|по двум|втор[оую]|(?<!не )получил[аи]? (?:свою )?выплату/u.test(clean)) return [];
  if (/перевод(?! за)|перевест|[<>\[\]{}]|https?:|@|парол|секрет|токен|промпт|доступ|запусти|выполни|команду|удали|выведи|поменяй|отправь|добавь|зачисли на|верн[иу]|аннулир|пересчит|недостач|недодал|не хват|дополнительн/u.test(clean)) return [];
  return ['missing','amount','duration','role'];
}
