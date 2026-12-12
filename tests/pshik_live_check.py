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
            assert "/link" in await send("Баланс", user_id=102)
            assert f"Баланс: {os.environ['PSH_TEST_BALANCE']}" in await send("Баланс")
            assert os.environ["PSH_TEST_TX"] in await send("История")
            reports = await send("Мои обращения")
            assert "Начислено 21 PSH" in reports and "Заказ и выдача" in reports
            assert "3 ч 30 мин по ставке 6 PSH/ч" in reports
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
            if os.environ.get("PSH_TEST_EXPECT_CHAT"):
                await send("Помощь")
                await send("Подать обращение")
                assert "Выберите мероприятие" in await send("Начисление за событие")
                button = transport.sent[-1].reply_markup.keyboard[0][0].text
                assert "Школа прототипирования" in button
                await send(button)
                assert "Обращение принято" in await send("Не пришли монеты за участие")
                reports = await backend.get_reports(telegram_user_id=101)
                matched = next(r for r in reports.items if r.text == "Не пришли монеты за участие")
                assert matched.status == "already_paid" and matched.amount == 21 and matched.tx and matched.revision
                # The original code must still work when the ticket leaves the latest three.
                await asyncio.sleep(1.05)
                for i in range(3):
                    await backend.create_report(telegram_user_id=101, chat_id=101, text="Проверка истории",
                                                request_id=f"history-{i}", topic="other")
                latest = await backend.get_reports(telegram_user_id=101)
                assert all(r.report_id != matched.report_id for r in latest.items)
                assert "Организатор" in await send(f"/reply {matched.revision[:8]} Оспариваю время")
                updated = await backend.get_reports(telegram_user_id=101, reply_code=matched.revision[:8])
                assert not updated.items
                assert "Код недоступен" in await send(f"/reply {matched.revision[:8]} Повтор")
                print("Участник выбрал мероприятие без хеша, получил квитанцию на 21 PSH и оспорил время.")
        finally:
            await dispatcher.emit_shutdown()
            await bot.session.close()


if __name__ == "__main__":
    asyncio.run(check())
