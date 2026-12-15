"""Live Fastify HTTP, isolated PostgreSQL and aiogram with a recording transport."""
import asyncio
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from aiohttp import ClientSession, DummyCookieJar
from aiogram import Bot
from aiogram.methods import AnswerCallbackQuery
from aiogram.types import CallbackQuery, Chat, Message, Update, User
from yarl import URL

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_handlers import RecordingSession
from tg_bot.alerts import RewardWatcher, buttons
from tg_bot.backend import HttpBackend
from tg_bot.handlers import create_dispatcher
from tg_bot.login import link_fastify


class CallbackRecorder(RecordingSession):
    async def make_request(self, bot, method, timeout=None):
        if isinstance(method, AnswerCallbackQuery):
            return True
        return await super().make_request(bot, method, timeout)


async def run():
    async with ClientSession(cookie_jar=DummyCookieJar()) as client:
        await link_fastify(client, URL(os.environ["PSH_TEST_URL"]), "http://127.0.0.1:4184",
                           os.environ["PSH_TEST_SESSION"], 101, os.environ["PSH_TEST_CONFIRM"])
    headers = {"Authorization": "Bearer " + os.environ["PSH_TEST_BOT_TOKEN"]}
    async with ClientSession(headers=headers) as client:
        backend = HttpBackend(client, URL(os.environ["PSH_TEST_URL"]), is_pshik=True)
        session = CallbackRecorder()
        bot = Bot(f"123456:{'x' * 35}", session=session)
        watcher = RewardWatcher(bot, backend)
        dispatcher = create_dispatcher(backend, watcher)
        sequence = 0

        async def send(text, user=101):
            nonlocal sequence
            sequence += 1
            message = Message(message_id=sequence, date=datetime.now(timezone.utc), text=text,
                              from_user=User(id=user, is_bot=False, first_name="Тест"),
                              chat=Chat(id=user, type="private"))
            await dispatcher.feed_update(bot, Update(update_id=sequence, message=message))
            return session.sent[-1]

        async def press(data, user=101):
            nonlocal sequence
            sequence += 1
            query = CallbackQuery(id=str(sequence), data=data, chat_instance="local",
                                  from_user=User(id=user, is_bot=False, first_name="Тест"),
                                  message=Message(message_id=sequence, date=datetime.now(timezone.utc),
                                                  text="Кнопка", chat=Chat(id=user, type="private")))
            await dispatcher.feed_update(bot, Update(update_id=sequence, callback_query=query))

        async def file(text):
            await send("Помощь")
            await send("Подать обращение")
            choices = await send("Начисление за событие")
            await send(choices.reply_markup.keyboard[0][0].text)
            return (await send(text)).text

        try:
            if os.environ.get("PSH_TEST_MISMATCH"):
                latest = await send("Мои обращения", 202)
                assert "/reports 2" in latest.text and "15 PSH" not in latest.text
                summary = await send("/reports 2", 202)
                assert "страница 2" in summary.text
                assert "15 PSH" not in (await send("/reports 2", 101)).text
                assert "Укажите номер" in (await send("/reports -1", 202)).text
                assert "подтверждено начисление 15 PSH" in summary.text
                assert "выплата пока не отражена" in summary.text
                checks = await send("/checks")
                assert "Квитанция подтверждает выплату 15 PSH" in checks.text and checks.protect_content
                assert "Квитанция подтверждает выплату" not in (await send("/checks", 202)).text
                return
            receipt = await file("Не пришли монеты за участие")
            assert "подтверждено начисление 6 PSH" in receipt and "остаётся открытым" in receipt
            question = await file("У меня учли только один час")
            assert "Вне расписания · 30 мин" in question and "Совпадение отметок · 30 мин" in question
            code = re.search(r"/reply ([0-9a-f]{8})", question)[1]
            response = await send(f"/reply {code} Дополнительный час с девяти до десяти")
            assert "Уточнение принято" in response.text
            assert "Код недоступен" in (await send(f"/reply {code} Повтор")).text
            review = await send("/reviews", 202)
            assert "Дополнительный час" in review.text and review.protect_content
            assert "недоступна" in (await send("/checks", 101)).text
            assert "пока нет" in (await send("/checks", 202)).text

            # Follow an in_review case until an actual answer, not the next poll.
            await press(response.reply_markup.inline_keyboard[0][0].callback_data)
            ((uid, case_id),) = watcher.followed
            count = len(session.sent)
            await watcher.check_result(uid, case_id)
            assert len(session.sent) == count and (uid, case_id) in watcher.followed
            await press(review.reply_markup.inline_keyboard[0][0].callback_data, 202)
            assert "Ответ сохранён" in session.sent[-1].text
            await watcher.check_result(uid, case_id)
            assert "Организатор подтвердил" in session.sent[-1].text
            assert session.sent[-1].protect_content and not watcher.followed

            # The appeal button must carry the program id, including zero.
            history = await backend.get_history(telegram_user_id=101)
            tx = next(row.tx for row in history.items if row.kind == "reward")
            await press(buttons(tx).inline_keyboard[0][1].callback_data)
            assert "Квитанция добавлена" in session.sent[-1].text
            appeal = await send("За два часа отработки учтён только один")
            assert "Вне расписания" in appeal.text and "/reply" in appeal.text
        finally:
            await dispatcher.emit_shutdown()
            await bot.session.close()


if __name__ == "__main__":
    asyncio.run(run())
