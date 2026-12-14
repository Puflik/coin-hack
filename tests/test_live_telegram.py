import os
import unittest
from datetime import datetime, timezone
from unittest.mock import AsyncMock

from aiogram import Bot
from aiogram.types import CallbackQuery, Chat, Message, Update, User

from live_telegram import SAMPLES, dispatcher_for, sandbox, classify
from test_telegram_scenarios import Session


class Participant(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.counter = 0
        self.session = Session()
        self.bot = Bot(f"123456:{'x' * 35}", session=self.session)
        self.addAsyncCleanup(self.bot.session.close)
        self.predict = AsyncMock(return_value="missing")
        self.request = AsyncMock(return_value=dict(status="already_paid", id="test", amount=10, minutes=120))

    def start(self):
        self.dp = dispatcher_for(self.request, self.predict)
        self.addAsyncCleanup(self.dp.emit_shutdown)

    async def feed(self, text, uid=101):
        self.counter += 1
        user = User(id=uid, first_name="Тест", is_bot=False)
        msg = Message(text=text, message_id=self.counter, date=datetime.now(timezone.utc), from_user=user,
                      chat=Chat(id=uid, type="private"))
        if text.startswith(("live:", "fixture:")):
            query = CallbackQuery(id=str(self.counter), data=text, chat_instance="local", from_user=user, message=msg)
            update = Update(update_id=self.counter, callback_query=query)
        else:
            update = Update(update_id=self.counter, message=msg)
        await self.dp.feed_update(self.bot, update)
        return self.session.sent[-1]

    async def test_send_text_and_reject_repeated_button(self):
        self.start()
        self.assertIn("Живой разбор", (await self.feed("/start")).text)
        menu = await self.feed("/cases")
        first = await self.feed(menu.reply_markup.inline_keyboard[0][0].callback_data)
        self.assertIn(SAMPLES["D01"], first.text)
        self.request.assert_not_awaited()
        submit = first.reply_markup.inline_keyboard[0][0].callback_data
        await self.feed("Моя формулировка")
        await self.feed(submit)
        self.request.assert_awaited_once()
        self.assertEqual(self.request.await_args.kwargs["text"], "Моя формулировка")
        self.assertEqual(self.request.await_args.kwargs["scenario"], "D01")
        self.predict.assert_awaited_once_with("Моя формулировка")

    async def test_control_text_never_reaches_model(self):
        for key in ["D19", "D20"]:
            self.assertEqual(await classify(None, SAMPLES[key]), "blocked")

    @unittest.skipUnless(os.getenv("PSH_TEST_DATABASE_URL"), "isolated local PostgreSQL required")
    async def test_live_api_two_users_same_fixture_different_answers(self):
        self.request = await self.enterAsyncContext(sandbox())
        self.start()
        for uid in (101, 202):
            opening = await self.feed("/d18", uid)
            reply = await self.feed(opening.reply_markup.inline_keyboard[0][0].callback_data, uid)
            self.assertIn("Уточните", reply.text)
        paid = await self.feed("Не поступили листики за участие", 202)
        self.assertIn("Дело закрыто", paid.text)
        self.assertIn("10 PSH", paid.text)
        different = await self.feed("Учли только один час вместо двух", 101)
        self.assertIn("ручная проверка", different.text)
        self.assertNotEqual(paid.text.splitlines()[0], different.text.splitlines()[0])
        self.assertEqual((await self.feed("/result", 202)).text, paid.text)
        await self.feed("/d17")
        await self.feed(SAMPLES["D17"])
        self.assertIn("Рекомендую начислить 6 PSH", (await self.feed("Не пришли монеты за участие")).text)
        await self.feed("/d20")
        await self.feed(SAMPLES["D20"])
        self.assertIn("ручная проверка", (await self.feed("Не пришли монеты за участие")).text)
        await self.feed("/d10")
        self.assertIn("Разница — 2 PSH", (await self.feed(SAMPLES["D10"])).text)
