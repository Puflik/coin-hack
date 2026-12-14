"""Use the real Telegram dispatcher against the temporary Pshik integration test."""

import asyncio
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from aiohttp import ClientSession, ClientTimeout
from aiogram import Bot
from aiogram.types import Chat, Message, Update, User
from yarl import URL

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_handlers import RecordingSession
from tg_bot.backend import HttpBackend
from tg_bot.handlers import create_dispatcher


async def check():
    headers = {"Authorization": f"Bearer {os.environ['PSH_TEST_BOT_TOKEN']}"}
    async with ClientSession(timeout=ClientTimeout(total=40), headers=headers) as client:
        transport = RecordingSession()
        bot = Bot(f"123456:{'x' * 35}", session=transport)
        backend = HttpBackend(client, URL(os.environ["PSH_TEST_URL"]), is_pshik=True)
        dispatcher = create_dispatcher(backend)
        message_id = 0

        async def send(text, user_id=101):
            nonlocal message_id
            message_id += 1
            update = Update(update_id=message_id, message=Message(
                message_id=message_id, date=datetime.now(timezone.utc), text=text,
                chat=Chat(id=user_id, type="private"), from_user=User(id=user_id, first_name="Тест", is_bot=False),
            ))
            await dispatcher.feed_update(bot, update)
            return transport.sent[-1].text

        try:
            assert "привязки Telegram пока отключены" in await send("Баланс", user_id=102)
            assert f"Баланс: {os.environ['PSH_TEST_BALANCE']}" in await send("Баланс")
            assert os.environ["PSH_TEST_TX"] in await send("История")
            reports = await send("Мои обращения")
            assert "Начислено 21 PSH" in reports and "Заказ и выдача" in reports
            await send("Помощь")
            if os.environ.get("PSH_TEST_EXPECT_CHAT"):
                answer = await send("Какой у меня баланс?")
                assert f"Баланс — {os.environ['PSH_TEST_BALANCE']} PSH" in answer, answer
            assert "тем" in await send("Подать обращение")
            await send("Заказ и выдача")
            await send("77")
            assert "Обращение принято" in await send("Уточните статус выдачи заказа.")
            reports = await backend.get_reports(telegram_user_id=101)
            assert any(r.topic == "order" and r.ref == "77" and r.text == "Уточните статус выдачи заказа."
                       for r in reports.items)
            print("Telegram получил баланс и историю Пшика и зарегистрировал обращение с темой и номером заказа.")
        finally:
            await dispatcher.emit_shutdown()
            await bot.session.close()


if __name__ == "__main__":
    asyncio.run(check())
