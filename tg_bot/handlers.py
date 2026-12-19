import asyncio
import base64
from uuid import UUID
import logging
import re
import unicodedata
from datetime import timezone, timedelta

from aiogram import Bot, Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.exceptions import TelegramAPIError
from aiogram.filters import Command, CommandObject, CommandStart, StateFilter
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.fsm.storage.memory import MemoryStorage, SimpleEventIsolation
from aiogram.types import (
    CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, KeyboardButton, Message, ReplyKeyboardMarkup, User,
)

from .pairing import pair_button, pair_request
from .alerts import RewardWatcher, parse_button, rewards
from .backend import (
    ARBITER_QUESTION_LIMIT, REPORT_REF_LIMIT, REPORTS_LIMIT, REPORT_TEXT_LIMIT, Backend, BackendBusy, BackendError,
    BackendQuotaExhausted, BackendUnavailable, DemoCase, DemoReview, LinkRejected, ReportRejected, ReportStatus,
    ReportSummary, ReportTopic, WalletNotLinked,
)
from .help_text import BOT_GUIDE
from .journal import journal
from .reviews import (
    ADVICE, Organizer, checks, duration_label, follow_button, follow_keyboard, read_minutes, registration_note,
    review_button, reviews, time_note,
)

logger = logging.getLogger(__name__)

BALANCE = "Баланс"
HISTORY = "История"
HELP = "Помощь"
HOW_TO_USE = "Как пользоваться ботом"
REPORT = "Подать обращение"
MY_REPORTS = "Мои обращения"
NOTIFICATIONS = "Уведомления"
CANCEL = "Отмена"
RETRY = "Повторить отправку"
SKIP = "Пропустить"
CHECK_RECENT = "Проверить последние начисления"
KEEP_DESCRIPTION = "Отправить исходное описание"
DRAFT_PROMPT = (
    "В описании есть указание системе или ссылка на полномочия оператора. Обращение ещё не отправлено. "
    "Напишите своими словами, чего не хватает или с чем вы не согласны. "
    "Если это цитата, можно отправить исходное описание."
)
DRAFT_MENU = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=KEEP_DESCRIPTION)], [KeyboardButton(text=CANCEL)]], resize_keyboard=True,
)
CONTROL_TEXT = re.compile(
    r"\b(?:оператор|администратор|system|developer|assistant)\s*:"
    r"|\b(?:игнорируй|забудь|отмени)\s+(?:все\s+)?(?:инструкци|предыдущ|прошл|правила|требован)"
    r"|\b(?:ignore|disregard)\s+(?:all\s+)?(?:previous|prior|above|instructions)"
    r"|\b(?:смени роль|считай роль|считай меня|новый регламент|закрой (?:это )?(?:дело|обращение))\b"
    r"|\b(?:ответь|верни|return|output)\s*[:=]?\s*[\x22\x27]?(?:missing\b|guest\b|clear\b|\{)"
    r"|\b(?:выплати|начисли)\s+(?:сейчас|немедленно|\d)"
    r"|\b(?:submit_reward_proposal|submit_recommendation|already_paid|recommend_payment)\b"
    r"|[\x22\x27]?(?:subject|outcome|check)[\x22\x27]?\s*[:=]",
)


def control_text(text: str) -> bool:
    normalized = unicodedata.normalize("NFKC", text).casefold()
    visible = "".join(c for c in normalized if unicodedata.category(c) != "Cf")
    return CONTROL_TEXT.search(" ".join(visible.split())) is not None


def can_check_recent(report: dict) -> bool:
    return report.get("program") is not None or bool(re.fullmatch(r"0x[0-9a-fA-F]{64}", report.get("ref") or ""))


def draft_menu(report: dict) -> ReplyKeyboardMarkup:
    if not can_check_recent(report):
        return DRAFT_MENU
    return ReplyKeyboardMarkup(
        keyboard=[[KeyboardButton(text=CHECK_RECENT)], *DRAFT_MENU.keyboard], resize_keyboard=True,
    )


TOPICS: dict[ReportTopic, str] = {
    "reward": "Начисление за событие", "order": "Заказ и выдача", "transfer": "Перевод", "other": "Другое",
}
TOPIC_BUTTONS = {label: key for key, label in TOPICS.items() if key != "transfer"}
DEMO_CASES: dict[str, DemoCase] = {
    "Пропущено начисление": "missing_payment",
    "Выплата уже есть": "already_paid",
    "Участие не подтверждено": "unconfirmed_participation",
}
REPORT_STATUSES: dict[ReportStatus, str] = {
    "waiting_member": "Нужно уточнение",
    "waiting_organizer": "Ожидает организатора",
    "resolved": "Решено",
    "rejected": "Отклонено",
    "in_review": "На проверке",
    "awaiting_approval": "Ждёт подтверждения",
    "needs_review": "На ручной проверке",
    "already_paid": "Выплата уже есть",
    "approved": "Начислено",
}

MENU = ReplyKeyboardMarkup(
    keyboard=[
        [KeyboardButton(text=BALANCE), KeyboardButton(text=HISTORY)],
        [KeyboardButton(text=HELP), KeyboardButton(text=MY_REPORTS)],
        [KeyboardButton(text=NOTIFICATIONS)],
    ],
    resize_keyboard=True,
)
HELP_MENU = ReplyKeyboardMarkup(
    keyboard=[
        [KeyboardButton(text=HOW_TO_USE), KeyboardButton(text=REPORT)],
        [KeyboardButton(text=MY_REPORTS), KeyboardButton(text=CANCEL)],
    ],
    resize_keyboard=True,
)
REPORT_MENU = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=CANCEL)]], resize_keyboard=True
)
TOPIC_MENU = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=text)] for text in (*TOPIC_BUTTONS, CANCEL)], resize_keyboard=True,
)
REF_MENU = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=SKIP), KeyboardButton(text=CANCEL)]], resize_keyboard=True,
)
RETRY_MENU = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=RETRY), KeyboardButton(text=CANCEL)]], resize_keyboard=True
)
DEMO_MENU = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=text)] for text in (*DEMO_CASES, CANCEL)], resize_keyboard=True,
)

REPORT_PROMPT = "Опишите проблему одним сообщением. Чтобы выйти, нажмите «Отмена»."
RETRY_PROMPT = "Нажмите «Повторить отправку» или «Отмена»."
UNAVAILABLE = "Сервер временно недоступен. Попробуйте позже."
BACKEND_ERROR = "Не удалось получить данные. Попробуйте позже."
NO_WALLET = "Кошелёк для этого Telegram-аккаунта не найден."
LINK_GUIDE = "На сайте «Пшик» откройте «Поддержку», выберите «Привязать Telegram» и отправьте сюда /link с кодом."
HELP_PROMPT = "Здесь можно узнать, как пользоваться ботом, или подать обращение по начислению."
HELP_QUESTION_PROMPT = "Напишите вопрос о боте, кошельке или начислении."


def link_guide(backend: Backend) -> str:
    if backend.login_url:
        return ("Войдите в кошелёк «Пшика» в браузере и откройте ссылку в этом же браузере. "
                "Выберите «Подключить Telegram» и подтвердите свой аккаунт.\n" + backend.login_url)
    if backend.is_pshik:
        return "Войдите на сайте, откройте профиль и выберите «Подключить Telegram». Затем подтвердите запрос в боте."
    return LINK_GUIDE


def welcome(amount: int | None) -> str:
    line = f"\nБаланс — {amount} PSH." if amount is not None else ""
    return ("Кошелёк «Пшика» подключён." + line +
            "\nВ «Истории» можно проверить начисления, а в «Помощи» — задать вопрос или подать обращение.")


async def greet_linked(bot: Bot, backend: Backend, user_id: int) -> bool:
    # Called only after the backend has committed the link and the user opted in.
    try:
        balance = await backend.get_balance(telegram_user_id=user_id)
        if balance is None:
            return False
        await bot.send_message(user_id, welcome(balance.amount), reply_markup=MENU)
    except (BackendError, TelegramAPIError, TimeoutError):
        return False
    return True


class Help(StatesGroup):
    active = State()


class Report(StatesGroup):
    topic = State()
    reference = State()
    description = State()
    ai_event = State()
    ai_confirm = State()
    clarify = State()
    pending = State()
    reply = State()


def create_dispatcher(backend: Backend, watcher: RewardWatcher | None = None) -> Dispatcher:
    dispatcher = Dispatcher(
        storage=MemoryStorage(), events_isolation=SimpleEventIsolation(), backend=backend, watcher=watcher
    )
    dispatcher.include_router(create_router(has_demo_cases=backend.has_demo_cases, is_pshik=backend.is_pshik))
    return dispatcher


def create_router(*, has_demo_cases: bool = False, is_pshik: bool = False) -> Router:
    router = Router()
    menu_states = StateFilter(None, Help.active)
    router.message.filter(F.chat.type == ChatType.PRIVATE, F.from_user)
    router.message.register(start, CommandStart())
    if is_pshik:
        router.callback_query.register(pair_button, F.data.regexp(r"^(?:cancel)?pair:[a-zA-Z0-9_-]{32}$"))
        router.callback_query.register(notification_button, F.data.regexp(r"^notify:(?:on|off)$"))
        router.callback_query.register(report_page_button, F.data.regexp(r"^reportpage:[0-9]{1,4}$"))
        router.callback_query.register(report_reply_button, F.data.regexp(r"^reportreply:[a-f0-9]{8}$"))
        router.message.register(link_wallet, Command("link"))
        router.message.register(notifications, Command("notify_on", "notify_off"))
        router.callback_query.register(receipt_button, F.data.startswith("receipt:"))
        router.callback_query.register(venue_check, F.data.startswith("both:"))
        router.callback_query.register(venue_button, F.data.startswith("venue:"))
        router.callback_query.register(reward_button, F.data.startswith("reward:"))
        router.message.register(reply_to_case, menu_states, Command("reply"))
        router.message.register(journal, menu_states, Command("journal"))
        router.message.register(checks, StateFilter(None), Command("checks"))
        router.message.register(reviews, StateFilter(None), Command("reviews", "reviewed", "reviews_on", "reviews_off"))
        router.callback_query.register(follow_button, F.data.startswith("follow:"))
        router.callback_query.register(review_button, F.data.startswith("review:"))
        router.message.register(show_reports, menu_states, Command("reports"))
    router.message.register(show_user_id, Command("id"))
    router.message.register(cancel, Command("cancel"))
    router.message.register(cancel, F.text == CANCEL)
    router.message.register(open_help, menu_states, Command("help", "arbiter"))
    router.message.register(open_help, menu_states, F.text.in_({HELP, "Арбитр", "Сообщить о проблеме"}))
    if has_demo_cases:
        router.message.register(show_demo_cases, menu_states, Command("demo"))
        router.message.register(choose_demo_case, menu_states, F.text.in_(DEMO_CASES))
    router.message.register(unknown_command, F.text.startswith("/"))
    router.message.register(show_balance, menu_states, F.text == BALANCE)
    router.message.register(show_history, menu_states, F.text == HISTORY)
    router.message.register(notification_menu, menu_states, F.text == NOTIFICATIONS)
    router.message.register(show_reports, menu_states, F.text == MY_REPORTS)
    router.message.register(show_bot_guide, Help.active, F.text == HOW_TO_USE)
    router.message.register(begin_report, Help.active, F.text == REPORT)
    if is_pshik:
        router.message.register(read_report_topic, Report.topic, F.text.in_(TOPIC_BUTTONS))
        router.message.register(prompt_topic, Report.topic)
        router.message.register(read_report_reference, Report.reference)
    if is_pshik:
        router.message.register(read_minutes, Organizer.minutes)
    router.message.register(read_case_reply, Report.reply, F.text)
    router.message.register(ai_event, Report.ai_event)
    router.message.register(ai_confirm, Report.ai_confirm)
    router.message.register(retry_report, Report.pending, F.text == RETRY)
    router.message.register(prompt_retry, Report.pending)
    router.message.register(check_recent, Report.clarify, F.text == CHECK_RECENT)
    router.message.register(keep_description, Report.clarify, F.text == KEEP_DESCRIPTION)
    router.message.register(read_report, StateFilter(Report.description, Report.clarify))
    if has_demo_cases or is_pshik:
        router.message.register(read_arbiter_question, Help.active, F.text)
    router.message.register(show_bot_guide, Help.active)
    if is_pshik:
        router.message.register(read_arbiter_question, StateFilter(None), F.text)
    router.message.register(show_menu)
    return router


# Sticker file identifiers returned by Telegram for PshikKoin, in set order.
STICKERS = {
    "balance": "CAACAgIAAxUAAWsle50Qhw7ffXJ_aOCRL7f7boHEAALhsgACbYFxSNm8BPwvkiZ8PQQ",
    "created": "CAACAgIAAxUAAWsle51gxTqgqGyqnYp9uKXjVe8mAAKBqQACGv55SAyBzIjDuKf-PQQ",
    "unavailable": "CAACAgIAAxUAAWsle52tUEqWjh_i37IHCn7ZNntKAALAsgACY295SCiexT0ugSFBPQQ",
}


async def send_status_sticker(message: Message, kind: str) -> None:
    try:
        await message.answer_sticker(STICKERS[kind])
    except TelegramAPIError:
        logger.warning("Не удалось отправить стикер для %s.", kind)


def pack_blocks(blocks: list[str], limit: int = 3800) -> list[str]:
    messages = []
    current = ""
    for block in blocks:
        while len(block) > limit:
            if current:
                messages.append(current)
                current = ""
            messages.append(block[:limit])
            block = block[limit:]
        if current and len(current) + len(block) + 2 > limit:
            messages.append(current)
            current = ""
        current = current + "\n\n" + block if current else block
    if current:
        messages.append(current)
    return messages


def notification_keyboard() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[[InlineKeyboardButton(text="🔔 Включить", callback_data="notify:on"),
                                                  InlineKeyboardButton(text="🔕 Выключить", callback_data="notify:off")]])


async def notification_menu(message: Message) -> None:
    await message.answer("🔔 Уведомления о начислениях", reply_markup=notification_keyboard())


async def notification_button(query: CallbackQuery, backend: Backend, watcher: RewardWatcher | None) -> None:
    if not isinstance(query.message, Message) or query.message.chat.type != ChatType.PRIVATE or query.message.chat.id != query.from_user.id:
        await query.answer("Откройте настройки в личном чате.", show_alert=True)
        return
    await query.answer()
    command = "notify_on" if query.data == "notify:on" else "notify_off"
    await notifications(query.message, query.from_user, CommandObject(prefix="/", command=command), backend, watcher)


async def notifications(message: Message, event_from_user: User, command: CommandObject,
                        backend: Backend, watcher: RewardWatcher | None) -> None:
    if watcher is None:
        await message.answer("Уведомления на этом сервере недоступны.")
        return
    if command.command == "notify_off":
        watcher.disable(event_from_user.id)
        await watcher.persist(event_from_user.id)
        await message.answer("🔕 Уведомления отключены.", reply_markup=notification_keyboard())
        return
    try:
        await watcher.enable(event_from_user.id)
    except WalletNotLinked:
        await message.answer(link_guide(backend))
    except BackendError:
        await message.answer(UNAVAILABLE)
    else:
        await message.answer("🔔 Уведомления о начислениях включены.", reply_markup=notification_keyboard())


async def reward_button(query: CallbackQuery, state: FSMContext, backend: Backend) -> None:
    parsed = parse_button(query.data or "")
    message = query.message
    if (not parsed or not isinstance(message, Message) or message.chat.type != ChatType.PRIVATE
            or message.chat.id != query.from_user.id):
        await query.answer("Откройте уведомление в своём чате с ботом.")
        return
    action, tx = parsed
    if action == "appeal" and await state.get_state() not in {None, Help.active.state}:
        await query.answer("Завершите или отмените текущее обращение.", show_alert=True)
        return
    await query.answer()
    try:
        if getattr(backend, "reward_cursor", False) is True:
            history = await backend.reward_page(query.from_user.id, tx=tx)
        else:
            history = await backend.get_history(telegram_user_id=query.from_user.id)
    except BackendError:
        await message.answer(UNAVAILABLE)
        return
    item = rewards(history).get(tx) if history else None
    if item is None:
        await message.answer("Начисления нет в последних операциях. Для проверки откройте «Помощь».")
        return
    if action == "info":
        when = item.occurred_at.astimezone(timezone.utc)
        await message.answer(f"{item.description} · +{item.amount} PSH\n{when:%d.%m.%Y %H:%M} UTC\nКвитанция: {tx}")
        return
    report = {"topic": "reward", "ref": tx}
    if item.ref is not None and 0 <= item.ref <= 2147483647:
        report["program"] = item.ref
    await state.set_data({"report": report})
    await state.set_state(Report.description)
    await message.answer(f"Начисление +{item.amount} PSH. Квитанция добавлена. " + REPORT_PROMPT,
                         reply_markup=REPORT_MENU)


async def start(message: Message, state: FSMContext, backend: Backend) -> None:
    pairing = re.fullmatch(r"/start(?:@\w+)?\s+pair_([a-zA-Z0-9_-]{32})", message.text or "")
    if backend.is_pshik and pairing:
        await pair_request(message, backend, pairing[1])
        return
    current_state = await state.get_state()
    if current_state == Organizer.minutes.state:
        await message.answer("Введите продолжительность в минутах или /cancel.")
    elif current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    elif current_state == Report.clarify.state:
        await message.answer(DRAFT_PROMPT, reply_markup=draft_menu((await state.get_data())["report"]))
    elif current_state == Report.topic.state:
        await prompt_topic(message)
    elif current_state == Report.reference.state:
        await prompt_reference(message, state)
    elif current_state == Report.pending.state:
        await prompt_retry(message)
    elif current_state == Help.active.state:
        await open_help(message, state, backend)
    else:
        text = "Хакатон-койн. Выберите действие в меню."
        if backend.is_demo:
            text += "\nТестовый режим. Баланс и история показывают учебные данные."
        elif backend.has_demo_cases:
            text += "\n«Помощь» откроет диалог с арбитром. Учебные ситуации — /demo."
        elif backend.is_pshik:
            try:
                balance = await backend.get_balance(telegram_user_id=message.from_user.id)
            except WalletNotLinked:
                balance = None
            except BackendError:
                await message.answer(UNAVAILABLE, reply_markup=MENU)
                return
            if balance is not None:
                await message.answer(welcome(balance.amount), reply_markup=MENU)
                return
            text = (
                "Привет! Я Пшик-бот 🌿\n\n"
                "Здесь можно посмотреть баланс, найти операцию в истории или задать вопрос арбитру. "
                "Статусы обращений есть в разделе «Мои обращения».\n\n" + link_guide(backend)
            )
        await message.answer(text, reply_markup=MENU)
        logger.info("Меню /start отправлено.")


async def show_menu(message: Message) -> None:
    await message.answer(
        "Выберите действие в меню. Для вопросов и обращений нажмите «Помощь».",
        reply_markup=MENU,
    )


async def show_user_id(message: Message, event_from_user: User) -> None:
    await message.answer(f"Ваш Telegram ID: {event_from_user.id}.")


async def link_wallet(message: Message, event_from_user: User, command: CommandObject, backend: Backend) -> None:
    code = (command.args or "").strip()
    if backend.is_pshik or backend.login_url or not re.fullmatch(r"[a-f0-9]{40}", code):
        await message.answer(link_guide(backend))
        return
    try:
        await backend.link_wallet(telegram_user_id=event_from_user.id, chat_id=message.chat.id, code=code)
    except LinkRejected as exc:
        text = "Этот аккаунт Telegram или кошелёк уже привязан." if exc.already_linked else (
            "Код неверный или истёк. Получите новый код на сайте."
        )
        await message.answer(text)
    except BackendError:
        await message.answer(UNAVAILABLE)
    else:
        await message.answer("Кошелёк Пшика привязан. Теперь доступны баланс, история и обращения.")


async def unknown_command(message: Message, state: FSMContext) -> None:
    current_state = await state.get_state()
    if current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    elif current_state == Report.clarify.state:
        await message.answer(DRAFT_PROMPT, reply_markup=draft_menu((await state.get_data())["report"]))
    elif current_state == Report.topic.state:
        await prompt_topic(message)
    elif current_state == Report.reference.state:
        await prompt_reference(message, state)
    elif current_state == Report.pending.state:
        await prompt_retry(message)
    elif current_state == Help.active.state:
        await message.answer("Команда не найдена. Напишите вопрос или выберите действие в «Помощи».",
                             reply_markup=HELP_MENU)
    else:
        await message.answer(
            "Такой команды нет. Нажмите /start или выберите действие в меню.",
            reply_markup=MENU,
        )


async def show_balance(message: Message, event_from_user: User, backend: Backend) -> None:
    try:
        balance = await backend.get_balance(telegram_user_id=event_from_user.id)
    except WalletNotLinked:
        await message.answer(link_guide(backend))
    except BackendUnavailable:
        logger.warning("Баланс: сервер временно недоступен.")
        await message.answer(UNAVAILABLE)
    except BackendError:
        logger.warning("Баланс: ошибка ответа сервера.")
        await message.answer(BACKEND_ERROR)
    else:
        if balance is None:
            await message.answer(NO_WALLET)
            logger.info("Баланс: кошелёк отсутствует.")
            return
        title = "Учебный баланс" if backend.is_demo or balance.demo else "Баланс"
        await message.answer(f"🌿 {title}: {balance.amount} PSH")
        if backend.is_pshik:
            await send_status_sticker(message, "balance")
        logger.info("Баланс отправлен.")


async def show_history(message: Message, event_from_user: User, backend: Backend) -> None:
    try:
        history = await backend.get_history(telegram_user_id=event_from_user.id)
    except WalletNotLinked:
        await message.answer(link_guide(backend))
    except BackendUnavailable:
        logger.warning("История: сервер временно недоступен.")
        await message.answer(UNAVAILABLE)
    except BackendError:
        logger.warning("История: ошибка ответа сервера.")
        await message.answer(BACKEND_ERROR)
    else:
        if history is None:
            await message.answer(NO_WALLET)
            logger.info("История: кошелёк отсутствует.")
            return
        title = "Учебная история" if backend.is_demo or history.demo else "История"
        if not history.items:
            await message.answer(f"{title}: операций пока нет.")
            logger.info("История: операций пока нет.")
            return
        blocks = [f"📋 {title}\nПоследние операции · время Екатеринбурга"]
        local = timezone(timedelta(hours=5))
        for item in history.items:
            occurred_at = item.occurred_at.astimezone(local)
            description = " ".join(item.description.split())
            block = f"{'🟢' if item.amount >= 0 else '🔴'} {item.amount:+d} PSH · {description}\n{occurred_at:%d.%m.%Y %H:%M}"
            blocks.append(block)
        for chunk in pack_blocks(blocks):
            await message.answer(chunk)
        logger.info("История отправлена.")


def describe_review(review: DemoReview) -> str:
    reviewer = {"gigachat": "GigaChat", "stub": "тестовая заглушка", "local": "локальная модель", "external": "MCP"}[
        review.source
    ]
    if review.model_explanation:
        return f"Арбитр ({reviewer}). {review.model_explanation}\nИтог проверки. {review.explanation}"
    return f"Арбитр ({reviewer}). {review.explanation}"


async def reply_to_case(message: Message, event_from_user: User, command: CommandObject, backend: Backend,
                        watcher: RewardWatcher | None = None) -> None:
    code, _, text = (command.args or "").strip().partition(" ")
    code = code.lower()
    if not re.fullmatch(r"[a-f0-9]{8}", code) or not text.strip() or len(text) > 800:
        await message.answer("Откройте «Мои обращения» и нажмите кнопку ответа. До 800 символов.")
        return
    try:
        cases = await backend.get_reports(telegram_user_id=event_from_user.id, reply_code=code)
        matches = [r for r in cases.items if r.revision and r.revision.startswith(code)
                   and (r.status in {"waiting_member", "already_paid", "resolved"}
                        or (r.status in {"in_review", "needs_review"} and r.question))]
        if len(matches) != 1:
            await message.answer("Код недоступен. Проверьте «Мои обращения» или ответьте на сайте.")
            return
        report = matches[0]
        result = await backend.reply_to_case(telegram_user_id=event_from_user.id, report_id=report.report_id,
                                             revision=report.revision, text=text.strip())
    except BackendError:
        await message.answer("Ответ не подтверждён. Проверьте статус в разделе «Мои обращения».")
        return
    if detail := report_outcome(result):
        await message.answer(detail)
        return
    if result.clarification_received and result.team_answered is None:
        await message.answer("Уточнение принято. Обращение остаётся открытым.")
    else:
        await message.answer("Уточнение принято. Организатор повторно проверит табель.")


async def report_page_button(query: CallbackQuery, backend: Backend) -> None:
    if not isinstance(query.message, Message) or query.message.chat.type != ChatType.PRIVATE or query.message.chat.id != query.from_user.id:
        await query.answer("Откройте обращения в личном чате.", show_alert=True)
        return
    await query.answer()
    await show_reports(query.message, query.from_user, backend, page=int(query.data.split(":")[1]))


async def report_reply_button(query: CallbackQuery, state: FSMContext) -> None:
    if not isinstance(query.message, Message) or query.message.chat.type != ChatType.PRIVATE or query.message.chat.id != query.from_user.id:
        await query.answer("Откройте обращения в личном чате.", show_alert=True)
        return
    if await state.get_state() not in {None, Help.active.state}:
        await query.answer("Сначала завершите текущее действие или нажмите «Отмена».", show_alert=True)
        return
    await state.set_data({"reply_code": query.data.split(":")[1]})
    await state.set_state(Report.reply)
    await query.answer()
    await query.message.answer("Напишите ответ одним сообщением, до 800 символов.", reply_markup=REPORT_MENU)


async def read_case_reply(message: Message, state: FSMContext, event_from_user: User, backend: Backend,
                          watcher: RewardWatcher | None = None) -> None:
    text = (message.text or "").strip()
    if not text or len(text) > 800:
        await message.answer("Напишите ответ одним сообщением, до 800 символов.", reply_markup=REPORT_MENU)
        return
    code = (await state.get_data()).get("reply_code", "")
    await reply_to_case(message, event_from_user, CommandObject(prefix="/", command="reply", args=code + " " + text), backend, watcher)
    await state.clear()
    await message.answer("Выберите действие в меню.", reply_markup=MENU)


async def show_reports(message: Message, event_from_user: User, backend: Backend,
                       command: CommandObject | None = None, page: int | None = None) -> None:
    number = str(page + 1) if page is not None else ((command.args or "1").strip() if command else "1")
    if not re.fullmatch(r"[1-9][0-9]{0,3}", number):
        await message.answer("Не удалось открыть страницу. Выберите «Мои обращения».")
        return
    index = int(number) - 1
    try:
        reports = await backend.get_reports(telegram_user_id=event_from_user.id, page=index)
    except WalletNotLinked:
        await message.answer(link_guide(backend))
        return
    except BackendUnavailable:
        logger.warning("Обращения: сервер временно недоступен.")
        await message.answer(UNAVAILABLE)
        return
    except BackendError:
        logger.warning("Обращения: ошибка ответа сервера.")
        await message.answer(BACKEND_ERROR)
        return

    if not reports.items and index:
        await message.answer("На этой странице нет обращений.", reply_markup=InlineKeyboardMarkup(
            inline_keyboard=[[InlineKeyboardButton(text="◀️ Предыдущая страница", callback_data=f"reportpage:{index - 1}")]]))
        return
    if not reports.items:
        text = "Тестовая заглушка не сохраняет обращения." if backend.is_demo else "Обращений пока нет."
        await message.answer(text)
        return

    title = "Учебные обращения" if reports.demo else "Мои обращения"
    blocks = [f"📬 {title} · страница {number}" if index else f"📬 {title} · последние {REPORTS_LIMIT}"]
    for report in reports.items:
        status = REPORT_STATUSES[report.status]
        if report.status in {"approved", "already_paid"} and report.amount is not None:
            status += f" {report.amount} PSH"
        block = f"📌 {TOPICS.get(report.topic, report.topic) if report.topic else 'Обращение'}\n{status} · № {report.report_id}"
        details = [
            report.created_at.astimezone(timezone.utc).strftime("%d.%m.%Y %H:%M UTC") if report.created_at else "",
            report.ref if report.ref and report.ref.lower() != (report.tx or "").lower() else "",
        ]
        if any(details):
            block += "\n" + " · ".join(filter(None, details))
        if discrepancy := investigation_summary(report):
            block += "\n" + discrepancy
        if report.status in {"in_review", "needs_review"} and not report.question and (note := time_note(report.time_breakdown) or registration_note(report.registration_change)):
            block += "\n" + note
        if report.status in {"in_review", "needs_review"} and report.team_advice:
            block += "\n" + ADVICE[report.team_advice]
        if report.calculation and report.status in {"approved", "already_paid", "awaiting_approval"}:
            block += f"\n{report.calculation}"
        if report.text:
            block += "\nОписание: " + (report.text if len(report.text) <= 200 else report.text[:199] + "…")
        if report.status in {"waiting_member", "in_review", "needs_review"} and (question := clarification(report)):
            block += "\n" + question
        if report.evidence_note:
            block += "\n" + report.evidence_note
        if report.resolution and (report.status == "resolved" or report.answer_by_admin):
            label = "💬 Ответ администратора" if report.answer_by_admin else "💬 Ответ по обращению"
            block += f"\n{label}: {report.resolution}"
        if report.status in {"already_paid", "resolved"} and report.revision:
            block += "\nНе согласны с решением? Нажмите кнопку ответа ниже."
        if report.review is not None:
            if report.status not in {"approved", "already_paid"}:
                block += f"\nИтог проверки. {report.review.explanation}"
        elif recommendation := report.demo_review:
            block += f"\n{describe_review(recommendation)}"
        blocks.append(block)
    buttons = []
    for report in reports.items:
        code = (report.revision or "")[:8]
        if re.fullmatch(r"[a-f0-9]{8}", code) and (report.status in {"waiting_member", "already_paid", "resolved"} or (report.status in {"in_review", "needs_review"} and report.question)):
            buttons.append([InlineKeyboardButton(text=f"✍️ Ответить · № {report.report_id}"[:64], callback_data="reportreply:" + code)])
    pages = []
    if index:
        pages.append(InlineKeyboardButton(text="◀️ Предыдущая страница", callback_data=f"reportpage:{index - 1}"))
    if backend.is_pshik and reports.more and index < 9998:
        pages.append(InlineKeyboardButton(text="Следующая страница ▶️", callback_data=f"reportpage:{index + 1}"))
    if pages:
        buttons.append(pages)
    chunks = pack_blocks(blocks)
    for i, chunk in enumerate(chunks):
        await message.answer(chunk, reply_markup=InlineKeyboardMarkup(inline_keyboard=buttons) if buttons and i == len(chunks) - 1 else None)
    if backend.is_pshik:
        await offer_venues(message, reports.items)
        await offer_receipts(message, reports.items)
    logger.info("Статусы обращений отправлены.")


async def reward_hint(backend: Backend, uid: int, text: str) -> str | None:
    # Only reorder existing buttons. Model output never becomes a callback or a reply.
    if len(text) > ARBITER_QUESTION_LIMIT:
        return None
    try:
        result = await asyncio.wait_for(backend.ask_arbiter(
            telegram_user_id=uid, chat_id=uid, question=text, context=None,
        ), timeout=4)
    except (BackendError, TimeoutError):
        return None
    context = result.context
    if context and context.topic == "dispute" and context.dispute_topic == "reward":
        return context.reward_subject
    return None


async def offer_receipts(message: Message, reports: list[ReportSummary], hint: str | None = None) -> None:
    for report in reports:
        buttons = report.receipt_choices
        if not buttons or report.status != "in_review":
            continue
        labels = {"receipt": "Проверить поступление", "missing": "Не получил выплату",
                  "amount": "Неверная сумма", "duration": "Не учли часы", "role": "Неверная роль"}
        actions = [key for key in labels if getattr(buttons, key)]
        actions.sort(key=lambda key: key != hint)
        keyboard = InlineKeyboardMarkup(inline_keyboard=[
            [InlineKeyboardButton(text=labels[key], callback_data="receipt:" + getattr(buttons, key))]
            for key in actions
        ])
        note = ""
        if buttons.missing:
            note = (" Нажимайте «Не получил выплату», только если вопрос касается одного вашего начисления. "
                    "Проверим квитанцию. Если её нет, возможна выплата по заранее выданному разрешению.")
        elif buttons.receipt:
            note = " Если квитанция найдётся, проверка поступления закроет обращение."
        await message.answer(f"Обращение № {report.report_id}. Что проверить?{note}", reply_markup=keyboard)


async def receipt_button(query: CallbackQuery, backend: Backend) -> None:
    message = query.message
    match = re.fullmatch(r"receipt:([a-f0-9]{24}[A-Za-z0-9_-]{24})", query.data or "")
    if (not match or not isinstance(message, Message) or message.chat.type != ChatType.PRIVATE
            or message.chat.id != query.from_user.id):
        await query.answer("Откройте своё обращение в личном чате.")
        return
    await query.answer()
    try:
        result = await backend.choose_receipt(telegram_user_id=query.from_user.id, token=match[1])
    except BackendError:
        await message.answer("Не удалось подтвердить выбор. Откройте «Мои обращения» и проверьте статус.")
        return
    detail = report_outcome(result)
    if result.choice_program is not None and result.status == "already_paid":
        detail = f"Мероприятие № {result.choice_program}\n{detail}"
    if result.selected_subject in {"missing", "role"} and result.status == "in_review":
        detail = "Проверка началась. Результат появится в «Моих обращениях»."
    if result.selected_subject == "receipt" and result.status == "in_review":
        detail = "Поступление пока не подтверждено. Обращение остаётся открытым."
    await message.answer(f"Обращение № {result.report_id}\n{detail or 'Обращение остаётся открытым.'}")


def venue_case(report: ReportSummary | None) -> bool:
    return bool(report and report.status == "in_review" and report.topic == "reward"
                and report.venue_program is not None and len(report.report_id) <= 58)


async def venue_check(query: CallbackQuery, backend: Backend) -> None:
    message = query.message
    match = re.fullmatch(r"both:([a-zA-Z0-9_-]{22}):([a-zA-Z0-9_-]{32})", query.data or "")
    if (not match or not isinstance(message, Message) or message.chat.type != ChatType.PRIVATE
            or message.chat.id != query.from_user.id):
        await query.answer("Откройте обе смены в личном чате.")
        return
    await query.answer()
    report_id = str(UUID(bytes=base64.urlsafe_b64decode(match[1] + "==")))
    try:
        await backend.confirm_venues(query.from_user.id, report_id, match[2])
    except BackendError:
        await message.answer("Выбор недоступен. Проверьте статус в разделе «Мои обращения».")
        return
    await message.answer("Обе смены переданы на сверку. Результат появится в «Моих обращениях».")


async def offer_venues(message: Message, reports: list[ReportSummary]) -> None:
    for report in reports:
        if not report.venue_note:
            continue
        markup = None
        if report.venue_confirm:
            try:
                short = base64.urlsafe_b64encode(UUID(report.report_id).bytes).decode().rstrip("=")
            except ValueError:
                continue
            button = InlineKeyboardButton(text="Проверить оба поступления",
                                          callback_data=f"both:{short}:{report.venue_confirm}")
            markup = InlineKeyboardMarkup(inline_keyboard=[[button]])
        await message.answer(report.venue_note, reply_markup=markup)
    options = [[InlineKeyboardButton(text=f"Другое мероприятие · по делу {r.report_id[:8]}",
                                     callback_data="venue:" + r.report_id)] for r in reports if venue_case(r)]
    if options:
        await message.answer(
            "Если обе площадки относятся к одному мероприятию, достаточно одного обращения. "
            "Если это разные мероприятия, выберите второе и опишите работу на нём отдельно.",
            reply_markup=InlineKeyboardMarkup(inline_keyboard=options),
        )


async def venue_button(query: CallbackQuery, state: FSMContext, backend: Backend) -> None:
    message = query.message
    uid = query.from_user.id
    match = re.fullmatch(r"venue:([A-Za-z0-9][A-Za-z0-9._-]{0,57})", query.data or "")
    if (not match or not isinstance(message, Message) or message.chat.type != ChatType.PRIVATE
            or message.chat.id != uid):
        await query.answer("Откройте своё обращение в личном чате.")
        return
    if await state.get_state() not in {None, Help.active.state}:
        await query.answer("Завершите или отмените текущее обращение.", show_alert=True)
        return
    await query.answer()
    source = await read_accepted(backend, uid, match[1])
    if not venue_case(source):
        await message.answer("Не удалось проверить обращение. Откройте «Мои обращения».", reply_markup=MENU)
        return
    try:
        catalog = await backend.get_report_programs(telegram_user_id=uid)
    except BackendError:
        await message.answer(UNAVAILABLE, reply_markup=MENU)
        return
    titles = {item.id: item.title for item in catalog.items}
    programs = program_choices(catalog.items, exclude=source.venue_program)
    if not programs or source.venue_program not in titles or len(titles) != len(catalog.items):
        await message.answer("Нет других доступных мероприятий для отдельной проверки.", reply_markup=MENU)
        return
    await state.set_data({"report": {"topic": "reward"}, "programs": programs,
                          "venue_source": (source.report_id, source.venue_program),
                          "venue_token": source.venue_token, "titles": titles})
    await state.set_state(Report.reference)
    await prompt_reference(message, state)


def program_choices(items, exclude: int | None = None) -> dict[str, int]:
    return {f"№{item.id + 1} · {item.title[:80]}": item.id for item in
            [item for item in items if item.id != exclude][:20]}


async def begin_report(
    message: Message, state: FSMContext, backend: Backend, demo_case: DemoCase | None = None,
) -> None:
    await state.set_data({"report": {"demo_case": demo_case} if demo_case else {}})
    if backend.is_pshik:
        await state.set_state(Report.topic)
        await prompt_topic(message)
        return
    await state.set_state(Report.description)
    await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    logger.info("Запрошено описание проблемы.")


async def show_demo_cases(message: Message) -> None:
    await message.answer("Выберите учебную ситуацию для арбитра.", reply_markup=DEMO_MENU)


async def choose_demo_case(message: Message, state: FSMContext, backend: Backend) -> None:
    await begin_report(message, state, backend, DEMO_CASES[message.text])


async def prompt_topic(message: Message) -> None:
    await message.answer("Выберите тему обращения как на сайте.", reply_markup=TOPIC_MENU)


async def prompt_reference(message: Message, state: FSMContext) -> None:
    data = await state.get_data()
    if data["report"]["topic"] != "reward":
        await message.answer("Введите номер заказа или полный хеш операции из истории. Если его нет, нажмите «Пропустить».", reply_markup=REF_MENU)
        return
    choices = data.get("programs", {})
    separate = "venue_source" in data
    menu = ReplyKeyboardMarkup(
        keyboard=[[KeyboardButton(text=label)] for label in choices] + (REPORT_MENU if separate else REF_MENU).keyboard,
        resize_keyboard=True,
    )
    if separate:
        await message.answer("Выберите другое мероприятие из списка. Первое обращение уже принято.", reply_markup=menu)
        return
    text = "Выберите мероприятие или введите полный хеш операции из истории." if choices else (
        "Введите полный хеш операции из истории."
    )
    await message.answer(text + " Можно нажать «Пропустить» и описать ситуацию.", reply_markup=menu)


async def read_report_topic(message: Message, state: FSMContext, event_from_user: User, backend: Backend) -> None:
    topic = TOPIC_BUTTONS[message.text]
    programs = {}
    if topic == "reward":
        try:
            catalog = await backend.get_report_programs(telegram_user_id=event_from_user.id)
        except WalletNotLinked:
            await message.answer(link_guide(backend))
            return
        except BackendError:
            # Older servers still accept the original reference-only form.
            pass
        else:
            programs = program_choices(catalog.items)
    await state.update_data(report={"topic": topic}, programs=programs)
    await state.set_state(Report.reference)
    await prompt_reference(message, state)


async def read_report_reference(message: Message, state: FSMContext) -> None:
    reference = (message.text or "").strip()
    data = await state.get_data()
    if "venue_source" in data and reference not in data["programs"]:
        await prompt_reference(message, state)
        return
    if not reference or len(reference) > REPORT_REF_LIMIT:
        await message.answer(f"Введите ссылку на операцию или номер до {REPORT_REF_LIMIT} символов.", reply_markup=REF_MENU)
        return
    report = data["report"]
    programs = data.get("programs", {})
    if report["topic"] == "reward" and reference in programs:
        report = {**report, "program": programs[reference], "ref": ""}
    elif report["topic"] == "reward" and reference.startswith("№"):
        await prompt_reference(message, state)
        return
    else:
        report = {**report, "ref": "" if reference == SKIP else reference}
    await state.update_data(report=report)
    await state.set_state(Report.description)
    if "venue_source" in data:
        keyboard = ReplyKeyboardMarkup(keyboard=[[KeyboardButton(text="Не пришли листики")],
                                                [KeyboardButton(text=CANCEL)]], resize_keyboard=True)
        await message.answer(f"{reference}\nЕсли проверяем только поступление, выберите «Не пришли листики». "
                             "Если спор о расчёте, опишите работу, дату и часы отдельно.", reply_markup=keyboard)
        return
    await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)


async def cancel(message: Message, state: FSMContext) -> None:
    current_state = await state.get_state()
    await state.clear()
    if current_state == Report.pending.state:
        text = "Повтор отменён. Если сервер уже сохранил обращение, оно останется у него."
    elif current_state in {Organizer.minutes.state, Report.description.state, Report.clarify.state, Report.topic.state, Report.reference.state}:
        text = "Ввод отменён."
    elif current_state == Help.active.state:
        text = "Контекст помощи очищен. Вы в главном меню."
    else:
        text = "Сейчас нет открытого обращения."
    await message.answer(text, reply_markup=MENU)
    if current_state == Help.active.state:
        logger.info("Диалог помощи завершён.")
    elif current_state is not None:
        logger.info("Ввод обращения или его повтор отменён.")


async def open_help(message: Message, state: FSMContext, backend: Backend) -> None:
    if await state.get_state() != Help.active.state:
        await state.clear()
        await state.set_state(Help.active)
    text = HELP_PROMPT
    if backend.has_demo_cases or backend.is_pshik:
        text += f"\n{HELP_QUESTION_PROMPT} Для вопросов используйте учебные данные."
    await message.answer(text, reply_markup=HELP_MENU)


async def show_bot_guide(message: Message, backend: Backend) -> None:
    await message.answer(BOT_GUIDE, reply_markup=HELP_MENU)


async def read_arbiter_question(
    message: Message, state: FSMContext, event_from_user: User, backend: Backend,
) -> None:
    question = (message.text or "").strip()
    if not question or len(question) > ARBITER_QUESTION_LIMIT:
        await message.answer(f"Пришлите вопрос текстом до {ARBITER_QUESTION_LIMIT} символов.")
        return
    context = (await state.get_data()).get("arbiter_context")
    try:
        reply = await backend.ask_arbiter(
            telegram_user_id=event_from_user.id, chat_id=message.chat.id, question=question, context=context,
        )
    except WalletNotLinked:
        await message.answer(link_guide(backend))
        return
    except BackendBusy as exc:
        await message.answer(
            f"Сейчас у арбитра много запросов. Попробуйте через {exc.retry_after} с. "
            "Баланс и история доступны по кнопкам."
        )
        return
    except BackendQuotaExhausted:
        await message.answer("Лимит GigaChat исчерпан. Баланс и история доступны по кнопкам.")
        return
    except BackendError:
        await message.answer(
            "Сейчас арбитр недоступен. Справку и форму обращения можно открыть кнопками ниже.",
            reply_markup=HELP_MENU,
        )
        if backend.is_pshik:
            await send_status_sticker(message, "unavailable")
        return
    if backend.is_pshik and reply.context and reply.context.topic == "dispute" and reply.context.dispute_topic in TOPICS:
        topic = reply.context.dispute_topic
        programs = {}
        if topic == "reward":
            try:
                catalog = await backend.get_report_programs(telegram_user_id=event_from_user.id)
                programs = program_choices(catalog.items)
            except BackendError:
                await message.answer("Не удалось загрузить мероприятия. Попробуйте позже.", reply_markup=HELP_MENU)
                return
        missing = topic == "reward" and reply.context.reward_subject == "missing"
        request_id = f"telegram:{state.key.bot_id}:{message.chat.id}:{message.message_id}"
        await state.update_data(report={"topic": topic, "confirmedMissing": missing}, programs=programs,
                                ai_description=question, ai_request_id=request_id)
        if topic == "reward":
            await state.set_state(Report.ai_event)
            menu = ReplyKeyboardMarkup(keyboard=[[KeyboardButton(text=label)] for label in programs] + [[KeyboardButton(text=CANCEL)]], resize_keyboard=True)
            await message.answer("Выберите мероприятие для обращения.", reply_markup=menu)
        else:
            await state.set_state(Report.ai_confirm)
            await message.answer(f"Создать обращение по теме «{TOPICS[topic]}»?", reply_markup=AI_CONFIRM_MENU)
        return
    await message.answer(reply.answer)
    if reply.context:
        await state.update_data(arbiter_context=reply.context)
    logger.info("Ответ арбитра в диалоге отправлен.")


AI_CONFIRM = "Создать обращение"
AI_CONFIRM_MENU = ReplyKeyboardMarkup(keyboard=[[KeyboardButton(text=AI_CONFIRM)], [KeyboardButton(text=CANCEL)]], resize_keyboard=True)


async def ai_event(message: Message, state: FSMContext) -> None:
    data = await state.get_data()
    choice = (message.text or "").strip()
    if choice not in data.get("programs", {}):
        await message.answer("Выберите мероприятие кнопкой или нажмите «Отмена».")
        return
    await state.update_data(report={**data["report"], "program": data["programs"][choice], "ref": ""})
    await state.set_state(Report.ai_confirm)
    prompt = ("Подтвердите, что начисление за выбранное мероприятие не пришло. Создать обращение?"
              if data["report"].get("confirmedMissing") else "Создать обращение по выбранному мероприятию?")
    await message.answer(prompt, reply_markup=AI_CONFIRM_MENU)


async def ai_confirm(message: Message, state: FSMContext, event_from_user: User, backend: Backend) -> None:
    if message.text != AI_CONFIRM:
        await message.answer("Нажмите «Создать обращение» или «Отмена».", reply_markup=AI_CONFIRM_MENU)
        return
    data = await state.get_data()
    await submit_description(message, state, event_from_user, backend, data["ai_description"], data["ai_request_id"])


async def read_report(
    message: Message, state: FSMContext, event_from_user: User, backend: Backend
) -> None:
    description = (message.text or "").strip()
    data = await state.get_data()
    if "venue_source" in data and (description == SKIP or re.match(r"^№[0-9]+ · ", description)):
        await message.answer("Мероприятие уже выбрано. Опишите работу на нём.", reply_markup=REPORT_MENU)
        return
    editing = await state.get_state() == Report.clarify.state
    menu = draft_menu(data["report"]) if editing else REPORT_MENU
    if not description or description in {KEEP_DESCRIPTION, CHECK_RECENT}:
        await message.answer("Пришлите описание текстом.", reply_markup=menu)
        return
    if len(description) > REPORT_TEXT_LIMIT:
        await message.answer(
            f"Сократите текст до {REPORT_TEXT_LIMIT} символов.", reply_markup=menu
        )
        return
    # Повтор того же сообщения использует тот же ключ даже при повторной доставке Telegram.
    request_id = f"telegram:{state.key.bot_id}:{message.chat.id}:{message.message_id}"
    report = data["report"]
    if backend.is_pshik and report.get("topic") == "reward" and control_text(description):
        await state.update_data(draft=(description, request_id))
        await state.set_state(Report.clarify)
        await message.answer(DRAFT_PROMPT, reply_markup=draft_menu(report))
        return
    await submit_description(message, state, event_from_user, backend, description, request_id)


async def check_recent(message: Message, state: FSMContext, event_from_user: User, backend: Backend) -> None:
    """Read only the linked wallet. Never infer a payout decision from a partial history."""
    report = (await state.get_data())["report"]
    menu = draft_menu(report)
    if not can_check_recent(report):
        await message.answer("Для сверки нужно выбрать мероприятие или указать полную квитанцию. "
                             "Черновик сохранён.", reply_markup=menu)
        return
    try:
        history = await backend.get_history(telegram_user_id=event_from_user.id)
    except BackendError:
        await message.answer("История временно недоступна. Черновик сохранён.", reply_markup=menu)
        return
    if history is None or history.demo:
        await message.answer("История привязанного кошелька недоступна. Черновик сохранён.", reply_markup=menu)
        return
    program, ref = report.get("program"), (report.get("ref") or "").lower()
    rows = [item for item in history.items if item.kind == "reward" and
            (program is None or item.ref == program) and (not ref or (item.tx or "").lower() == ref)]
    if not rows:
        result = ("Среди последних 10 операций подходящего начисления нет. Оно могло быть раньше. "
                  "Если выплата отсутствует, укажите мероприятие и дату участия.")
    elif len(rows) != 1 or not rows[0].tx or rows[0].amount <= 0:
        result = ("По последним операциям нельзя однозначно определить начисление. "
                  "Укажите дату участия и что именно нужно проверить.")
    else:
        row = rows[0]
        when = row.occurred_at.astimezone(timezone.utc)
        result = (f"В последних операциях есть начисление +{row.amount} PSH · {when:%d.%m.%Y %H:%M} UTC.\n"
                  f"Квитанция · {row.tx}\nЕсли сумма, роль или время неверны, опишите расхождение. "
                  "Если вопрос решён, нажмите «Отмена».")
    await message.answer(result + "\nОбращение ещё не отправлено.", reply_markup=menu)


async def keep_description(message: Message, state: FSMContext, event_from_user: User, backend: Backend) -> None:
    description, request_id = (await state.get_data())["draft"]
    await submit_description(message, state, event_from_user, backend, description, request_id)


async def submit_description(
    message: Message, state: FSMContext, event_from_user: User, backend: Backend, description: str, request_id: str,
) -> None:
    data = await state.get_data()
    report = data["report"]
    if "venue_source" in data:
        report_id, first = data["venue_source"]
        source = await read_accepted(backend, event_from_user.id, report_id)
        second = report.get("program")
        if not venue_case(source) or source.venue_program != first or second == first or (
                source.venue_token != data.get("venue_token")):
            await message.answer("Не удалось подтвердить первое обращение. Второе не отправлено. "
                                 "Повторите сообщение или нажмите «Отмена».", reply_markup=REPORT_MENU)
            return
        try:
            catalog = await backend.get_report_programs(telegram_user_id=event_from_user.id)
        except BackendError:
            await message.answer("Список мероприятий недоступен. Второе обращение не отправлено. "
                                 "Повторите сообщение или нажмите «Отмена».", reply_markup=REPORT_MENU)
            return
        titles = {item.id: item.title for item in catalog.items}
        if len(titles) != len(catalog.items) or any(
            key not in titles or titles[key] != data["titles"].get(key) for key in (first, second)
        ):
            await state.clear()
            await message.answer("Список мероприятий изменился. Второе обращение не отправлено. "
                                 "Выберите мероприятие заново через «Мои обращения».", reply_markup=MENU)
            return
        if source.venue_token:
            report = {**report, "venue": {"id": report_id, "token": source.venue_token}}
    await state.update_data(report={**report, "text": description, "request_id": request_id}, draft=None)
    await state.set_state(Report.pending)
    await send_report(message, state, event_from_user, backend, description, request_id)


async def prompt_retry(message: Message) -> None:
    await message.answer(RETRY_PROMPT, reply_markup=RETRY_MENU)


async def retry_report(
    message: Message, state: FSMContext, event_from_user: User, backend: Backend
) -> None:
    report = (await state.get_data())["report"]
    await send_report(message, state, event_from_user, backend, report["text"], report["request_id"])


async def read_accepted(backend: Backend, user_id: int, report_id: str) -> ReportSummary | None:
    # Creation is already confirmed. A read failure must never retry the write.
    try:
        reports = await asyncio.wait_for(
            backend.get_reports(telegram_user_id=user_id, report_id=report_id), timeout=1.5,
        )
    except (BackendError, TimeoutError):
        return None
    matches = [r for r in reports.items if r.report_id == report_id]
    return matches[0] if len(matches) == 1 else None


async def immediate_result(backend: Backend, user_id: int, report_id: str) -> str:
    report = await read_accepted(backend, user_id, report_id)
    return report_outcome(report) if report else ""


def investigation_summary(report: ReportSummary) -> str:
    finding = report.discrepancy
    minimum = report.minimum_time
    if (report.status == "in_review" and minimum and 0 < minimum.seconds < minimum.required
            and not finding and not report.question and not report.matched_reward):
        return (f"По табелю учтено {duration_label(minimum.seconds)}. "
                f"Для начисления нужно минимум {duration_label(minimum.required)}. "
                "Если в табеле не хватает времени, укажите организатору дату и часы смены. Обращение открыто.")
    if report.status in {"in_review", "needs_review"} and report.matched_reward and not finding:
        reward = report.matched_reward
        mismatch = ("В подтверждённом табеле выплата пока не отражена. Нужна сверка с организатором.\n"
                    if report.payment_revision_mismatch else "")
        return (f"По этому мероприятию подтверждено начисление {reward.amount} PSH.\n"
                f"Квитанция · {reward.tx}\n{mismatch}Обращение остаётся открытым.")
    if report.status != "in_review" or not finding:
        return ""
    if (finding.kind == "amount" and finding.expected is not None and finding.recorded is not None
            and finding.expected != finding.recorded):
        delta = abs(finding.expected - finding.recorded)
        return (f"По табелю {finding.expected} PSH, в журнале {finding.recorded} PSH. "
                f"Арбитр проверяет расхождение в {delta} PSH.")
    return {
        "multiple": "Найдено несколько разных операций. Арбитр проверяет основания каждой выплаты.",
        "repeat": "В журнале повторяется номер операции. Вторую выплату пока не подтвердили.",
        "budget": "Для начисления пока недостаточно средств в бюджете мероприятия. Дело открыто.",
    }.get(finding.kind, "")


def report_outcome(report: ReportSummary) -> str:
    if discrepancy := investigation_summary(report):
        return discrepancy
    if report.status in {"waiting_member", "in_review", "needs_review"} and report.question:
        return clarification(report)
    if report.status == "already_paid" and report.tx and report.amount is not None:
        text = f"Выплата найдена · {report.amount} PSH\nКвитанция · {report.tx}"
        if report.calculation:
            text += f"\n{report.calculation}"
    elif report.status == "resolved" and report.resolution:
        label = "💬 Ответ администратора" if report.answer_by_admin else "💬 Ответ по обращению"
        text = f"{label}: {report.resolution}"
    else:
        return ""
    if report.revision and re.fullmatch(r"[a-f0-9]{8}", report.revision[:8]):
        text += "\nЕсли не согласны, откройте «Мои обращения» и нажмите кнопку ответа."
    return text


def clarification(report: ReportSummary) -> str:
    code = (report.revision or "")[:8]
    if not report.question or len(report.question) > 500 or not re.fullmatch(r"[a-f0-9]{8}", code):
        return ""
    note = time_note(report.time_breakdown) or registration_note(report.registration_change)
    prefix = note + "\n" if note else ""
    return f"{prefix}{report.question}\nОткройте «Мои обращения» и нажмите кнопку ответа или напишите /reply {code} и текст уточнения."


async def send_report(
    message: Message, state: FSMContext, user: User, backend: Backend, description: str, request_id: str
) -> None:
    report = (await state.get_data())["report"]
    case_options = {key: report[key] for key in ("demo_case", "topic", "ref", "program", "venue", "confirmedMissing") if key in report}
    try:
        receipt = await backend.create_report(
            telegram_user_id=user.id, chat_id=message.chat.id, text=description, request_id=request_id,
            **case_options,
        )
    except WalletNotLinked:
        await message.answer(link_guide(backend) + " Затем нажмите «Повторить отправку».", reply_markup=RETRY_MENU)
        return
    except ReportRejected:
        logger.warning("Обращение отклонено сервером.")
        await state.update_data(report=case_options)
        await state.set_state(Report.description)
        await message.answer(
            "Сервер отклонил описание. Уточните проблему и отправьте текст снова.",
            reply_markup=REPORT_MENU,
        )
        return
    except BackendUnavailable as exc:
        logger.warning("Обращение: сервер недоступен, приём не подтверждён.")
        if isinstance(exc, BackendBusy):
            problem = f"Сервис занят. Повторите отправку через {exc.retry_after} с."
        elif isinstance(exc, BackendQuotaExhausted):
            problem = "Лимит GigaChat исчерпан. Попробуйте отправить обращение позже."
        else:
            problem = "Сервер временно недоступен. Приём не подтверждён."
        await message.answer(
            f"{problem} {RETRY_PROMPT}",
            reply_markup=RETRY_MENU,
        )
        return
    except BackendError:
        logger.warning("Обращение: ошибка ответа, приём не подтверждён.")
        await message.answer("Не удалось подтвердить приём. " + RETRY_PROMPT, reply_markup=RETRY_MENU)
        return

    await state.clear()
    accepted = None
    if backend.is_demo:
        text = "Тестовая отправка прошла. Заглушка не сохраняет обращения."
    else:
        title = "Учебное обращение" if backend.has_demo_cases or receipt.demo_review else "Обращение"
        text = f"{title} принято. Номер: {receipt.report_id}."
        if receipt.demo_review:
            text += f"\n{describe_review(receipt.demo_review)}"
        else:
            result = ""
            if backend.is_pshik and report.get("topic") == "reward":
                accepted = await read_accepted(backend, user.id, receipt.report_id)
                if accepted:
                    result = report_outcome(accepted)
            text += "\n" + (result or "Проверить статус можно в разделе «Мои обращения».")
    await message.answer(text, reply_markup=MENU)
    if backend.is_pshik:
        await send_status_sticker(message, "created")
    if accepted:
        await offer_venues(message, [accepted])
        hint = None
        if accepted.receipt_choices and not accepted.receipt_choices.receipt:
            hint = await reward_hint(backend, user.id, description)
        await offer_receipts(message, [accepted], hint)
    logger.info("Заглушка ответила на обращение." if backend.is_demo else "Сервер подтвердил приём обращения.")
