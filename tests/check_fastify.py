"""Live Fastify HTTP, isolated PostgreSQL and aiogram with a recording transport."""
import asyncio
import math
import time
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
            start = len(session.sent)
            await send(text)
            return "\n".join(item.text for item in session.sent[start:])

        try:
            if "PSH_TEST_CHAT_BALANCE" in os.environ:
                await send("/arbiter")
                reply = await send("Какой у меня баланс?")
                assert f"Баланс — {os.environ['PSH_TEST_CHAT_BALANCE']} PSH" in reply.text
                await send("Помощь")
                reply = await send("Куда подать спор, если за мероприятие не пришли листики?")
                assert "подать обращение" in reply.text.lower()
                start = time.monotonic()
                answers = await asyncio.gather(*(backend.ask_arbiter(
                    telegram_user_id=101, chat_id=101, question="Какой у меня баланс?", context=None)
                    for _ in range(3)))
                assert all(f"Баланс — {os.environ['PSH_TEST_CHAT_BALANCE']} PSH" in r.answer for r in answers)
                print(f"local chat: two prompts and three concurrent replies in {time.monotonic()-start:.2f}s for burst",
                      flush=True)
                return
            if os.environ.get("PSH_CHECKS_BURST"):
                # Separate transports prevent one command from seeing a neighbour's reply.
                async def check_one(index, uid):
                    local = CallbackRecorder()
                    test_bot = Bot(bot.token, session=local)
                    msg = Message(message_id=index, date=datetime.now(timezone.utc), text="/checks",
                                  from_user=User(id=uid, is_bot=False, first_name="Тест"),
                                  chat=Chat(id=uid, type="private"))
                    started = time.monotonic()
                    try:
                        await dispatcher.feed_update(test_bot, Update(update_id=index, message=msg))
                        assert len(local.sent) == 1
                        result = local.sent[0]
                        assert result.chat_id == uid and result.protect_content
                        assert ("Квитанция подтверждает выплату 15 PSH" in result.text) == (uid == 101)
                        assert "временно недоступна" not in result.text
                        return round((time.monotonic() - started) * 1000)
                    finally:
                        await local.close()

                for concurrency in (1, 4, 8):
                    samples = []
                    for wave in range(3):
                        replies = await asyncio.gather(*(
                            check_one(1000 * concurrency + wave * 10 + i, 101 if i % 4 != 3 else 202)
                            for i in range(concurrency)))
                        samples.extend(replies)
                    samples.sort()
                    print(f"/checks concurrent={concurrency} n={len(samples)} "
                          f"p50_ms={samples[len(samples)//2]} p95_ms={samples[math.ceil(.95*len(samples))-1]} "
                          f"max_ms={samples[-1]}", flush=True)
                return
            if os.environ.get("PSH_TEST_MISMATCH"):
                # This is a new process. The second wallet was paid while the
                # watcher was offline. Deliver once and persist the cursor.
                await watcher.restore()
                assert 202 in watcher.seen
                await watcher.check(202)
                assert len(session.sent) == 1 and session.sent[0].chat_id == 202
                assert "Начислено +15 PSH" in session.sent[0].text
                again = RewardWatcher(bot, backend)
                await again.restore()
                await again.check(202)
                assert len(session.sent) == 1
                assert "отключены" in (await send("/notify_off", 202)).text
                assert not any(item.uid == 202 for item in await backend.subscriptions())
                async def messages(command, uid):
                    start = len(session.sent)
                    await send(command, uid)
                    batch = session.sent[start:]
                    assert batch and all(item.chat_id == uid for item in batch)
                    return "\n".join(item.text for item in batch)

                latest = await messages("Мои обращения", 202)
                assert "/reports 2" in latest and "15 PSH" not in latest
                summary = await messages("/reports 2", 202)
                assert "страница 2" in summary
                assert "15 PSH" not in await messages("/reports 2", 101)
                assert "Укажите номер" in (await send("/reports -1", 202)).text
                assert "подтверждено начисление 15 PSH" in summary
                assert "выплата пока не отражена" in summary
                checks = await send("/checks")
                assert "Квитанция подтверждает выплату 15 PSH" in checks.text and checks.protect_content
                assert "Квитанция подтверждает выплату" not in (await send("/checks", 202)).text
                return
            receipt = await file("Не пришли монеты за участие")
            assert "подтверждено начисление 6 PSH" in receipt and "остаётся открытым" in receipt
            question = await file("У меня учли только один час")
            assert "Вне расписания · 30 мин" in question and "Совпадение отметок · 30 мин" in question
            options = [row[0] for row in session.sent[-1].reply_markup.inline_keyboard]
            assert not any(b.text == "Не получил выплату" for b in options)
            hours = next(b.callback_data for b in options if b.text == "Не учли часы")
            await press(hours)
            assert "ГГГГ-ММ-ДД" in session.sent[-1].text
            await press(hours)
            assert "проверьте статус" in session.sent[-1].text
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
            start_index = len(session.sent)
            await send("/reviewed", 202)
            reviewed = session.sent[start_index:]
            assert any("Дополнительный час" in card.text and "Ваш ответ" in card.text
                       and card.protect_content and card.chat_id == 202 for card in reviewed)
            assert "включены" in (await send("/notify_on", 202)).text
            assert any(item.uid == 202 for item in await backend.subscriptions())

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
