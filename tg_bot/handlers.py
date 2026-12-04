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
    ARBITER_QUESTION_LIMIT, REPORT_TEXT_LIMIT, Backend, BackendError,
    BackendUnavailable, DemoCase, ReportRejected,
)

logger = logging.getLogger(__name__)

BALANCE = "Баланс"
HISTORY = "История"
REPORT = "Сообщить о проблеме"
CANCEL = "Отмена"
RETRY = "Повторить отправку"
ARBITER = "Арбитр"
DEMO_CASES: dict[str, DemoCase] = {
    "Пропущено начисление": "missing_payment",
    "Выплата уже есть": "already_paid",
    "Участие не подтверждено": "unconfirmed_participation",
}

MENU = ReplyKeyboardMarkup(
    keyboard=[
        [KeyboardButton(text=BALANCE), KeyboardButton(text=HISTORY)],
        [KeyboardButton(text=REPORT)],
    ],
    resize_keyboard=True,
)
MENU_WITH_ARBITER = ReplyKeyboardMarkup(
    keyboard=[*MENU.keyboard, [KeyboardButton(text=ARBITER)]], resize_keyboard=True,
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
NO_WALLET = "Кошелёк для этого Telegram-аккаунта не найден."
ARBITER_PROMPT = "Задайте вопрос об учебном кошельке или о спорной операции. Для выхода нажмите «Отмена»."


class Report(StatesGroup):
    description = State()
    pending = State()


class ArbiterChat(StatesGroup):
    active = State()


def main_menu(backend: Backend) -> ReplyKeyboardMarkup:
    return MENU_WITH_ARBITER if backend.has_demo_cases else MENU


def create_dispatcher(backend: Backend) -> Dispatcher:
    dispatcher = Dispatcher(
        storage=MemoryStorage(), events_isolation=SimpleEventIsolation(), backend=backend
    )
    dispatcher.include_router(create_router(has_demo_cases=backend.has_demo_cases))
    return dispatcher


def create_router(*, has_demo_cases: bool = False) -> Router:
    router = Router()
    router.message.filter(F.chat.type == ChatType.PRIVATE, F.from_user)
    router.message.register(start, CommandStart())
    router.message.register(show_user_id, Command("id"))
    router.message.register(cancel, Command("cancel"))
    router.message.register(cancel, F.text == CANCEL)
    if has_demo_cases:
        router.message.register(begin_arbiter_chat, StateFilter(None), Command("arbiter"))
        router.message.register(begin_arbiter_chat, StateFilter(None), F.text == ARBITER)
        router.message.register(show_demo_cases, StateFilter(None), Command("demo"))
        router.message.register(choose_demo_case, StateFilter(None), F.text.in_(DEMO_CASES))
    router.message.register(unknown_command, F.text.startswith("/"))
    router.message.register(show_balance, StateFilter(None), F.text == BALANCE)
    router.message.register(show_history, StateFilter(None), F.text == HISTORY)
    router.message.register(begin_report, StateFilter(None), F.text == REPORT)
    router.message.register(retry_report, Report.pending, F.text == RETRY)
    router.message.register(prompt_retry, Report.pending)
    router.message.register(read_report, Report.description)
    router.message.register(read_arbiter_question, ArbiterChat.active)
    router.message.register(show_menu)
    return router


async def start(message: Message, state: FSMContext, backend: Backend) -> None:
    current_state = await state.get_state()
    if current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    elif current_state == Report.pending.state:
        await prompt_retry(message)
    elif current_state == ArbiterChat.active.state:
        await message.answer(ARBITER_PROMPT, reply_markup=REPORT_MENU)
    else:
        text = "Хакатон-койн. Выберите действие в меню."
        if backend.is_demo:
            text += "\nТестовый режим. Баланс и история показывают учебные данные."
        elif backend.has_demo_cases:
            text += "\nУчебные ситуации для арбитра — /demo."
        await message.answer(text, reply_markup=main_menu(backend))
        logger.info("Меню /start отправлено.")


async def show_menu(message: Message, backend: Backend) -> None:
    await message.answer(
        "Выберите действие в меню. Для обращения нажмите «Сообщить о проблеме».",
        reply_markup=main_menu(backend),
    )


async def show_user_id(message: Message, event_from_user: User) -> None:
    await message.answer(f"Ваш Telegram ID: {event_from_user.id}.")


async def unknown_command(message: Message, state: FSMContext, backend: Backend) -> None:
    current_state = await state.get_state()
    if current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    elif current_state == Report.pending.state:
        await prompt_retry(message)
    elif current_state == ArbiterChat.active.state:
        await message.answer(ARBITER_PROMPT, reply_markup=REPORT_MENU)
    else:
        await message.answer(
            "Такой команды нет. Нажмите /start или выберите действие в меню.",
            reply_markup=main_menu(backend),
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


async def begin_report(message: Message, state: FSMContext) -> None:
    await state.set_state(Report.description)
    await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    logger.info("Запрошено описание проблемы.")


async def show_demo_cases(message: Message) -> None:
    await message.answer("Выберите учебную ситуацию для арбитра.", reply_markup=DEMO_MENU)


async def choose_demo_case(message: Message, state: FSMContext) -> None:
    await state.set_data({"demo_case": DEMO_CASES[message.text]})
    await begin_report(message, state)


async def cancel(message: Message, state: FSMContext, backend: Backend) -> None:
    current_state = await state.get_state()
    await state.clear()
    if current_state == Report.pending.state:
        text = "Повтор отменён. Если сервер уже сохранил обращение, оно останется у него."
    elif current_state == Report.description.state:
        text = "Ввод отменён."
    elif current_state == ArbiterChat.active.state:
        text = "Диалог с арбитром завершён."
    else:
        text = "Сейчас нет открытого обращения."
    await message.answer(text, reply_markup=main_menu(backend))
    if current_state == ArbiterChat.active.state:
        logger.info("Диалог с арбитром завершён.")
    elif current_state is not None:
        logger.info("Ввод обращения или его повтор отменён.")


async def begin_arbiter_chat(message: Message, state: FSMContext) -> None:
    await state.set_data({})
    await state.set_state(ArbiterChat.active)
    await message.answer(
        ARBITER_PROMPT + "\nВ этом режиме GigaChat определяет тему вашего вопроса. "
        "Используйте учебные данные.",
        reply_markup=REPORT_MENU,
    )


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
        await message.answer("Сейчас арбитр недоступен. Попробуйте отправить вопрос снова.")
        return
    if reply.context:
        await state.update_data(arbiter_context=reply.context)
    await message.answer(reply.answer)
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
    await state.update_data(text=description, request_id=request_id)
    await state.set_state(Report.pending)
    await send_report(message, state, event_from_user, backend, description, request_id)


async def prompt_retry(message: Message) -> None:
    await message.answer(RETRY_PROMPT, reply_markup=RETRY_MENU)


async def retry_report(
    message: Message, state: FSMContext, event_from_user: User, backend: Backend
) -> None:
    data = await state.get_data()
    await send_report(message, state, event_from_user, backend, data["text"], data["request_id"])


async def send_report(
    message: Message, state: FSMContext, user: User, backend: Backend, description: str, request_id: str
) -> None:
    demo_case = (await state.get_data()).get("demo_case")
    case_options = {"demo_case": demo_case} if demo_case is not None else {}
    try:
        receipt = await backend.create_report(
            telegram_user_id=user.id, chat_id=message.chat.id, text=description, request_id=request_id,
            **case_options,
        )
    except ReportRejected:
        logger.warning("Обращение отклонено сервером.")
        await state.set_data(case_options)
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
    elif receipt.demo_review:
        review = receipt.demo_review
        reviewer = "GigaChat" if review.source == "gigachat" else "тестовая заглушка"
        text = f"Учебное обращение принято. Номер: {receipt.report_id}.\n"
        if review.model_explanation:
            text += f"Арбитр ({reviewer}). {review.model_explanation}\n\n"
            text += f"Итог проверки. {review.explanation}"
        else:
            text += f"Арбитр ({reviewer}). {review.explanation}"
    else:
        text = f"Обращение принято. Номер: {receipt.report_id}."
    await message.answer(text, reply_markup=main_menu(backend))
    logger.info("Заглушка ответила на обращение." if backend.is_demo else "Сервер подтвердил приём обращения.")
