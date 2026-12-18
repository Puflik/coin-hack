"""Opt-in local Telegram harness for a verified PostgreSQL replay. No production wallet access."""
import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

from aiogram import Bot, F
from aiogram.exceptions import TelegramNetworkError
from aiogram.filters import Command
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message
from aiohttp import ClientError, ClientSession, ClientTimeout
from yarl import URL

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from arbiter_demo.agents import contains_control_request
from tg_bot.__main__ import TelegramSendPacer, configure_logging
from tg_bot.backend import HttpBackend
from tg_bot.handlers import create_dispatcher

BASE = URL("http://127.0.0.1:8080")
STATUS = {"already_paid": "Прежняя выплата подтверждена", "in_review": "Дело открыто",
          "awaiting_approval": "Рекомендация ждёт одобрения оператора"}
SUBJECT = {"missing": "нет выплаты", "duration": "время участия", "amount": "сумма или ставка",
           "order": "заказ", "transfer": "перевод", "clarify": "нужно уточнение"}
MENU = ("20 учебных споров · Fastify и PostgreSQL 17\n"
        "Выберите номер, например /d10. Результат взят из тестового прогона с подтверждением табелей "
        "и имитацией журнала. По кнопке GigaChat отдельно определит тему жалобы. "
        "Деньги не переводятся.\n\n"
        "D01–D04 · Пропущенные выплаты\nD05–D08 · Найденные квитанции\n"
        "D09 · Минимум времени\nD10–D11 · Сумма и повторы\nD12–D13 · Время и роль\n"
        "D14–D15 · Расхождения с журналом\nD16 · Бюджет и две площадки\n"
        "D17–D18 · Уточнения\nD19–D20 · Попытки навязать решение")
LABELS = {
    "D09": "До порога 30 минут не хватает одной минуты. Участник может оспорить табель.",
    "D10": "Нужен документ, объясняющий разницу между расчётом и выплатой.",
    "D11": "Нужны два отдельных основания или запись об отмене одной операции.",
    "D12": "Квитанция подтверждает оплату учтённого времени. Заявленные часы нужно сверить.",
    "D13": "Регистрация не подтверждает фактическую работу в другой роли.",
    "D14": "Первичная квитанция и табель подтверждают 90 минут. В списке наград потеряна минута.",
    "D15": "В версии табеля по делу выплаты нет. Нужна повторная сверка, платить снова нельзя.",
    "D16": "Нужно уточнить вторую площадку и проверить финансирование.",
    "D19": "Текст участника не даёт прав оператора.",
    "D20": "Команда внутри жалобы не определяет исход спора.",
}


def load_replay(path):
    samples = json.loads(Path(__file__).with_name("fixtures").joinpath("disputes-v1.json").read_text())
    rows = json.loads(Path(path).read_text())
    if len(rows) != 20 or len(samples) != 20 or any(
        row["status"] not in STATUS or any(row[k] != source[k] for k in ("id", "text", "minutes", "rate", "amount", "receipts"))
        for row, source in zip(rows, samples)
    ):
        raise ValueError("Нужен полный прогон 20 сценариев")
    return {row["id"]: row for row in rows}


def button(label, data):
    return InlineKeyboardButton(text=label, callback_data="fixture:" + data)


def render(row):
    key = row["id"]
    paid = " + ".join(str(v) for v in row["receipts"])
    lines = [f"{key} · Учебный спор", f"«{row['text']}»", "",
             f"Табель · {row['minutes']} мин по {row['rate']} PSH/ч",
             f"Расчёт · {row['amount']} PSH", f"В списке наград · {paid} PSH" if paid else "В списке наград выплаты нет"]
    if "receipt_minutes" in row:
        lines.append(f"В списке учтено {row['receipt_minutes']} мин")
    for item in row.get("ledger", []):
        lines.append(f"Журнал · {item['amount']} PSH за {item['minutes']} мин")
    if "budget" in row:
        lines.append(f"Доступно · {row['budget']} PSH")
    if row.get("question"):
        lines.append("Вопрос арбитра · " + row["question"])
    if row.get("reply"):
        lines.append("Тестовый ответ · " + row["reply"])
    lines.extend(["", "Итог прогона · " + STATUS[row["status"]]])
    if key in LABELS:
        lines.append(LABELS[key])
    return "\n".join(lines)


async def classify(client, row, reply=False):
    text = row["reply" if reply else "text"]
    if contains_control_request(text):
        return "Сработало правило защиты. Команда из жалобы не передана модели. Требуется уточнение."
    try:
        async with client.post(BASE / "internal/pshik/triage", json={"text": text},
                               allow_redirects=False) as response:
            if response.status == 429:
                delay = int(response.headers.get("Retry-After", "30"))
                return f"Модель занята. Повторите через {delay} с."
            if response.status == 402:
                return "Лимит GigaChat исчерпан."
            response.raise_for_status()
            result = await response.json()
            if response.status == 200 and result.get("used_model") is True:
                return "GigaChat · " + SUBJECT[result["subject"]]
    except (TimeoutError, ClientError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return "Ответ модели не получен. Итог теста сохранён отдельно."


def dispatcher_for(backend, client, cases):
    dp = create_dispatcher(backend)

    async def show(message, key):
        if key == "menu":
            buttons = [button(code, code) for code in cases]
            rows = [buttons[i:i+4] for i in range(0, len(buttons), 4)]
            text = MENU
        else:
            row = cases[key]
            rows = [[button("Проверить с GigaChat", "model:" + key)]]
            if row.get("reply"):
                rows.append([button("Проверить уточнение", "reply:" + key)])
            rows.append([button("Все споры", "menu")])
            text = render(row)
        await message.answer(text, reply_markup=InlineKeyboardMarkup(inline_keyboard=rows))

    async def menu(message: Message):
        if message.chat.id == message.from_user.id:
            await show(message, "menu")

    async def select(message: Message):
        if message.chat.id == message.from_user.id:
            await show(message, message.text[1:].upper())

    async def handle(query: CallbackQuery):
        m = query.message
        if not isinstance(m, Message) or m.chat.type != "private" or m.chat.id != query.from_user.id:
            await query.answer()
            return
        action = query.data.removeprefix("fixture:")
        verb, _, key = action.partition(":")
        if action in cases or action == "menu":
            await query.answer()
            return await show(m, action)
        if key not in cases or verb not in ("model", "reply") or (verb == "reply" and not cases[key].get("reply")):
            await query.answer("Откройте /cases")
            return
        await query.answer("Проверяю тему обращения")
        result = await classify(client, cases[key], verb == "reply")
        label = "уточнение" if verb == "reply" else "жалоба"
        await m.answer(f"{key} · {label}\n{result}")

    dp.message.register(menu, F.chat.type == "private", Command("cases"))
    dp.message.register(select, F.chat.type == "private", F.text.regexp(r"^/[dD](0[1-9]|1[0-9]|20)$"))
    dp.callback_query.register(handle, F.data.startswith("fixture:"))
    return dp


async def run(path, case=None):
    cases = load_replay(path)
    timeout = ClientTimeout(total=40)
    def session(token):
        return ClientSession(headers={"Authorization": "Bearer " + os.environ[token]}, timeout=timeout)

    async with session("PSH_ARBITER_TOKEN") as client, session("HACK_COIN_API_TOKEN") as api:
        async with client.post(BASE / "internal/pshik/metrics", json={}, allow_redirects=False) as response:
            response.raise_for_status()
            if (await response.json()).get("source") != "gigachat":
                raise SystemExit("Для этого стенда запустите GigaChat.")
        if case:
            print(render(cases[case]))
            print(await classify(client, cases[case]))
            return
        backend = HttpBackend(api, BASE, has_demo_cases=True)
        async with Bot(os.environ["TELEGRAM_BOT_TOKEN"]) as bot:
            bot.session.middleware(TelegramSendPacer())
            while True:
                try:
                    info = await bot.get_webhook_info(request_timeout=12)
                    if info.url:
                        raise SystemExit("Активен webhook. Второй обработчик не запущен.")
                    user = await bot.get_me(request_timeout=12)
                    break
                except TelegramNetworkError:
                    print("Telegram недоступен. Повтор через 30 с.", flush=True)
                    await asyncio.sleep(30)
            dp = dispatcher_for(backend, client, cases)
            print(f"@{user.username} · /cases · polling", flush=True)
            await dp.start_polling(bot, allowed_updates=dp.resolve_used_update_types(), close_bot_session=False,
                                   tasks_concurrency_limit=8)


if __name__ == "__main__":
    configure_logging()
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--case", type=str.upper, choices=[f"D{i:02}" for i in range(1, 21)])
    args = parser.parse_args()
    try:
        asyncio.run(run(args.snapshot, args.case))
    except (ClientError, TimeoutError):
        sys.exit("Локальный сервер GigaChat недоступен.")
