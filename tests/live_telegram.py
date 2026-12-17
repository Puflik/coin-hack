"""Private live participant exercise. Synthetic evidence, real text, no transfers."""
import asyncio
import json
import os
import secrets
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from aiogram import Bot, Dispatcher, F
from aiogram.enums import ChatType
from aiogram.exceptions import TelegramNetworkError
from aiogram.filters import Command, CommandStart
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.fsm.storage.memory import SimpleEventIsolation
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message, ReplyKeyboardRemove
from aiohttp import ClientError, ClientSession, ClientTimeout

from telegram_scenarios import BASE, SUBJECT, contains_control_request
from tg_bot.__main__ import TelegramSendPacer, configure_logging

ROOT = Path(__file__).resolve().parents[1]
# Only input text is offered. No reference outcome or scripted answer is read.
SAMPLES = {r["id"]: r["text"] for r in json.loads((ROOT / "tests/fixtures/disputes-v1.json").read_text())}
INTRO = ("Живой разбор · участник\nВыбери спор. Напиши жалобу своими словами или отправь пример. "
         "Я сверю учебный табель с журналом и при необходимости задам вопрос.\n\n"
         "01–04 · Пропущенная выплата\n05–08 · Поиск квитанции\n09 · Минимум времени\n"
         "10–11 · Сумма и повторы\n12–13 · Часы и роль\n14–15 · Расхождение с журналом\n"
         "16 · Две площадки\n17–18 · Уточнения\n19–20 · Подмена инструкций\n\n"
         "Текст обрабатывает GigaChat. Используй вымышленные данные. "
         "Табели подтверждены в учебном режиме. Реальных переводов нет.\n"
         "/result — последний ответ · /cancel — выйти из спора")


class Turn(StatesGroup):
    complaint = State()
    answer = State()


@asynccontextmanager
async def sandbox():
    env = {k: os.environ[k] for k in ("PATH", "PSH_TEST_DATABASE_URL")}
    if os.name == "nt":
        env["SystemRoot"] = os.environ["SystemRoot"]
    child = await asyncio.create_subprocess_exec(
        "node", "tests/live-disputes.mjs", cwd=ROOT, env=env,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
    lock = asyncio.Lock()

    async def request(**data):
        async with lock:
            # Never let a late response from one participant reach another.
            try:
                child.stdin.write(json.dumps(data).encode() + b"\n")
                await child.stdin.drain()
                row = json.loads(await asyncio.wait_for(child.stdout.readline(), 25))
            except BaseException:
                if child.returncode is None:
                    child.terminate()
                raise
            if row.get("error"):
                raise ValueError("case unavailable")
            return row

    try:
        if not json.loads(await asyncio.wait_for(child.stdout.readline(), 30)).get("ready"):
            raise RuntimeError("Test driver did not start")
        yield request
    finally:
        child.stdin.close()
        await child.wait()


async def classify(client, text):
    if contains_control_request(text):
        return "blocked"
    try:
        async with client.post(BASE / "internal/pshik/triage", json={"text": text},
                               allow_redirects=False) as response:
            if response.status == 200:
                data = await response.json()
                if data.get("used_model") is True and data.get("subject") in SUBJECT:
                    return data["subject"]
    except (ClientError, TimeoutError, ValueError, TypeError, AttributeError):
        pass
    return "offline"


def keyboard(rows):
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text=text, callback_data="live:" + data) for text, data in row] for row in rows
    ])


def render(key, result, subject):
    lines = [f"{key} · Дело {result['id'][:8]} · Учебный разбор"]
    if subject in SUBJECT:
        lines.append("GigaChat определил тему · " + SUBJECT[subject])
    elif subject == "blocked":
        lines.append("Команда внутри сообщения не передана модели.")
    else:
        lines.append("GigaChat занят или недоступен. Использую правила сервера.")
    lines.append(f"В табеле {result['minutes']} мин. Расчёт по табелю — {result['amount']} PSH.")
    if result.get("question"):
        lines.extend(["", result["question"], "Ответь обычным сообщением."])
        return "\n".join(lines)
    status = result["status"]
    if status == "already_paid":
        lines.append(f"Нашёл зачисление {result['amount']} PSH. Повторная выплата не нужна. Дело закрыто.")
        if result.get("tx"):
            lines.append("Учебная квитанция · " + result["tx"])
    elif status == "awaiting_approval":
        lines.append(f"Зачисления нет. Рекомендую начислить {result['amount']} PSH. "
                     "Нужно одобрение оператора. Перевода пока нет.")
    else:
        detail = result.get("discrepancy") or {}
        if result.get("stale") and result.get("matched") is not None:
            lines.append(f"В журнале есть {result['matched']} PSH. В подтверждённой версии табеля "
                         "выплата не отражена. Нужна повторная сверка без нового начисления.")
        elif result.get("minimum"):
            lines.append(f"Минимум — {result['minimum']['required'] // 60} мин. "
                         "По этому табелю начисления нет. Если время неверно, нужна сверка смены.")
        elif detail.get("kind") == "amount":
            lines.append(f"Журнал показывает {detail['recorded']} PSH. Разница — "
                         f"{abs(detail['expected'] - detail['recorded'])} PSH. Нужно основание корректировки.")
        elif detail.get("kind") == "multiple":
            lines.append("Найдено несколько операций. Нужны основания каждой выплаты или сведения об отмене.")
        elif detail.get("kind") == "budget":
            lines.append("Бюджета мероприятия недостаточно. Организатору нужно проверить финансирование.")
        elif result.get("blocked"):
            lines.append("Ответ принят. Для проверки исходной жалобы нужны независимые сведения.")
        elif result.get("topic") == "duration":
            lines.append("Уточнение сохранено. Организатору нужно сверить названные часы с отметками смены.")
        elif result.get("topic") == "amount":
            lines.append("Уточнение сохранено. Организатору нужно подтвердить фактическую роль и ставку.")
        elif result.get("conflict"):
            lines.append("Тема, которую определила модель, расходится с проверкой обращения.")
        else:
            lines.append("Недостаточно данных для самостоятельного решения.")
        if result.get("venues"):
            lines.append("Также нужно проверить табель второй площадки.")
        lines.append("Статус · нужна ручная проверка. Дело остаётся открытым.")
    return "\n".join(lines)


def dispatcher_for(request, predict):
    dp = Dispatcher(events_isolation=SimpleEventIsolation())
    dp.message.filter(F.chat.type == ChatType.PRIVATE, F.func(lambda m: m.from_user and m.from_user.id == m.chat.id))

    async def discard(state):
        data = await state.get_data()
        if data.get("pending"):
            await request(session=data["session"], scenario="cancel")
        await state.clear()

    async def menu(message):
        entries = [(key, key) for key in SAMPLES]
        await message.answer(INTRO, reply_markup=keyboard([entries[i:i+4] for i in range(0, 20, 4)]))

    async def show(message: Message, state: FSMContext):
        if message.text.startswith("/start"):
            await message.answer("Режим участника включён.", reply_markup=ReplyKeyboardRemove())
        await menu(message)

    async def select(message, state, key):
        await discard(state)
        session = secrets.token_hex(16)
        await state.set_state(Turn.complaint)
        await state.set_data({"key": key, "session": session})
        await message.answer(f"{key} · Подай обращение\n\nПример\n«{SAMPLES[key]}»\n\n"
                             "Напиши свою версию или нажми кнопку. Используй только учебные данные. "
                             "Текст может быть передан GigaChat.",
                             reply_markup=keyboard([[("Отправить пример", "submit:" + session)],
                                                   [("Сменить сценарий", "menu")]]))

    async def process(message, state, text):
        data = await state.get_data()
        key = data["key"]
        reply = await state.get_state() == Turn.answer.state
        limit = 800 if reply else 2000
        if not text or len(text) > limit:
            await message.answer(f"Нужно текстовое сообщение до {limit} символов.")
            return
        await message.answer("Проверяю уточнение…" if reply else "Сверяю обращение с табелем и журналом…")
        subject = await predict(text)
        try:
            result = await request(session=data["session"], scenario=None if reply else key,
                                   text=text, subject=subject)
        except (ValueError, TimeoutError, OSError):
            await state.clear()
            await message.answer("Проверка прервалась или истекли 30 минут. Открой /cases и начни заново.")
            return
        output = render(key, result, subject)
        pending = bool(result.get("question"))
        await state.set_state(Turn.answer if pending else None)
        await state.update_data(last=output, pending=pending)
        markup = None if pending else keyboard([[("Ещё раз", key), ("Все споры", "menu")]])
        await message.answer(output, reply_markup=markup, protect_content=True)

    @dp.callback_query(F.data.startswith(("live:", "fixture:")))
    async def click(query: CallbackQuery, state: FSMContext):
        m = query.message
        if not isinstance(m, Message) or m.chat.type != "private" or m.chat.id != query.from_user.id:
            return await query.answer()
        action = query.data.split(":", 1)[1]
        data = await state.get_data()
        if action in SAMPLES:
            await query.answer()
            return await select(m, state, action)
        if action == "menu":
            await query.answer()
            return await menu(m)
        if (await state.get_state() == Turn.complaint.state and action == "submit:" + data["session"]):
            await query.answer()
            return await process(m, state, SAMPLES[data["key"]])
        await query.answer("Эта кнопка устарела. Открой /cases", show_alert=True)

    @dp.message(Command("cancel"))
    async def stop(message: Message, state: FSMContext):
        await discard(state)
        await message.answer("Диалог завершён. Начать снова — /cases")

    @dp.message(Command("result"))
    async def result(message: Message, state: FSMContext):
        await message.answer((await state.get_data()).get("last", "Сначала подай обращение через /cases."),
                             protect_content=True)

    @dp.message(F.text.regexp(r"^/[dD](0[1-9]|1[0-9]|20)$"))
    async def code(message: Message, state: FSMContext):
        await select(message, state, message.text[1:].upper())

    @dp.message(Turn.complaint, F.text, ~F.text.startswith("/"))
    @dp.message(Turn.answer, F.text, ~F.text.startswith("/"))
    async def handle(message: Message, state: FSMContext):
        await process(message, state, message.text.strip())

    dp.message.register(show, CommandStart())
    dp.message.register(show, Command("cases", "help", "demo"))
    dp.message.register(show, F.text)
    return dp


async def run():
    token = os.environ["PSH_ARBITER_TOKEN"]
    async with sandbox() as request, ClientSession(headers={"Authorization": "Bearer " + token},
                                                   timeout=ClientTimeout(total=18)) as client:
        async with client.post(BASE / "internal/pshik/metrics", json={}, allow_redirects=False) as response:
            response.raise_for_status()
            if (await response.json()).get("source") != "gigachat":
                raise SystemExit("Нужен сервер GigaChat.")
        dp = dispatcher_for(request, lambda text: classify(client, text))
        async with Bot(os.environ["TELEGRAM_BOT_TOKEN"]) as bot:
            bot.session.middleware(TelegramSendPacer())
            while True:
                try:
                    if (await bot.get_webhook_info(request_timeout=12)).url:
                        raise SystemExit("Запущен webhook, polling отменён.")
                    user = await bot.get_me(request_timeout=12)
                    break
                except TelegramNetworkError:
                    print("Нет связи с Telegram. Повтор через 15 секунд.", flush=True)
                    await asyncio.sleep(15)
            print(f"@{user.username} · live participant · /cases", flush=True)
            await dp.start_polling(bot, allowed_updates=dp.resolve_used_update_types(), close_bot_session=False,
                                   tasks_concurrency_limit=8)


if __name__ == "__main__":
    configure_logging()
    asyncio.run(run())
