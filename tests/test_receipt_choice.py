"""Feed aiogram updates locally. The integration entry point uses real Fastify."""
import asyncio
import os
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock

from aiogram import Bot
from aiogram.methods import AnswerCallbackQuery
from aiogram.types import CallbackQuery, Chat, Message, Update, User
from aiohttp import ClientSession, ClientTimeout
from yarl import URL

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_handlers import RecordingSession
from tg_bot.backend import HttpBackend, StubBackend
from tg_bot.handlers import create_dispatcher


class Transport(RecordingSession):
    async def make_request(self, bot, method, timeout=None):
        if isinstance(method, AnswerCallbackQuery):
            return True
        return await super().make_request(bot, method, timeout)


def update(i, data=None, chat=101, kind="private"):
    user = User(id=101, first_name="Тест", is_bot=False)
    message = Message(message_id=i, date=datetime.now(timezone.utc), text="Мои обращения",
                      chat=Chat(id=chat, type=kind), from_user=user)
    if data is None:
        return Update(update_id=i, message=message)
    return Update(update_id=i, callback_query=CallbackQuery(
        id=str(i), from_user=user, chat_instance="local", message=message, data=data))


class ReceiptTest(unittest.IsolatedAsyncioTestCase):
    async def test_private_chat_and_opaque_tokens_only(self):
        backend = StubBackend()
        backend.is_pshik = True
        backend.choose_receipt = AsyncMock()
        bot = Bot(f"123456:{'x' * 35}", session=Transport())
        dispatcher = create_dispatcher(backend)
        self.addAsyncCleanup(dispatcher.emit_shutdown)
        self.addAsyncCleanup(bot.session.close)
        token = "receipt:" + "a" * 48
        for event in [update(1, token, 202), update(2, token, -4, "group"),
                      update(3, "receipt:already_paid"), update(4, token + ":6")]:
            await dispatcher.feed_update(bot, event)
        backend.choose_receipt.assert_not_awaited()


async def check():
    headers = {"Authorization": "Bearer " + os.environ["PSH_TEST_BOT_TOKEN"]}
    async with ClientSession(timeout=ClientTimeout(total=40), headers=headers) as client:
        backend = HttpBackend(client, URL(os.environ["PSH_TEST_URL"]), is_pshik=True)
        dispatcher = create_dispatcher(backend)
        session = Transport()
        bot = Bot(f"123456:{'x' * 35}", session=session)
        try:
            await dispatcher.feed_update(bot, update(1))
            card = next(m for m in session.sent if m.reply_markup and os.environ["PSH_TEST_CLAIM"] in m.text)
            buttons = [row[0] for row in card.reply_markup.inline_keyboard]
            assert len(buttons) == 3 and all(len(b.callback_data.encode()) <= 64 for b in buttons)
            assert buttons[0].text == "Проверить поступление"
            await dispatcher.feed_update(bot, update(2, buttons[0].callback_data))
            assert "Мероприятие № 1" in session.sent[-1].text
            assert "6 PSH" in session.sent[-1].text and "Квитанция" in session.sent[-1].text, session.sent[-1].text
            await dispatcher.feed_update(bot, update(3, buttons[0].callback_data))
            assert "проверьте статус" in session.sent[-1].text
        finally:
            await dispatcher.emit_shutdown()
            await bot.session.close()


if __name__ == "__main__":
    asyncio.run(check())
