"""Exercise the Telegram dispatcher against the real HTTP adapter without polling."""
import asyncio
import unittest
from datetime import datetime, timezone
from unittest.mock import AsyncMock

from aiogram import Bot
from aiogram.types import Chat, Message, Update, User
from aiohttp import ClientSession
from aiohttp.test_utils import TestServer

from arbiter_demo.app import create_app
from arbiter_demo.arbiter import Decision, StubArbiter
from arbiter_demo.contracts import ArbiterContext, ArbiterReply
from arbiter_demo.traffic import ModelBusy, ModelQuotaExhausted
from test_handlers import RecordingSession
from tg_bot.backend import HttpBackend
from tg_bot.handlers import create_dispatcher

BOT_HEADERS = {"Authorization": "Bearer test-bot"}
ADMIN_HEADERS = {"Authorization": "Bearer test-admin"}


class TelegramArbiterTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.arbiter = StubArbiter()
        self.server = TestServer(create_app(
            self.arbiter, api_token="test-bot", admin_token="test-admin",
        ))
        await self.server.start_server()
        self.addAsyncCleanup(self.server.close)
        self.http = ClientSession()
        self.addAsyncCleanup(self.http.close)
        self.bot_http = ClientSession(headers=BOT_HEADERS)
        self.addAsyncCleanup(self.bot_http.close)
        self.telegram = RecordingSession()
        self.bot = Bot(f"123456:{'x' * 35}", session=self.telegram)
        self.addAsyncCleanup(self.bot.session.close)
        self.dispatcher = create_dispatcher(
            HttpBackend(self.bot_http, self.server.make_url("/"), has_demo_cases=True)
        )
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)
        self.message_id = 0

    async def send(self, text, *, user_id=101):
        self.message_id += 1
        message = Message(
            message_id=self.message_id, date=datetime.now(timezone.utc), text=text,
            chat=Chat(id=user_id, type="private"),
            from_user=User(id=user_id, first_name="Тест", is_bot=False),
        )
        await self.dispatcher.feed_update(self.bot, Update(update_id=self.message_id, message=message))
        return next(reply.text for reply in reversed(self.telegram.sent) if reply.chat_id == user_id)

    async def open_report(self, *, user_id=101):
        await self.send("Помощь", user_id=user_id)
        return await self.send("Подать обращение", user_id=user_id)

    async def post_report(self, key, *, user_id=101, chat_id=None, text="Пропущено начисление"):
        headers = BOT_HEADERS | {"Idempotency-Key": key}
        payload = {"telegram_user_id": user_id, "chat_id": user_id if chat_id is None else chat_id, "text": text}
        async with self.http.post(self.server.make_url("/api/v1/reports"), headers=headers, json=payload) as res:
            return res.status, await res.json()

    async def approve(self, report_id, headers=ADMIN_HEADERS):
        url = self.server.make_url(f"/api/v1/demo/reports/{report_id}/approve")
        async with self.http.post(url, headers=headers) as res:
            return res.status, await res.json()

    async def get_reports(self, *, user_id=101, headers=BOT_HEADERS):
        async with self.http.get(
            self.server.make_url("/api/v1/reports"),
            headers=headers, params={"telegram_user_id": user_id},
        ) as res:
            return res.status, await res.json()

    async def wait_for_review(self, report_id, *, user_id=101):
        async def watch():
            while True:
                status, reports = await self.get_reports(user_id=user_id)
                self.assertEqual(status, 200)
                for report in reports["items"]:
                    if report["report_id"] == report_id and report["status"] != "in_review":
                        return report
                await asyncio.sleep(0.01)

        return await asyncio.wait_for(watch(), timeout=2)

    async def test_full_telegram_dispute_and_operator_approval(self):
        self.assertIn("Выберите действие", await self.send("/start"))
        self.assertIn("101", await self.send("/id"))
        self.assertIn("Учебный баланс: 164", await self.send("Баланс"))
        self.assertIn("Учебная история", await self.send("История"))
        self.arbiter.chat = AsyncMock(return_value=ArbiterReply(
            answer="Укажите мероприятие и дату. Затем нажмите «Подать обращение».",
            context=ArbiterContext(topic="dispute"),
        ))
        await self.send("Помощь")
        guide = await self.send("У меня нет начисления. Что делать?")
        self.assertIn("Подать обращение", guide)
        self.assertIn("Обращений пока нет", await self.send("Мои обращения"))
        self.assertIn("Опишите проблему", await self.send("Подать обращение"))
        reply = await self.send("Помогал на мероприятии, выплата не пришла.")
        self.arbiter.chat.assert_awaited_once()
        self.assertIn("Учебное обращение принято", reply)
        self.assertIn("Мои обращения", reply)
        report_id = reply.splitlines()[0].split()[-1].rstrip(".")
        self.assertEqual((await self.wait_for_review(report_id))["status"], "awaiting_approval")
        reports = await self.send("Мои обращения")
        self.assertIn("тестовая заглушка", reports)
        self.assertIn("начислить 21 PSH", reports)
        self.assertIn("Учебный баланс: 164", await self.send("Баланс"))
        self.assertEqual((await self.approve(report_id, headers=BOT_HEADERS))[0], 401)

        _, second = await self.post_report("second-appeal")
        await self.wait_for_review(second["report_id"])
        attempts = await asyncio.gather(self.approve(report_id), self.approve(second["report_id"]))
        self.assertEqual(sorted(status for status, _ in attempts), [200, 409])
        winner = next(body for status, body in attempts if status == 200)
        self.assertEqual(winner["amount"], 21)
        self.assertEqual(await self.approve(winner["report_id"]), (200, winner))
        self.assertIn("Учебный баланс: 185", await self.send("Баланс"))
        self.assertEqual((await self.send("История")).count("+21"), 1)
        self.assertIn("Начислено 21 PSH", await self.send("Мои обращения"))

        await self.open_report()
        next_reply = await self.send("Проверьте начисление ещё раз.")
        next_id = next_reply.splitlines()[0].split()[-1].rstrip(".")
        self.assertEqual((await self.wait_for_review(next_id))["status"], "already_paid")
        self.assertIn("уже есть в истории", await self.send("Мои обращения"))

    async def test_three_accounts_have_independent_wallets_and_disputes(self):
        users = (101, 102, 103)
        balances = await asyncio.gather(*(self.send("Баланс", user_id=user_id) for user_id in users))
        for balance in balances:
            self.assertIn("Учебный баланс: 164", balance)

        await asyncio.gather(*(self.open_report(user_id=user_id) for user_id in users))
        replies = await asyncio.gather(*(self.send("Коины не пришли.", user_id=user_id) for user_id in users))
        report_ids = [reply.splitlines()[0].split()[-1].rstrip(".") for reply in replies]
        self.assertEqual(len(set(report_ids)), len(users))
        for user_id, report_id in zip(users, report_ids):
            self.assertEqual(
                (await self.wait_for_review(report_id, user_id=user_id))["status"], "awaiting_approval",
            )
            listed = await self.send("Мои обращения", user_id=user_id)
            self.assertIn(report_id, listed)
            self.assertIn("начислить 21 PSH", listed)
            for other_id in set(report_ids) - {report_id}:
                self.assertNotIn(other_id, listed)

        for report_id, expected_balances in (
            (report_ids[0], (185, 164, 164)),
            (report_ids[1], (185, 185, 164)),
            (report_ids[2], (185, 185, 185)),
        ):
            status, approval = await self.approve(report_id)
            self.assertEqual(status, 200)
            self.assertEqual(approval["amount"], 21)
            for user_id, amount in zip(users, expected_balances):
                self.assertIn(f"Учебный баланс: {amount}", await self.send("Баланс", user_id=user_id))
                history = await self.send("История", user_id=user_id)
                self.assertEqual(history.count("+21"), int(amount == 185))
                for other_user_id, other_report_id in zip(users, report_ids):
                    if user_id != other_user_id:
                        self.assertNotIn(other_report_id, history)

    async def test_replay_and_conflicting_idempotency_key(self):
        first_status, first = await self.post_report("same-key")
        self.assertEqual(first_status, 201)
        self.assertEqual(await self.post_report("same-key"), (200, first))
        self.assertEqual(
            await self.post_report("same-key", text="Другой текст"), (409, {"code": "idempotency_conflict"}),
        )
        other_status, other = await self.post_report("same-key", user_id=102)
        self.assertEqual(other_status, 201)
        self.assertNotEqual(first["report_id"], other["report_id"])
        self.assertEqual(
            await self.post_report("same-key", user_id=102, chat_id=101), (422, {"code": "invalid_report"}),
        )

    async def test_invalid_or_unavailable_model_cannot_trigger_payout(self):
        for key, decision in (
            ("unavailable", Decision(outcome="needs_review", evidence=[])),
            ("invalid-evidence", Decision(outcome="recommend_payment", evidence=["rule"])),
        ):
            with self.subTest(key=key):
                self.arbiter.recommend = AsyncMock(return_value=decision)
                status, result = await self.post_report(key)
                self.assertEqual(status, 201)
                report = await self.wait_for_review(result["report_id"])
                self.assertEqual(report["status"], "needs_review")
                self.assertEqual(report["demo_review"]["outcome"], "needs_review")
                self.assertEqual(await self.approve(result["report_id"]), (409, {"code": "review_required"}))
        self.assertIn("Учебный баланс: 164", await self.send("Баланс"))

    async def test_demo_cases_show_model_explanations_and_different_outcomes(self):
        examples = (
            ("Пропущено начисление", "recommend_payment", ["attendance", "rule", "ledger"],
             "Два интервала подтверждены, а в журнале нет выплаты.", "начислить 21 PSH", 200),
            ("Выплата уже есть", "already_paid", ["ledger"],
             "Журнал показывает проведённую выплату.", "уже есть в истории", 409),
            ("Участие не подтверждено", "needs_review", ["attendance"],
             "Сначала нужно получить подтверждение от организатора.", "Нужна ручная проверка", 409),
        )
        self.arbiter.source = "gigachat"
        self.arbiter.recommend = AsyncMock(side_effect=[
            Decision(outcome=outcome, evidence=evidence, explanation=explanation)
            for _, outcome, evidence, explanation, _, _ in examples
        ])
        for label, _, _, explanation, action, approval_status in examples:
            with self.subTest(case=label):
                self.assertIn("Выберите учебную ситуацию", await self.send("/demo"))
                self.assertIn("Опишите проблему", await self.send(label))
                reply = await self.send("Проверьте начисление.")
                report_id = reply.splitlines()[0].split()[-1].rstrip(".")
                await self.wait_for_review(report_id)
                reports = await self.send("Мои обращения")
                self.assertIn(f"Арбитр (GigaChat). {explanation}", reports)
                self.assertIn(action, reports)
                self.assertEqual((await self.approve(report_id))[0], approval_status)
        self.assertIn("Учебный баланс: 185", await self.send("Баланс"))

    async def test_help_preserves_own_context_until_exit(self):
        _, report = await self.post_report("wallet-seed")
        await self.wait_for_review(report["report_id"])
        self.assertEqual((await self.approve(report["report_id"]))[0], 200)
        first_answer = "Учебный баланс 185 PSH, последнее начисление 21 PSH."
        self.arbiter.chat = AsyncMock(side_effect=[
            ArbiterReply(answer=first_answer, context=ArbiterContext(topic="balance")),
            ArbiterReply(answer="Это исправление пропущенного начисления."),
            ArbiterReply(answer="У вас 164 PSH."),
            ArbiterReply(answer="Для списания нужна операция на сервере."),
        ])

        first_question = "Какой у меня баланс?"
        self.assertIn("Помощь", await self.send(first_question))
        self.arbiter.chat.assert_not_awaited()
        await self.send("Помощь")
        self.assertEqual(await self.send(first_question), first_answer)
        self.assertIsNone(self.arbiter.chat.call_args.args[1])
        self.assertIn("Учебный баланс: 185", await self.send("Баланс"))
        self.assertEqual(self.arbiter.chat.await_count, 1)
        self.assertIn("исправление", await self.send("А откуда последнее начисление?"))
        self.assertEqual(self.arbiter.chat.call_args.args[2], 185)
        self.assertEqual(
            self.arbiter.chat.call_args.args[1], ArbiterContext(topic="balance"),
        )
        self.assertEqual(self.arbiter.chat.call_args.args[3][0].amount, 21)

        await self.send("Помощь", user_id=102)
        self.assertIn("164", await self.send("А у меня?", user_id=102))
        self.assertEqual(self.arbiter.chat.call_args.args[1:3], (None, 164))
        self.assertIn("Контекст помощи очищен", await self.send("Отмена"))
        self.assertIn("Помощь", await self.send("Почему?"))
        self.assertEqual(self.arbiter.chat.await_count, 3)
        await self.send("/help")
        self.assertIn("нужна операция", await self.send("Спиши 100 PSH."))
        self.assertEqual(self.arbiter.chat.call_args.args[1:3], (None, 185))
        await self.send("/cancel")
        self.assertIn("Учебный баланс: 185", await self.send("Баланс"))

    async def test_busy_or_exhausted_model_keeps_wallet_access_and_accepts_report(self):
        self.arbiter.chat = AsyncMock(side_effect=[ModelBusy(7), ModelQuotaExhausted()])
        await self.send("/arbiter")
        self.assertIn("через 7 с", await self.send("Что я заработал?"))
        self.assertIn("исчерпан", await self.send("За что были начисления?"))
        self.assertIn("Учебный баланс: 164", await self.send("Баланс"))
        self.assertIn("Учебная история", await self.send("История"))
        self.assertEqual(self.arbiter.chat.await_count, 2)

        self.arbiter.recommend = AsyncMock(side_effect=ModelBusy(7))
        await self.send("Подать обращение")
        receipt = await self.send("Пропустили начисление")
        self.assertIn("Учебное обращение принято", receipt)
        report_id = receipt.splitlines()[0].split()[-1].rstrip(".")
        self.assertEqual((await self.wait_for_review(report_id))["status"], "needs_review")
        self.assertIn("Нужна ручная проверка", await self.send("Мои обращения"))
        self.assertEqual(self.arbiter.recommend.await_count, 1)

    async def test_receipt_precedes_review_and_report_can_be_checked_while_waiting(self):
        release = asyncio.Event()

        async def slow_review(dispute):
            await release.wait()
            return Decision(outcome=dispute.expected_outcome(), evidence=["attendance", "rule", "ledger"])

        self.arbiter.recommend = AsyncMock(side_effect=slow_review)
        self.assertEqual((await self.get_reports(headers={}))[0], 401)
        self.assertIn("Обращений пока нет", await self.send("Мои обращения"))
        try:
            status, receipt = await asyncio.wait_for(self.post_report("slow-review"), timeout=2)
            self.assertEqual(status, 201)
            self.assertIsNone(receipt["demo_review"])
            report_id = receipt["report_id"]
            self.assertEqual(await self.post_report("slow-review"), (200, receipt))
            self.assertIn("На проверке", await self.send("Мои обращения"))
            self.assertIn("Обращений пока нет", await self.send("Мои обращения", user_id=102))
            self.assertEqual(await self.approve(report_id), (409, {"code": "review_required"}))
            self.assertIn("Учебный баланс: 164", await self.send("Баланс"))
        finally:
            release.set()
        self.assertEqual((await self.wait_for_review(report_id))["status"], "awaiting_approval")
        self.arbiter.recommend.assert_awaited_once()
