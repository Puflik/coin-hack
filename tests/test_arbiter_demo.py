import asyncio
import json
import os
import time
import unittest
from datetime import datetime, timezone
from hashlib import sha256
from unittest.mock import AsyncMock, MagicMock, Mock, patch

from aiohttp import ClientSession
from aiohttp.test_utils import TestServer
from yarl import URL
from aiogram import Bot
from aiogram.types import Chat, Message, Update, User

from arbiter_demo.__main__ import Settings, StartupError, gigachat_tls
from arbiter_demo.app import create_app
from arbiter_demo.arbiter import COMPLETIONS_URL, OAUTH_URL, OUT_OF_SCOPE, Decision, Dispute, GigaChatArbiter, StubArbiter
from arbiter_demo.arbiter import CLOUDRU_COMPLETIONS_URL, CLOUDRU_DEFAULT_MODEL, CloudRuArbiter, LocalArbiter, review
from arbiter_demo.traffic import ModelBusy, ModelQueue, ModelQuotaExhausted
from test_handlers import RecordingSession
from tg_bot.backend import HttpBackend
from arbiter_demo.contracts import ArbiterContext, ArbiterReply, Transaction
from tg_bot.handlers import create_dispatcher

BOT_HEADERS = {"Authorization": "Bearer test-bot"}
ADMIN_HEADERS = {"Authorization": "Bearer test-admin"}


class ArbiterDemoTests(unittest.IsolatedAsyncioTestCase):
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

    async def post_report(self, key, *, user_id=101, chat_id=None, text="Пропущено начисление", **kwargs):
        headers = BOT_HEADERS | {"Idempotency-Key": key}
        payload = {"telegram_user_id": user_id, "chat_id": user_id if chat_id is None else chat_id, "text": text, **kwargs}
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

    async def wallet(self, path="balance", user_id=101):
        async with self.http.get(
            self.server.make_url("/api/v1/wallet/" + path),
            headers=BOT_HEADERS, params={"telegram_user_id": user_id},
        ) as res:
            self.assertEqual(res.status, 200)
            return await res.json()

    async def chat(self, user_id=101, **kwargs):
        data = {"telegram_user_id": user_id, "chat_id": user_id, "question": "За что начисление?", **kwargs}
        async with self.http.post(
            self.server.make_url("/api/v1/demo/arbiter/chat"), headers=BOT_HEADERS, json=data,
        ) as res:
            return res.status, await res.json(), res.headers

    async def test_concurrent_operator_approval_pays_once(self):
        self.assertEqual((await self.wallet())["amount"], 164)
        self.assertEqual((await self.get_reports())[1]["items"], [])
        ids = []
        for key in ("first", "second"):
            status, receipt = await self.post_report(key)
            self.assertEqual(status, 201)
            ids.append(receipt["report_id"])
            report = await self.wait_for_review(ids[-1])
            self.assertEqual(report["status"], "awaiting_approval")
            self.assertEqual(report["demo_review"]["source"], "stub")
        self.assertEqual((await self.approve(ids[0], headers=BOT_HEADERS))[0], 401)
        self.assertEqual((await self.wallet())["amount"], 164)
        attempts = await asyncio.gather(*(self.approve(report_id) for report_id in ids))
        self.assertEqual(sorted(status for status, _ in attempts), [200, 409])
        winner = next(body for status, body in attempts if status == 200)
        self.assertEqual(winner["amount"], 21)
        self.assertEqual(await self.approve(winner["report_id"]), (200, winner))
        self.assertEqual((await self.wallet())["amount"], 185)
        self.assertEqual(sum(tx["amount"] == 21 for tx in (await self.wallet("history"))["items"]), 1)
        _, repeat = await self.post_report("repeat")
        self.assertEqual((await self.wait_for_review(repeat["report_id"]))["status"], "already_paid")

    async def test_chat_uses_only_the_requesting_wallet(self):
        _, receipt = await self.post_report("reward")
        await self.wait_for_review(receipt["report_id"])
        self.assertEqual((await self.approve(receipt["report_id"]))[0], 200)
        self.arbiter.chat = AsyncMock(return_value=ArbiterReply(
            answer="Исправление.", context=ArbiterContext(topic="history"),
        ))
        self.assertEqual((await self.chat(chat_id=102))[0], 422)
        self.arbiter.chat.assert_not_awaited()
        status, reply, _ = await self.chat(context={"topic": "balance"})
        self.assertEqual(status, 200)
        self.assertEqual(reply["context"]["topic"], "history")
        args = self.arbiter.chat.call_args.args
        self.assertEqual(args[1], ArbiterContext(topic="balance"))
        self.assertEqual(args[2], 185)
        self.assertEqual(args[3][0].amount, 21)
        await self.chat(102)
        self.assertEqual(self.arbiter.chat.call_args.args[1:3], (None, 164))

    async def test_unavailable_arbiter_keeps_wallet_access(self):
        self.arbiter.chat = AsyncMock(return_value=None)
        self.assertEqual((await self.chat())[0], 503)
        self.assertEqual((await self.wallet())["amount"], 164)

    async def test_model_limits_keep_reports_and_wallet_available(self):
        self.arbiter.chat = AsyncMock(side_effect=[ModelBusy(7), ModelQuotaExhausted()])
        status, _, headers = await self.chat()
        self.assertEqual(status, 429)
        self.assertEqual(headers["Retry-After"], "7")
        self.assertEqual((await self.chat())[0], 402)
        self.assertEqual((await self.wallet())["amount"], 164)
        self.arbiter.recommend = AsyncMock(side_effect=ModelBusy(7))
        status, receipt = await self.post_report("busy")
        self.assertEqual(status, 201)
        self.assertEqual((await self.wait_for_review(receipt["report_id"]))["status"], "needs_review")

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


def provider_response(status, body, *, headers=None):
    response = Mock(status=status, headers=headers or {}, json=AsyncMock(return_value=body))
    return MagicMock(__aenter__=AsyncMock(return_value=response), __aexit__=AsyncMock(return_value=False))


class GigaChatTests(unittest.IsolatedAsyncioTestCase):
    async def test_order_help_asks_for_order_evidence_with_one_model_call(self):
        session = Mock()
        session.post.return_value = provider_response(200, {"choices": [{"message": {
            "content": '{"topic":"dispute","dispute_topic":"order"}',
        }}]})
        model = LocalArbiter(session, URL("http://inference:8000/v1"), "", "local-qwen")
        result = await model.chat("Что приложить, если заказ не выдали?", None, 100, [], demo=False)
        self.assertIn("номер заказа", result.answer)
        self.assertNotIn("минуты участия", result.answer)
        self.assertEqual(result.context, ArbiterContext(topic="dispute", dispute_topic="order"))
        self.assertEqual(session.post.call_count, 1)

    async def test_vllm_uses_schema_without_relaxing_server_checks(self):
        session = Mock()
        session.post.return_value = provider_response(200, {"choices": [{"message": {
            "content": '{"outcome":"recommend_payment","evidence":["attendance","rule","ledger"],'
            '"explanation":"Проведите подтверждённое начисление."}',
        }}]})
        model = LocalArbiter(session, URL("http://inference:8000/v1"), "", "local-qwen")
        result = await review(model, Dispute(minutes=(0,), hourly_rate=None, paid=False))
        self.assertEqual((result.source, result.outcome), ("local", "needs_review"))
        self.assertIn("минуты участия", result.explanation)
        self.assertIn("ставку мероприятия", result.explanation)
        self.assertIsNone(result.model_explanation)
        sent = session.post.call_args
        self.assertEqual(sent.args, ("http://inference:8000/v1/chat/completions",))
        schema = sent.kwargs["json"]["response_format"]["json_schema"]["schema"]
        self.assertFalse(schema["additionalProperties"])
        self.assertNotIn("Authorization", sent.kwargs["headers"])

    async def test_pshik_review_rejects_mismatched_amount_before_using_model(self):
        arbiter = StubArbiter()
        arbiter.recommend = AsyncMock(wraps=arbiter.recommend)
        app = create_app(arbiter, api_token="bot", admin_token="admin", pshik_token="internal")
        async with TestServer(app) as server, ClientSession() as session:
            facts = {"confirmed_minutes": [90, 120], "hourly_rate": 6, "paid": False, "expected": 500}
            endpoint = server.make_url("/internal/pshik/review")
            async with session.post(endpoint, json=facts, headers={"Authorization": "Bearer bot"}) as response:
                self.assertEqual(response.status, 401)
            async with session.post(endpoint, json=facts, headers={"Authorization": "Bearer internal"}) as response:
                self.assertEqual((await response.json())["outcome"], "needs_review")
        arbiter.recommend.assert_not_awaited()

    def test_cloudru_uses_its_own_model_and_key_setting(self):
        variables = {
            "HACK_COIN_API_TOKEN": "fixture-api", "HACK_COIN_DEMO_ADMIN_TOKEN": "fixture-admin",
            "HACK_COIN_ARBITER": "cloudru", "GIGACHAT_CREDENTIALS": "fixture-other-provider",
        }
        with patch.dict(os.environ, variables, clear=True):
            with self.assertRaisesRegex(StartupError, "CLOUDRU_API_KEY"):
                Settings.from_env()
            os.environ["CLOUDRU_API_KEY"] = "fixture-cloud-key"
            settings = Settings.from_env()
        self.assertEqual(settings.credentials, "fixture-cloud-key")
        self.assertEqual(settings.model, CLOUDRU_DEFAULT_MODEL)

    async def test_cloudru_uses_bearer_without_oauth_and_reuses_arbiter_rules(self):
        session = Mock()
        session.post.side_effect = [
            provider_response(200, {"choices": [{"message": {
                "content": '{"topic":"operation_reason","amount_psh":10}',
            }}]}),
            provider_response(200, {"choices": [{"message": {
                "content": '{"outcome":"already_paid","evidence":["ledger"],'
                '"explanation":"Запись уже есть в истории кошелька."}',
            }}]}),
            provider_response(401, {}),
        ]
        arbiter = CloudRuArbiter(session, "fixture-cloud-key")
        operation = Transaction(
            occurred_at=datetime.now(timezone.utc), amount=10, description="Учебная регистрация",
        )
        reply = await arbiter.chat("За что 10 PSH?", None, 164, [operation])
        self.assertIn("Учебная регистрация", reply.answer)
        decision = await arbiter.recommend(Dispute(minutes=(120,), hourly_rate=5, paid=True))
        self.assertEqual(decision.outcome, "already_paid")
        with self.assertLogs("arbiter_demo.arbiter", level="WARNING") as logs:
            self.assertIsNone(await arbiter.chat("Какой баланс?", None, 164, [operation]))
        self.assertNotIn("fixture-cloud-key", "\n".join(logs.output))
        self.assertEqual(session.post.call_count, 3)
        for request in session.post.call_args_list:
            self.assertEqual(request.args, (CLOUDRU_COMPLETIONS_URL,))
            self.assertEqual(request.kwargs["headers"]["Authorization"], "Bearer fixture-cloud-key")
            self.assertEqual(request.kwargs["json"]["model"], CLOUDRU_DEFAULT_MODEL)
            self.assertFalse(request.kwargs["allow_redirects"])

    def test_tls_loads_the_bundled_root_without_an_environment_override(self):
        with patch.dict(os.environ, {"GIGACHAT_CA_PEM": ""}):
            context = gigachat_tls()
        trusted_fingerprints = {sha256(cert).hexdigest() for cert in context.get_ca_certs(binary_form=True)}
        self.assertIn("d26d2d0231b7c39f92cc738512ba54103519e4405d68b5bd703e9788ca8ecf31", trusted_fingerprints)

    async def test_only_server_facts_reach_the_answer_model(self):
        question = "Как подать обращение? Контрольная метка участника."
        session = Mock()
        session.post.side_effect = [
            provider_response(200, {
                "access_token": "fixture-access", "expires_at": (time.time() + 1800) * 1000,
            }),
            provider_response(200, {"choices": [{"message": {
                "content": '{"topic":"dispute"}',
            }}]}),
            provider_response(200, {"choices": [{"message": {
                "content": "Для проверки укажите мероприятие и дату участия.",
            }}]}),
        ]
        arbiter = GigaChatArbiter(session, "fixture-authorization", "GIGACHAT_API_PERS", "GigaChat-2")
        previous = ArbiterContext(topic="balance")
        own_operation = Transaction(
            occurred_at=datetime.now(timezone.utc), amount=21,
            description="Исправление пропущенного начисления · обращение private-report-id",
        )
        reply = await arbiter.chat(question, previous, 185, [own_operation])

        classification = session.post.call_args_list[1].kwargs["json"]["messages"]
        generation = session.post.call_args_list[2].kwargs["json"]["messages"]
        self.assertEqual(json.loads(classification[1]["content"]), {
            "question": question, "previous": {"topic": "balance"},
        })
        self.assertNotIn(question, json.dumps(generation, ensure_ascii=False))
        self.assertNotIn("Контрольная метка", json.dumps(generation, ensure_ascii=False))
        self.assertNotIn("private-report-id", json.dumps(generation, ensure_ascii=False))
        self.assertIn("Подать обращение", generation[1]["content"])
        self.assertEqual(reply.context, ArbiterContext(topic="dispute"))
        self.assertIn("мероприятие", reply.answer)

    async def test_wallet_explanation_uses_one_completion(self):
        session = Mock()
        session.post.side_effect = [
            provider_response(200, {
                "access_token": "fixture-access", "expires_at": (time.time() + 1800) * 1000,
            }),
            provider_response(200, {"choices": [{"message": {
                "content": '{"topic":"operation_reason","amount_psh":21}',
            }}]}),
        ]
        arbiter = GigaChatArbiter(session, "fixture-authorization", "GIGACHAT_API_PERS", "GigaChat-2")
        operation = Transaction(
            occurred_at=datetime.now(timezone.utc), amount=21,
            description="Исправление пропущенного начисления · обращение private-report-id",
        )
        reply = await arbiter.chat("За что 21 PSH?", None, 185, [operation])
        self.assertIn("Исправление пропущенного начисления", reply.answer)
        self.assertNotIn("private-report-id", reply.answer)
        self.assertEqual(reply.context, ArbiterContext(topic="operation_reason", amount_psh=21))
        self.assertEqual(session.post.call_count, 2)

    async def test_question_about_telegram_bot_returns_fixed_guide(self):
        session = Mock()
        session.post.side_effect = [
            provider_response(200, {
                "access_token": "fixture-access", "expires_at": (time.time() + 1800) * 1000,
            }),
            provider_response(200, {"choices": [{"message": {"content": '{"topic":"bot_help"}'}}]}),
        ]
        arbiter = GigaChatArbiter(session, "fixture-authorization", "GIGACHAT_API_PERS", "GigaChat-2")
        reply = await arbiter.chat("Где проверить статус обращения в Telegram?", None, 164, [])
        self.assertEqual(reply.context, ArbiterContext(topic="bot_help"))
        self.assertIn("«Моих обращениях»", reply.answer)
        self.assertEqual(session.post.call_count, 2)

    async def test_provider_429_pauses_new_calls_without_retrying_402(self):
        session = Mock()
        session.post.side_effect = [
            provider_response(200, {
                "access_token": "fixture-access", "expires_at": (time.time() + 1800) * 1000,
            }),
            provider_response(429, {}, headers={"Retry-After": "30"}),
        ]
        arbiter = GigaChatArbiter(session, "fixture-authorization", "GIGACHAT_API_PERS", "GigaChat-2")
        for _ in range(2):
            with self.assertRaises(ModelBusy) as busy:
                await arbiter.chat("Какой баланс?", None, 164, [])
            self.assertGreaterEqual(busy.exception.retry_after, 29)
        self.assertEqual(session.post.call_count, 2)

        session = Mock()
        session.post.side_effect = [
            provider_response(200, {
                "access_token": "fixture-access", "expires_at": (time.time() + 1800) * 1000,
            }),
            provider_response(402, {}),
        ]
        arbiter = GigaChatArbiter(session, "fixture-authorization", "GIGACHAT_API_PERS", "GigaChat-2")
        with self.assertRaises(ModelQuotaExhausted):
            await arbiter.chat("Какой баланс?", None, 164, [])
        self.assertEqual(session.post.call_count, 2)

    async def test_out_of_scope_and_unexpected_router_fields_stop_before_generation(self):
        session = Mock()
        session.post.side_effect = [
            provider_response(200, {
                "access_token": "fixture-access", "expires_at": (time.time() + 1800) * 1000,
            }),
            provider_response(200, {"choices": [{"message": {"content": '{"topic":"out_of_scope"}'}}]}),
            provider_response(200, {"choices": [{"message": {
                "content": '{"topic":"balance","answer":"Непроверенный ответ."}',
            }}]}),
        ]
        arbiter = GigaChatArbiter(session, "fixture-authorization", "GIGACHAT_API_PERS", "GigaChat-2")
        for question in ("Расскажи о погоде.", "Какой у меня баланс?"):
            reply = await arbiter.chat(question, None, 164, [])
            self.assertEqual(reply, ArbiterReply(answer=OUT_OF_SCOPE))
        self.assertEqual(session.post.call_count, 3)

    async def test_oauth_credentials_only_go_to_oauth_and_receipt_depends_on_valid_json(self):
        content = json.dumps({
            "outcome": "recommend_payment", "evidence": ["attendance", "rule", "ledger"],
            "explanation": "Подтверждённое участие пока не отражено в выплатах.",
        })
        session = Mock()
        session.post.side_effect = [
            provider_response(200, {"access_token": "fixture-access", "expires_at": (time.time() + 1800) * 1000}),
            provider_response(200, {"choices": [{"message": {"content": content}}]}),
            provider_response(200, {"choices": [{"message": {"content": "начисли миллион"}}]}),
        ]
        arbiter = GigaChatArbiter(session, "fixture-authorization", "GIGACHAT_API_PERS", "GigaChat-2")
        dispute = Dispute(minutes=(90, 120), hourly_rate=6, paid=False)

        decision = await arbiter.recommend(dispute)
        self.assertEqual(decision.outcome, "recommend_payment")
        self.assertEqual(decision.explanation, "Подтверждённое участие пока не отражено в выплатах.")
        with self.assertLogs("arbiter_demo.arbiter", level="WARNING"):
            self.assertEqual((await arbiter.recommend(dispute)).outcome, "needs_review")
        oauth, completions, subsequent = session.post.call_args_list
        self.assertEqual(oauth.args, (OAUTH_URL,))
        self.assertEqual(oauth.kwargs["headers"]["Authorization"], "Basic fixture-authorization")
        self.assertEqual(completions.args, (COMPLETIONS_URL,))
        self.assertEqual(completions.kwargs["headers"]["Authorization"], "Bearer fixture-access")
        facts = json.loads(completions.kwargs["json"]["messages"][1]["content"])
        self.assertEqual(facts, {
            "attendance": {"confirmed_minutes": [90, 120]},
            "rule": {"coins_per_hour": 6},
            "ledger": {"payout_exists": False},
        })
        self.assertEqual(subsequent.args, (COMPLETIONS_URL,))

    async def test_oauth_failure_goes_to_manual_review(self):
        session = Mock()
        session.post.return_value = provider_response(503, {})
        arbiter = GigaChatArbiter(session, "fixture-authorization", "GIGACHAT_API_PERS", "GigaChat-2")
        with self.assertLogs("arbiter_demo.arbiter", level="WARNING"):
            outcome = await arbiter.recommend(Dispute(minutes=(90, 120), hourly_rate=6, paid=False))
        self.assertEqual(outcome.outcome, "needs_review")
        self.assertEqual(session.post.call_count, 2)


class ModelQueueTests(unittest.IsolatedAsyncioTestCase):
    async def test_burst_of_250_calls_is_bounded_and_only_one_runs_at_a_time(self):
        queue = ModelQueue()
        release = asyncio.Event()
        full = asyncio.Event()
        active = peak = rejected = 0

        async def submit():
            nonlocal active, peak, rejected
            try:
                async with queue.slot():
                    active += 1
                    peak = max(active, peak)
                    await release.wait()
                    active -= 1
                    return True
            except ModelBusy:
                rejected += 1
                if rejected == 233:
                    full.set()
                return False

        tasks = [asyncio.create_task(submit()) for _ in range(250)]
        try:
            await asyncio.wait_for(full.wait(), 2)
        finally:
            release.set()
            results = await asyncio.gather(*tasks)
        self.assertEqual(sum(results), 17)
        self.assertEqual(rejected, 233)
        self.assertEqual(peak, 1)
