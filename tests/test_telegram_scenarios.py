import json
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

from aiogram import Bot
from aiogram.methods import AnswerCallbackQuery
from aiogram.types import CallbackQuery, Chat, Message, Update, User

from telegram_scenarios import BASE, classify, dispatcher_for
from test_handlers import RecordingSession
from tg_bot.backend import StubBackend


class Session(RecordingSession):
    async def make_request(self, bot, method, timeout=None):
        if isinstance(method, AnswerCallbackQuery):
            return True
        return await super().make_request(bot, method, timeout)


class Scenarios(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        rows = json.loads(Path(__file__).with_name("fixtures").joinpath("disputes-v1.json").read_text())
        self.cases = {r["id"]: dict(r, status="in_review") for r in rows}
        self.cases["D17"]["reply"] = "Не пришли монеты за участие"
        self.client = MagicMock()
        self.response = MagicMock(status=200)
        self.response.json = AsyncMock(return_value={"used_model": True, "subject": "duration"})
        self.client.post.return_value.__aenter__.return_value = self.response
        self.session = Session()
        self.bot = Bot(f"123456:{'x' * 35}", session=self.session)
        self.dp = dispatcher_for(StubBackend(), self.client, self.cases)
        self.addAsyncCleanup(self.dp.emit_shutdown)
        self.addAsyncCleanup(self.bot.session.close)
        self.seq = 0

    async def feed(self, text, *, group=False):
        self.seq += 1
        user = User(id=10, first_name="Тест", is_bot=False)
        chat = Chat(id=-10 if group else 10, type="group" if group else "private")
        message = Message(text=text, message_id=self.seq, date=datetime.now(timezone.utc), from_user=user, chat=chat)
        if text.startswith("/"):
            update = Update(update_id=self.seq, message=message)
        else:
            query = CallbackQuery(id=str(self.seq), data=text, chat_instance="local", from_user=user, message=message)
            update = Update(update_id=self.seq, callback_query=query)
        await self.dp.feed_update(self.bot, update)

    async def test_only_selected_fixture_is_classified(self):
        await self.feed("/cases")
        keyboard = self.session.sent[-1].reply_markup.inline_keyboard
        buttons = [b for row in keyboard for b in row]
        self.assertEqual(len(buttons), 20)
        for button in buttons:
            await self.feed(button.callback_data)
            self.assertIn(self.cases[button.text]["text"], self.session.sent[-1].text)
        self.client.post.assert_not_called()
        await self.feed("/d12")
        await self.feed(self.session.sent[-1].reply_markup.inline_keyboard[0][0].callback_data)
        self.assertIn("время участия", self.session.sent[-1].text)
        self.client.post.assert_called_once_with(BASE / "internal/pshik/triage",
                                                json={"text": self.cases["D12"]["text"]}, allow_redirects=False)
        await self.feed("fixture:reply:D17")
        self.assertEqual(self.client.post.call_args.kwargs["json"], {"text": self.cases["D17"]["reply"]})

    async def test_private_commands_only_and_no_untrusted_prompts(self):
        for text in ("/cases", "/d12", "fixture:model:D12"):
            await self.feed(text, group=True)
        for text in ("fixture:model:D99", "fixture:reply:D12", "fixture:model:D10:любой текст"):
            await self.feed(text)
        self.assertFalse(self.session.sent)
        for number in (19, 20):
            await self.feed(f"fixture:model:D{number}")
            self.assertIn("не передана модели", self.session.sent[-1].text)
        self.client.post.assert_not_called()

    async def test_busy_or_invalid_reply_never_looks_like_model_output(self):
        row = self.cases["D01"]
        self.response.status = 429
        self.response.headers = {"Retry-After": "17"}
        self.assertIn("17 с", await classify(self.client, row))
        self.response.status = 200
        self.response.json.return_value = {"subject": "clarify", "used_model": False}
        self.assertIn("не получен", await classify(self.client, row))
