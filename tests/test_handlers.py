import asyncio
import unittest
from datetime import datetime, timezone
from unittest.mock import AsyncMock

from aiogram import Bot
from aiogram.client.session.base import BaseSession
from aiogram.methods import SendMessage
from aiogram.types import Chat, Message, Update, User

from tg_bot.backend import BackendError, BackendUnavailable, History, ReportReceipt, ReportRejected, StubBackend
from tg_bot.handlers import create_dispatcher


class RecordingSession(BaseSession):
    def __init__(self):
        super().__init__()
        self.sent = []

    async def close(self):
        pass

    async def make_request(self, bot, method, timeout=None):
        if not isinstance(method, SendMessage):
            raise AssertionError(f"Unexpected Telegram call: {type(method).__name__}")
        self.sent.append(method)

    async def stream_content(self, *args, **kwargs):
        raise AssertionError("Unexpected Telegram download")


class HandlerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.backend = StubBackend()
        self.telegram = RecordingSession()
        self.bot = Bot(f"{123456}:{'x' * 35}", session=self.telegram)
        self.dispatcher = create_dispatcher(self.backend)
        self.message_id = 0
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)
        self.addAsyncCleanup(self.bot.session.close)

    async def send(self, text, *, user_id=101, chat_id=None, chat_type="private"):
        self.message_id += 1
        update = Update(
            update_id=self.message_id,
            message=Message(
                message_id=self.message_id,
                date=datetime.now(timezone.utc),
                chat=Chat(id=chat_id if chat_id is not None else user_id, type=chat_type),
                from_user=User(id=user_id, first_name="Тест", is_bot=False),
                text=text,
            ),
        )
        await self.dispatcher.feed_update(self.bot, update)

    def last_reply(self, chat_id=101):
        return next(reply for reply in reversed(self.telegram.sent) if reply.chat_id == chat_id)

    async def open_report(self, **kwargs):
        await self.send("Помощь", **kwargs)
        await self.send("Подать обращение", **kwargs)

    async def test_event_selection_survives_retry_and_rejects_stale_keyboard(self):
        from tg_bot.backend import ReportPrograms
        self.backend.is_pshik = True
        self.dispatcher = create_dispatcher(self.backend)
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)
        self.backend.get_report_programs = AsyncMock(return_value=ReportPrograms(
            items=[{"id": 0, "title": "Семинар"}, {"id": 3, "title": "Семинар"}],
        ))
        self.backend.create_report = AsyncMock(side_effect=[
            BackendUnavailable(), ReportReceipt(report_id="r", status="accepted"),
        ])
        await self.open_report()
        await self.send("Начисление за событие")
        self.backend.get_report_programs.assert_awaited_once_with(telegram_user_id=101)
        buttons = self.last_reply().reply_markup.keyboard
        self.assertNotEqual(buttons[0][0].text, buttons[1][0].text)
        await self.send("№1 · Старое название")
        self.assertIn("Выберите мероприятие", self.last_reply().text)
        await self.send("/start")
        self.assertEqual(buttons, self.last_reply().reply_markup.keyboard)
        await self.send(buttons[0][0].text)
        await self.send("Не пришли монеты")
        await self.send("Повторить отправку")
        first, retry = self.backend.create_report.await_args_list
        self.assertEqual(first, retry)
        self.assertEqual(first.kwargs["program"], 0)
        self.assertEqual(first.kwargs["ref"], "")

    async def test_catalog_unavailable_preserves_hash_and_skip(self):
        self.backend.is_pshik = True
        self.dispatcher = create_dispatcher(self.backend)
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)
        self.backend.get_report_programs = AsyncMock(side_effect=BackendUnavailable)
        self.backend.create_report = AsyncMock(wraps=self.backend.create_report)
        tx = "0x" + "d" * 64
        for choice, expected in [(tx, tx), ("Пропустить", "")]:
            await self.open_report()
            await self.send("Начисление за событие")
            await self.send(choice)
            await self.send("Не пришли монеты")
            sent = self.backend.create_report.await_args.kwargs
            self.assertEqual(sent["ref"], expected)
            self.assertNotIn("program", sent)

    async def test_minimum_decision_can_be_contested(self):
        from tg_bot.backend import ReportList, ReportSummary
        self.backend.is_pshik = True
        self.dispatcher = create_dispatcher(self.backend)
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)
        result = ReportSummary(report_id="r", status="resolved", resolution="В табеле 29 мин, минимум 30 мин.",
                               revision="abcd1234-5678")
        self.backend.get_reports = AsyncMock(return_value=ReportList(items=[result]))
        self.backend.reply_to_case = AsyncMock(return_value=ReportSummary(report_id="r", status="needs_review"))
        await self.send("Мои обращения")
        self.assertIn("29 мин", self.last_reply().text)
        self.assertIn("/reply abcd1234", self.last_reply().text)
        await self.send("/reply abcd1234 Я отработал больше")
        self.backend.reply_to_case.assert_awaited_once_with(
            telegram_user_id=101, report_id="r", revision="abcd1234-5678", text="Я отработал больше")

    async def test_receipt_shows_previous_payout_and_transaction_once(self):
        from tg_bot.backend import ReportList, ReportSummary
        tx = "0x" + "b" * 64
        self.backend.is_pshik = True
        self.dispatcher = create_dispatcher(self.backend)
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)
        report = ReportSummary(report_id="r", status="already_paid", tx=tx, ref=tx, amount=21,
                               revision="abcd1234-5678", calculation="По табелю 3 ч 30 мин по ставке 6 PSH/ч.")
        self.backend.reply_to_case = AsyncMock()
        self.backend.get_reports = AsyncMock(return_value=ReportList(items=[report]))
        await self.send("Мои обращения")
        self.assertIn("21 PSH", self.last_reply().text)
        self.assertIn("3 ч 30 мин по ставке 6 PSH/ч", self.last_reply().text)
        self.assertEqual(self.last_reply().text.count(tx), 1)
        self.assertIn("/reply abcd1234", self.last_reply().text)
        await self.send("/reply abcd1234 Речь о другой смене")
        self.backend.reply_to_case.assert_awaited_once_with(
            telegram_user_id=101, report_id="r", revision="abcd1234-5678", text="Речь о другой смене")

    async def test_receipt_reply_shows_new_code_without_promising_manual_review(self):
        from tg_bot.backend import ReportList, ReportSummary
        self.backend.is_pshik = True
        self.dispatcher = create_dispatcher(self.backend)
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)
        tx = "0x" + "c" * 64
        pending = ReportSummary(report_id="r", status="waiting_member", revision="12345678-1234")
        self.backend.get_reports = AsyncMock(return_value=ReportList(items=[pending]))
        self.backend.reply_to_case = AsyncMock(return_value=ReportSummary(
            report_id="r", status="already_paid", tx=tx, amount=21, revision="87654321-4321"))
        await self.send("/reply 12345678 Не пришли листики")
        message = self.last_reply().text
        self.assertIn("21 PSH", message)
        self.assertIn(tx, message)
        self.assertIn("/reply 87654321", message)
        self.assertNotIn("повторно проверит", message)

    async def test_reply_uses_the_current_users_pending_revision(self):
        from tg_bot.backend import ReportList, ReportSummary
        self.backend.is_pshik = True
        self.dispatcher = create_dispatcher(self.backend)
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)
        pending = ReportSummary(report_id="r", status="waiting_member", question="Когда была смена?",
                                revision="abcd1234-5678")
        self.backend.get_reports = AsyncMock(return_value=ReportList(items=[pending]))
        self.backend.reply_to_case = AsyncMock()
        await self.send("Мои обращения")
        self.assertIn("/reply abcd1234", self.last_reply().text)
        await self.send("/reply 12345678 Вечером")
        self.backend.reply_to_case.assert_not_awaited()
        await self.send("/reply ABCD1234 С 18 до 20")
        self.backend.get_reports.assert_awaited_with(telegram_user_id=101, reply_code="abcd1234")
        self.backend.reply_to_case.assert_awaited_once_with(
            telegram_user_id=101, report_id="r", revision="abcd1234-5678", text="С 18 до 20")
        self.assertIn("Уточнение принято", self.last_reply().text)

    async def test_connected_start_and_missing_wallet_use_the_right_login_mode(self):
        from tg_bot.backend import WalletNotLinked
        self.backend.is_pshik = True
        self.backend.is_demo = False
        self.backend.login_url = "https://example.org/telegram/login"
        await self.send("/start")
        self.assertIn("11 PSH", self.last_reply().text)
        self.assertNotIn("/link", self.last_reply().text)
        self.backend.get_balance = AsyncMock(side_effect=WalletNotLinked)
        for command in ["/start", "Баланс"]:
            await self.send(command)
            self.assertIn(self.backend.login_url, self.last_reply().text)
        self.backend.login_url = None
        await self.send("Баланс")
        self.assertIn("/link", self.last_reply().text)

    async def test_no_manual_code_redeemed_in_login_mode(self):
        from tg_bot.handlers import link_wallet
        from aiogram.filters import CommandObject
        self.backend.login_url = "https://example.org/telegram/login"
        self.backend.link_wallet = AsyncMock()
        message = AsyncMock()
        await link_wallet(message, User(id=101, first_name="Тест", is_bot=False),
                          CommandObject(command="link", args="a" * 40), self.backend)
        self.backend.link_wallet.assert_not_awaited()
        self.assertIn(self.backend.login_url, message.answer.await_args.args[0])

    async def test_welcome_is_only_sent_to_linked_wallet_and_handles_block(self):
        from aiogram.exceptions import TelegramForbiddenError
        from tg_bot.handlers import greet_linked, MENU
        self.assertTrue(await greet_linked(self.bot, self.backend, 101))
        self.assertEqual(self.last_reply().reply_markup, MENU)
        self.assertIn("11 PSH", self.last_reply().text)
        bot = AsyncMock()
        bot.send_message.side_effect = TelegramForbiddenError(method=self.last_reply(), message="blocked")
        self.assertFalse(await greet_linked(bot, self.backend, 101))
        self.backend.get_balance = AsyncMock(side_effect=BackendUnavailable)
        self.assertFalse(await greet_linked(bot, self.backend, 102))
        self.assertEqual(bot.send_message.await_count, 1)

    async def test_start_displays_menu_and_ignores_group_messages(self):
        await self.send("/start", chat_id=-200, chat_type="group")
        self.assertEqual(self.telegram.sent, [])
        await self.send("/start")
        reply = self.last_reply()
        self.assertIn("Тестовый режим", reply.text)
        self.assertEqual(
            [[button.text for button in row] for row in reply.reply_markup.keyboard],
            [["Баланс", "История"], ["Помощь", "Мои обращения"]],
        )

    async def test_help_provides_bot_guide_without_an_arbiter(self):
        await self.send("/help")
        self.assertIn("подать обращение по начислению", self.last_reply().text)
        await self.send("Как пользоваться ботом")
        reply = self.last_reply()
        self.assertIn("«История»", reply.text)
        self.assertIn("«Подать обращение»", reply.text)
        await self.send("Отмена")
        self.assertIn("Контекст помощи очищен", self.last_reply().text)

    async def test_stub_balance_and_history_are_labeled_and_scoped(self):
        await asyncio.gather(
            self.send("Баланс", user_id=101),
            self.send("Баланс", user_id=102),
            self.send("История", user_id=103),
        )
        self.assertIn("Учебный баланс: 11", self.last_reply(101).text)
        self.assertIn("Учебный баланс: 12", self.last_reply(102).text)
        self.assertIn("Учебная история", self.last_reply(103).text)
        self.assertIn("+13", self.last_reply(103).text)

    async def test_missing_wallet_empty_history_and_read_failures(self):
        self.backend.get_balance = AsyncMock(side_effect=[None, BackendUnavailable("private data")])
        self.backend.get_history = AsyncMock(
            side_effect=[History(items=[]), BackendError("private data")]
        )
        for button, expected in [
            ("Баланс", "Кошелёк"),
            ("История", "операций пока нет"),
            ("Баланс", "временно недоступен"),
            ("История", "Не удалось получить данные"),
        ]:
            await self.send(button)
            self.assertIn(expected, self.last_reply().text)
            self.assertNotIn("private data", self.last_reply().text)

    async def test_stub_report_requires_text_and_discloses_no_storage(self):
        self.backend.create_report = AsyncMock(wraps=self.backend.create_report)
        await self.open_report(user_id=101, chat_id=201)
        self.assertIn("Опишите проблему", self.last_reply(201).text)
        await self.send(None, user_id=101, chat_id=201)
        await self.send(" " * 3, user_id=101, chat_id=201)
        await self.send("я" * 2001, user_id=101, chat_id=201)
        self.backend.create_report.assert_not_awaited()
        await self.send("  Меня пропустили  ", user_id=101, chat_id=201)
        self.backend.create_report.assert_awaited_once_with(
            telegram_user_id=101, chat_id=201, text="Меня пропустили", request_id="telegram:123456:201:6"
        )
        self.assertIn("Заглушка не сохраняет", self.last_reply(201).text)
        await self.send("Дополнение", user_id=101, chat_id=201)
        self.assertEqual(self.backend.create_report.await_count, 1)

    async def test_cancel_does_not_send_and_other_users_have_separate_state(self):
        self.backend.create_report = AsyncMock(wraps=self.backend.create_report)
        await self.open_report(user_id=101)
        await self.open_report(user_id=102)
        await self.send("/cancel", user_id=101)
        self.assertIn("Ввод отменён", self.last_reply(101).text)
        await asyncio.gather(
            self.send("Отменённое обращение", user_id=101),
            self.send("Описание от второго пользователя", user_id=102),
        )
        self.backend.create_report.assert_awaited_once()
        submitted = self.backend.create_report.call_args.kwargs
        self.assertEqual(submitted["telegram_user_id"], 102)
        self.assertEqual(submitted["text"], "Описание от второго пользователя")
        self.assertIn("Выберите действие", self.last_reply(101).text)

    async def test_report_reply_waits_for_receipt_without_blocking_another_user(self):
        started = asyncio.Event()
        release = asyncio.Event()

        async def submit(**kwargs):
            started.set()
            await release.wait()
            return ReportReceipt(report_id="r-17", status="accepted")

        self.backend.is_demo = False
        self.backend.create_report = AsyncMock(side_effect=submit)
        await self.open_report()
        pending = asyncio.create_task(self.send("Проблема"))
        try:
            await asyncio.wait_for(started.wait(), timeout=1)
            self.assertIn("Опишите проблему", self.last_reply().text)
            await asyncio.wait_for(self.send("Баланс", user_id=102), timeout=1)
            self.assertIn("Баланс: 12", self.last_reply(102).text)
        finally:
            release.set()
            await pending
        self.assertIn("Обращение принято. Номер: r-17", self.last_reply().text)

    async def test_unconfirmed_report_retries_same_request_and_rejection_allows_edit(self):
        self.backend.is_demo = False
        self.backend.create_report = AsyncMock(side_effect=[
            BackendUnavailable("private data"),
            ReportRejected("private data"),
            ReportReceipt(report_id="r-18", status="accepted"),
        ])
        await self.open_report()
        await self.send("Проблема")
        self.assertIn("Приём не подтверждён", self.last_reply().text)
        self.assertNotIn("private data", self.last_reply().text)
        await self.send("Посторонний текст")
        self.assertEqual(self.backend.create_report.await_count, 1)
        await self.send("Повторить отправку")
        self.assertIn("отклонил описание", self.last_reply().text)
        await self.send("Уточнённая проблема")
        first, retry, edited = self.backend.create_report.await_args_list
        self.assertEqual(first, retry)
        self.assertNotEqual(first.kwargs["request_id"], edited.kwargs["request_id"])
        self.assertIn("r-18", self.last_reply().text)

    async def test_cancel_after_unconfirmed_report_discards_retry(self):
        self.backend.create_report = AsyncMock(side_effect=BackendError)
        await self.open_report()
        await self.send("Проблема")
        await self.send("Отмена")
        self.assertIn("Повтор отменён", self.last_reply().text)
        await self.send("Повторить отправку")
        self.backend.create_report.assert_awaited_once()
