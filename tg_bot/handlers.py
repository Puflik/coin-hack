import logging
from datetime import timezone

from aiogram import Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.filters import Command, CommandStart, StateFilter
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.fsm.storage.memory import MemoryStorage, SimpleEventIsolation
from aiogram.types import KeyboardButton, Message, ReplyKeyboardMarkup, User

from .backend import (
    ARBITER_QUESTION_LIMIT, REPORTS_LIMIT, REPORT_TEXT_LIMIT, Backend, BackendError,
    BackendUnavailable, DemoCase, DemoReview, ReportRejected, ReportStatus,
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
DEMO_CASES: dict[str, DemoCase] = {
    "Пропущено начисление": "missing_payment",
    "Выплата уже есть": "already_paid",
    "Участие не подтверждено": "unconfirmed_participation",
}
REPORT_STATUSES: dict[ReportStatus, str] = {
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
NO_WALLET = "Кошелёк для этого Telegram-аккаунта не найден. Получите код в профиле Пшика и отправьте /link с кодом."
HELP_PROMPT = "Здесь можно узнать, как пользоваться ботом, или подать обращение по начислению."
HELP_QUESTION_PROMPT = "Напишите вопрос о боте, кошельке или начислении."


class Help(StatesGroup):
    active = State()


class Report(StatesGroup):
    description = State()
    pending = State()


def create_dispatcher(backend: Backend) -> Dispatcher:
    dispatcher = Dispatcher(
        storage=MemoryStorage(), events_isolation=SimpleEventIsolation(), backend=backend
    )
    dispatcher.include_router(create_router(has_demo_cases=backend.has_demo_cases))
    return dispatcher


def create_router(*, has_demo_cases: bool = False) -> Router:
    router = Router()
    menu_states = StateFilter(None, Help.active)
    router.message.filter(F.chat.type == ChatType.PRIVATE, F.from_user)
    router.message.register(start, CommandStart())
    router.message.register(link_wallet, Command("link"))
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
    router.message.register(retry_report, Report.pending, F.text == RETRY)
    router.message.register(prompt_retry, Report.pending)
    router.message.register(read_report, Report.description)
    if has_demo_cases:
        router.message.register(read_arbiter_question, Help.active, F.text)
    router.message.register(show_bot_guide, Help.active)
    router.message.register(show_menu)
    return router


async def start(message: Message, state: FSMContext, backend: Backend) -> None:
    current_state = await state.get_state()
    if current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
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
        await message.answer(text, reply_markup=MENU)
        logger.info("Меню /start отправлено.")


async def show_menu(message: Message) -> None:
    await message.answer(
        "Выберите действие в меню. Для вопросов и обращений нажмите «Помощь».",
        reply_markup=MENU,
    )


async def link_wallet(message: Message, event_from_user: User, backend: Backend) -> None:
    parts = (message.text or "").split()
    if len(parts) != 2 or not hasattr(backend, "link_wallet"):
        await message.answer("Откройте профиль на сайте Пшик, выберите «Привязать Telegram» и пришлите /link с кодом.")
        return
    try:
        linked = await backend.link_wallet(event_from_user.id, parts[1])
    except BackendUnavailable:
        await message.answer(UNAVAILABLE)
        return
    except BackendError:
        linked = False
    await message.answer("Кошелёк привязан. Теперь доступны баланс, история и обращения." if linked else
                         "Не удалось привязать кошелёк. Проверьте привязку в профиле или получите новый код.")


async def show_user_id(message: Message, event_from_user: User) -> None:
    await message.answer(f"Ваш Telegram ID: {event_from_user.id}.")


async def unknown_command(message: Message, state: FSMContext) -> None:
    current_state = await state.get_state()
    if current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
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
        await message.answer("\n".join(lines))
        logger.info("История отправлена.")


def describe_review(review: DemoReview) -> str:
    reviewer = "GigaChat" if review.source == "gigachat" else "тестовая заглушка"
    if review.model_explanation:
        return f"Арбитр ({reviewer}). {review.model_explanation}\nИтог проверки. {review.explanation}"
    return f"Арбитр ({reviewer}). {review.explanation}"


async def show_reports(message: Message, event_from_user: User, backend: Backend) -> None:
    try:
        reports = await backend.get_reports(telegram_user_id=event_from_user.id)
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
        if report.status == "approved" and report.amount is not None:
            status += f" {report.amount} PSH"
        block = f"№ {report.report_id} · {status}"
        if report.demo_review:
            block += f"\n{describe_review(report.demo_review)}"
        blocks.append(block)
    await message.answer("\n\n".join(blocks))
    logger.info("Статусы обращений отправлены.")


async def begin_report(message: Message, state: FSMContext, demo_case: DemoCase | None = None) -> None:
    await state.set_data({"report": {"demo_case": demo_case} if demo_case else {}})
    await state.set_state(Report.description)
    await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    logger.info("Запрошено описание проблемы.")


async def show_demo_cases(message: Message) -> None:
    await message.answer("Выберите учебную ситуацию для арбитра.", reply_markup=DEMO_MENU)


async def choose_demo_case(message: Message, state: FSMContext) -> None:
    await begin_report(message, state, DEMO_CASES[message.text])


async def cancel(message: Message, state: FSMContext) -> None:
    current_state = await state.get_state()
    await state.clear()
    if current_state == Report.pending.state:
        text = "Повтор отменён. Если сервер уже сохранил обращение, оно останется у него."
    elif current_state == Report.description.state:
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
    if backend.has_demo_cases:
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
    demo_case = (await state.get_data())["report"].get("demo_case")
    case_options = {"demo_case": demo_case} if demo_case is not None else {}
    try:
        receipt = await backend.create_report(
            telegram_user_id=user.id, chat_id=message.chat.id, text=description, request_id=request_id,
            **case_options,
        )
    except ReportRejected:
        logger.warning("Обращение отклонено сервером.")
        await state.update_data(report=case_options)
        await state.set_state(Report.description)
        await message.answer(
            "Сервер отклонил описание. Уточните проблему и отправьте текст снова.",
            reply_markup=REPORT_MENU,
        )
        return
    except BackendUnavailable:
        logger.warning("Обращение: сервер недоступен, приём не подтверждён.")
        await message.answer(
            "Сервер временно недоступен. Приём не подтверждён. " + RETRY_PROMPT,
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

