import logging
from datetime import timezone

from aiogram import Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.filters import Command, CommandStart, StateFilter
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.fsm.storage.memory import MemoryStorage, SimpleEventIsolation
from aiogram.types import KeyboardButton, Message, ReplyKeyboardMarkup, User

from .backend import Backend, BackendError, BackendUnavailable, REPORT_TEXT_LIMIT, ReportRejected

logger = logging.getLogger(__name__)

BALANCE = "Баланс"
HISTORY = "История"
REPORT = "Сообщить о проблеме"
CANCEL = "Отмена"
RETRY = "Повторить отправку"

MENU = ReplyKeyboardMarkup(
    keyboard=[
        [KeyboardButton(text=BALANCE), KeyboardButton(text=HISTORY)],
        [KeyboardButton(text=REPORT)],
    ],
    resize_keyboard=True,
)
REPORT_MENU = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=CANCEL)]], resize_keyboard=True
)
RETRY_MENU = ReplyKeyboardMarkup(
    keyboard=[[KeyboardButton(text=RETRY), KeyboardButton(text=CANCEL)]], resize_keyboard=True
)

REPORT_PROMPT = "Опишите проблему одним сообщением. Чтобы выйти, нажмите «Отмена»."
RETRY_PROMPT = "Нажмите «Повторить отправку» или «Отмена»."
UNAVAILABLE = "Сервер временно недоступен. Попробуйте позже."
BACKEND_ERROR = "Не удалось получить данные. Попробуйте позже."
NO_WALLET = "Кошелёк для этого Telegram-аккаунта не найден."


class Report(StatesGroup):
    description = State()
    pending = State()


def create_dispatcher(backend: Backend) -> Dispatcher:
    dispatcher = Dispatcher(
        storage=MemoryStorage(), events_isolation=SimpleEventIsolation(), backend=backend
    )
    dispatcher.include_router(create_router())
    return dispatcher


def create_router() -> Router:
    router = Router()
    router.message.filter(F.chat.type == ChatType.PRIVATE, F.from_user)
    router.message.register(start, CommandStart())
    router.message.register(cancel, Command("cancel"))
    router.message.register(cancel, F.text == CANCEL)
    router.message.register(unknown_command, F.text.startswith("/"))
    router.message.register(show_balance, StateFilter(None), F.text == BALANCE)
    router.message.register(show_history, StateFilter(None), F.text == HISTORY)
    router.message.register(begin_report, StateFilter(None), F.text == REPORT)
    router.message.register(retry_report, Report.pending, F.text == RETRY)
    router.message.register(prompt_retry, Report.pending)
    router.message.register(read_report, Report.description)
    router.message.register(show_menu)
    return router


async def start(message: Message, state: FSMContext, backend: Backend) -> None:
    current_state = await state.get_state()
    if current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    elif current_state == Report.pending.state:
        await prompt_retry(message)
    else:
        text = "Хакатон-койн. Выберите действие в меню."
        if backend.is_demo:
            text += "\nТестовый режим. Баланс и история показывают учебные данные."
        await message.answer(text, reply_markup=MENU)
        logger.info("Меню /start отправлено.")


async def show_menu(message: Message) -> None:
    await message.answer(
        "Выберите действие в меню. Для обращения нажмите «Сообщить о проблеме».",
        reply_markup=MENU,
    )


async def unknown_command(message: Message, state: FSMContext) -> None:
    current_state = await state.get_state()
    if current_state == Report.description.state:
        await message.answer(REPORT_PROMPT, reply_markup=REPORT_MENU)
    elif current_state == Report.pending.state:
        await prompt_retry(message)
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
        title = "Учебный баланс" if backend.is_demo else "Баланс"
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
        title = "Учебная история" if backend.is_demo else "История"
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


async def cancel(message: Message, state: FSMContext) -> None:
    current_state = await state.get_state()
    await state.clear()
    if current_state == Report.pending.state:
        text = "Повтор отменён. Если сервер уже сохранил обращение, оно останется у него."
    elif current_state == Report.description.state:
        text = "Ввод отменён."
    else:
        text = "Сейчас нет открытого обращения."
    await message.answer(text, reply_markup=MENU)
    if current_state is not None:
        logger.info("Ввод обращения или его повтор отменён.")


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
    await state.set_data({"text": description, "request_id": request_id})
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
    try:
        receipt = await backend.create_report(
            telegram_user_id=user.id, chat_id=message.chat.id, text=description, request_id=request_id
        )
    except ReportRejected:
        logger.warning("Обращение отклонено сервером.")
        await state.set_data({})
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
        text = f"Обращение принято. Номер: {receipt.report_id}."
    await message.answer(text, reply_markup=MENU)
    logger.info("Заглушка ответила на обращение." if backend.is_demo else "Сервер подтвердил приём обращения.")
