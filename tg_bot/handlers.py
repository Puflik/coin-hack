import logging
import re
from datetime import timezone

from aiogram import Bot, Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.exceptions import TelegramAPIError
from aiogram.filters import Command, CommandObject, CommandStart, StateFilter
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.fsm.storage.memory import MemoryStorage, SimpleEventIsolation
from aiogram.types import CallbackQuery, KeyboardButton, Message, ReplyKeyboardMarkup, User

from .alerts import RewardWatcher, parse_button, rewards
from .backend import (
    ARBITER_QUESTION_LIMIT, REPORT_REF_LIMIT, REPORTS_LIMIT, REPORT_TEXT_LIMIT, Backend, BackendBusy, BackendError,
    BackendQuotaExhausted, BackendUnavailable, DemoCase, DemoReview, LinkRejected, ReportRejected, ReportStatus,
    ReportTopic, WalletNotLinked,
)
from .help_text import BOT_GUIDE

logger = logging.getLogger(__name__)

BALANCE = "Баланс"
HISTORY = "История"
HELP = "Помощь"
HOW_TO_USE = "Как пользоваться ботом"
REPORT = "Подать обращение"
MY_REPORTS = "Мои обращения"
CANCEL = "Отмена"
RETRY = "Повторить отправку"
SKIP = "Пропустить"
TOPICS: dict[ReportTopic, str] = {
    "reward": "Начисление за событие", "order": "Заказ и выдача", "transfer": "Перевод", "other": "Другое",
}
TOPIC_BUTTONS = {label: key for key, label in TOPICS.items()}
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
        await bot.send_message(user_id, welcome(balance.amount) + "\nУведомления — /notify_on или /notify_off.", reply_markup=MENU)
    except (BackendError, TelegramAPIError, TimeoutError):
        return False
    return True


class Help(StatesGroup):
    active = State()


class Report(StatesGroup):
    topic = State()
    reference = State()
    description = State()
    pending = State()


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
        router.message.register(link_wallet, Command("link"))
        router.message.register(notifications, Command("notify_on", "notify_off"))
        router.callback_query.register(reward_button, F.data.startswith("reward:"))
        router.message.register(reply_to_case, menu_states, Command("reply"))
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
    router.message.register(show_reports, menu_states, F.text == MY_REPORTS)
    router.message.register(show_bot_guide, Help.active, F.text == HOW_TO_USE)
    router.message.register(begin_report, Help.active, F.text == REPORT)
    if is_pshik:
        router.message.register(read_report_topic, Report.topic, F.text.in_(TOPIC_BUTTONS))
        router.message.register(prompt_topic, Report.topic)
        router.message.register(read_report_reference, Report.reference)
    router.message.register(retry_report, Report.pending, F.text == RETRY)
    router.message.register(prompt_retry, Report.pending)
    router.message.register(read_report, Report.description)
    if has_demo_cases or is_pshik:
        router.message.register(read_arbiter_question, Help.active, F.text)
    router.message.register(show_bot_guide, Help.active)
    router.message.register(show_menu)
    return router


async def notifications(message: Message, event_from_user: User, command: CommandObject,
                        backend: Backend, watcher: RewardWatcher | None) -> None:
    if watcher is None:
        await message.answer("Уведомления на этом сервере недоступны.")
        return
    if command.command == "notify_off":
        watcher.disable(event_from_user.id)
        await message.answer("Уведомления отключены. Включить снова — /notify_on.")
        return
    try:
        await watcher.enable(event_from_user.id)
    except WalletNotLinked:
        await message.answer(link_guide(backend))
    except BackendError:
        await message.answer(UNAVAILABLE)
    else:
        await message.answer("Уведомления о начислениях включены до перезапуска бота. Отключить — /notify_off.")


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
    await state.set_data({"report": {"topic": "reward", "ref": tx}})
    await state.set_state(Report.description)
    await message.answer(f"Начисление +{item.amount} PSH. Квитанция добавлена. " + REPORT_PROMPT,
                         reply_markup=REPORT_MENU)


async def start(message: Message, state: FSMContext, backend: Backend) -> None:
    current_state = await state.get_state()
    if current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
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
                await message.answer(welcome(balance.amount) + "\nУведомления — /notify_on или /notify_off.", reply_markup=MENU)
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
    if backend.login_url or not re.fullmatch(r"[a-f0-9]{40}", code):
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
        await message.answer(f"{title}: {balance.amount} (в койнах).")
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
        lines = [f"{title} · время UTC"]
        for item in history.items:
            occurred_at = item.occurred_at.astimezone(timezone.utc)
            description = " ".join(item.description.split())
            lines.append(f"{occurred_at:%d.%m.%Y %H:%M} · {item.amount:+d} · {description}")
            if counterparty := item.counterparty_name or item.counterparty:
                lines.append(f"Участник: {counterparty}")
            if item.tx:
                lines.append(f"Операция: {item.tx}")
        await message.answer("\n".join(lines))
        logger.info("История отправлена.")


def describe_review(review: DemoReview) -> str:
    reviewer = {"gigachat": "GigaChat", "stub": "тестовая заглушка", "local": "локальная модель", "external": "MCP"}[
        review.source
    ]
    if review.model_explanation:
        return f"Арбитр ({reviewer}). {review.model_explanation}\nИтог проверки. {review.explanation}"
    return f"Арбитр ({reviewer}). {review.explanation}"


async def reply_to_case(message: Message, event_from_user: User, command: CommandObject, backend: Backend) -> None:
    code, _, text = (command.args or "").strip().partition(" ")
    code = code.lower()
    if not re.fullmatch(r"[a-f0-9]{8}", code) or not text.strip() or len(text) > 800:
        await message.answer("Откройте «Мои обращения» и ответьте командой /reply КОД ТЕКСТ. До 800 символов.")
        return
    try:
        cases = await backend.get_reports(telegram_user_id=event_from_user.id, reply_code=code)
        matches = [r for r in cases.items if r.status in {"waiting_member", "already_paid", "resolved"} and r.revision and r.revision.startswith(code)]
        if len(matches) != 1:
            await message.answer("Код недоступен. Проверьте «Мои обращения» или ответьте на сайте.")
            return
        report = matches[0]
        result = await backend.reply_to_case(telegram_user_id=event_from_user.id, report_id=report.report_id,
                                             revision=report.revision, text=text.strip())
    except BackendError:
        await message.answer("Ответ не подтверждён. Проверьте статус в разделе «Мои обращения».")
        return
    if result.status == "already_paid" and result.amount is not None and result.tx:
        detail = f"Выплата найдена · {result.amount} PSH\nКвитанция · {result.tx}"
        if result.calculation:
            detail += f"\n{result.calculation}"
        if result.revision:
            detail += f"\nЕсли не согласны, напишите /reply {result.revision[:8]} и причину."
        await message.answer(detail)
        return
    await message.answer("Уточнение принято. Организатор повторно проверит табель.")


async def show_reports(message: Message, event_from_user: User, backend: Backend) -> None:
    try:
        reports = await backend.get_reports(telegram_user_id=event_from_user.id)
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

    if not reports.items:
        text = "Тестовая заглушка не сохраняет обращения." if backend.is_demo else "Обращений пока нет."
        await message.answer(text)
        return

    title = "Учебные обращения" if reports.demo else "Мои обращения"
    blocks = [f"{title} · последние {REPORTS_LIMIT}"]
    for report in reports.items:
        status = REPORT_STATUSES[report.status]
        if report.status in {"approved", "already_paid"} and report.amount is not None:
            status += f" {report.amount} PSH"
        block = f"№ {report.report_id} · {status}"
        if report.topic:
            block += f"\n{TOPICS.get(report.topic, report.topic)}"
        details = [
            report.created_at.astimezone(timezone.utc).strftime("%d.%m.%Y %H:%M UTC") if report.created_at else "",
            report.ref if report.ref and report.ref.lower() != (report.tx or "").lower() else "",
        ]
        if any(details):
            block += "\n" + " · ".join(filter(None, details))
        if report.calculation and report.status in {"approved", "already_paid", "awaiting_approval"}:
            block += f"\n{report.calculation}"
        if report.tx and report.status in {"approved", "already_paid"}:
            block += f"\nКвитанция · {report.tx}"
        if report.text:
            block += "\n" + (report.text if len(report.text) <= 200 else report.text[:199] + "…")
        if report.question and report.revision and report.status == "waiting_member":
            block += f"\n{report.question}\nДля ответа напишите /reply {report.revision[:8]} и текст уточнения."
        if report.status == "resolved" and report.resolution:
            block += f"\n{report.resolution}"
        if report.status in {"already_paid", "resolved"} and report.revision:
            block += f"\nЕсли не согласны, напишите /reply {report.revision[:8]} и причину."
        if report.review is not None:
            if report.status not in {"approved", "already_paid"}:
                block += f"\nИтог проверки. {report.review.explanation}"
        elif recommendation := report.demo_review:
            block += f"\n{describe_review(recommendation)}"
        blocks.append(block)
    await message.answer("\n\n".join(blocks))
    logger.info("Статусы обращений отправлены.")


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
    menu = ReplyKeyboardMarkup(
        keyboard=[[KeyboardButton(text=label)] for label in choices] + REF_MENU.keyboard,
        resize_keyboard=True,
    )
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
            programs = {f"№{item.id + 1} · {item.title[:80]}": item.id for item in catalog.items[:20]}
    await state.update_data(report={"topic": topic}, programs=programs)
    await state.set_state(Report.reference)
    await prompt_reference(message, state)


async def read_report_reference(message: Message, state: FSMContext) -> None:
    reference = (message.text or "").strip()
    if not reference or len(reference) > REPORT_REF_LIMIT:
        await message.answer(f"Введите ссылку на операцию или номер до {REPORT_REF_LIMIT} символов.", reply_markup=REF_MENU)
        return
    data = await state.get_data()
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
    await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)


async def cancel(message: Message, state: FSMContext) -> None:
    current_state = await state.get_state()
    await state.clear()
    if current_state == Report.pending.state:
        text = "Повтор отменён. Если сервер уже сохранил обращение, оно останется у него."
    elif current_state in {Report.description.state, Report.topic.state, Report.reference.state}:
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


async def show_bot_guide(message: Message) -> None:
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
        return
    await message.answer(reply.answer)
    if reply.context:
        await state.update_data(arbiter_context=reply.context)
    logger.info("Ответ арбитра в диалоге отправлен.")


async def read_report(
    message: Message, state: FSMContext, event_from_user: User, backend: Backend
) -> None:
    description = (message.text or "").strip()
    if not description:
        await message.answer("Пришлите описание текстом.", reply_markup=REPORT_MENU)
        return
    if len(description) > REPORT_TEXT_LIMIT:
        await message.answer(
            f"Сократите текст до {REPORT_TEXT_LIMIT} символов.", reply_markup=REPORT_MENU
        )
        return
    # Повтор того же сообщения использует тот же ключ даже при повторной доставке Telegram.
    request_id = f"telegram:{state.key.bot_id}:{message.chat.id}:{message.message_id}"
    report = (await state.get_data())["report"]
    await state.update_data(report={**report, "text": description, "request_id": request_id})
    await state.set_state(Report.pending)
    await send_report(message, state, event_from_user, backend, description, request_id)


async def prompt_retry(message: Message) -> None:
    await message.answer(RETRY_PROMPT, reply_markup=RETRY_MENU)


async def retry_report(
    message: Message, state: FSMContext, event_from_user: User, backend: Backend
) -> None:
    report = (await state.get_data())["report"]
    await send_report(message, state, event_from_user, backend, report["text"], report["request_id"])


async def send_report(
    message: Message, state: FSMContext, user: User, backend: Backend, description: str, request_id: str
) -> None:
    report = (await state.get_data())["report"]
    case_options = {key: report[key] for key in ("demo_case", "topic", "ref", "program") if key in report}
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
    if backend.is_demo:
        text = "Тестовая отправка прошла. Заглушка не сохраняет обращения."
    else:
        title = "Учебное обращение" if backend.has_demo_cases or receipt.demo_review else "Обращение"
        text = f"{title} принято. Номер: {receipt.report_id}."
        if receipt.demo_review:
            text += f"\n{describe_review(receipt.demo_review)}"
        else:
            text += "\nПроверить статус можно в разделе «Мои обращения»."
    await message.answer(text, reply_markup=MENU)
    logger.info("Заглушка ответила на обращение." if backend.is_demo else "Сервер подтвердил приём обращения.")
