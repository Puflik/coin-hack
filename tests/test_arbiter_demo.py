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
from aiogram import Bot
from aiogram.types import Chat, Message, Update, User

from arbiter_demo.__main__ import gigachat_tls
from arbiter_demo.app import create_app
from arbiter_demo.arbiter import COMPLETIONS_URL, OAUTH_URL, OUT_OF_SCOPE, Decision, Dispute, GigaChatArbiter, StubArbiter
from test_handlers import RecordingSession
from tg_bot.backend import ArbiterContext, ArbiterReply, HttpBackend, Transaction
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

    async def post_report(self, key, *, user_id=101, chat_id=None, text="Пропущено начисление"):
        headers = BOT_HEADERS | {"Idempotency-Key": key}
        payload = {"telegram_user_id": user_id, "chat_id": user_id if chat_id is None else chat_id, "text": text}
        async with self.http.post(self.server.make_url("/api/v1/reports"), headers=headers, json=payload) as res:
            return res.status, await res.json()

    async def approve(self, report_id, headers=ADMIN_HEADERS):
        url = self.server.make_url(f"/api/v1/demo/reports/{report_id}/approve")
        async with self.http.post(url, headers=headers) as res:
            return res.status, await res.json()

    async def test_full_telegram_dispute_and_operator_approval(self):
        self.assertIn("Выберите действие", await self.send("/start"))
        self.assertIn("101", await self.send("/id"))
        self.assertIn("Учебный баланс: 164", await self.send("Баланс"))
        self.assertIn("Учебная история", await self.send("История"))
        self.assertIn("Опишите проблему", await self.send("Сообщить о проблеме"))
        reply = await self.send("Помогал на мероприятии, выплата не пришла.")
        self.assertIn("тестовая заглушка", reply)
        self.assertIn("начислить 21 PSH", reply)
        report_id = reply.splitlines()[0].split()[-1].rstrip(".")
        self.assertIn("Учебный баланс: 164", await self.send("Баланс"))
        self.assertEqual((await self.approve(report_id, headers=BOT_HEADERS))[0], 401)

        _, second = await self.post_report("second-appeal")
        attempts = await asyncio.gather(self.approve(report_id), self.approve(second["report_id"]))
        self.assertEqual(sorted(status for status, _ in attempts), [200, 409])
        winner = next(body for status, body in attempts if status == 200)
        self.assertEqual(winner["amount"], 21)
        self.assertEqual(await self.approve(winner["report_id"]), (200, winner))
        self.assertIn("Учебный баланс: 185", await self.send("Баланс"))
        self.assertEqual((await self.send("История")).count("+21"), 1)

        await self.send("Сообщить о проблеме")
        self.assertIn("уже есть в истории", await self.send("Проверьте начисление ещё раз."))

    async def test_three_accounts_have_independent_wallets_and_disputes(self):
        users = (101, 102, 103)
        balances = await asyncio.gather(*(self.send("Баланс", user_id=user_id) for user_id in users))
        for balance in balances:
            self.assertIn("Учебный баланс: 164", balance)

        await asyncio.gather(*(self.send("Сообщить о проблеме", user_id=user_id) for user_id in users))
        replies = await asyncio.gather(*(self.send("Коины не пришли.", user_id=user_id) for user_id in users))
        for reply in replies:
            self.assertIn("начислить 21 PSH", reply)
        report_ids = [reply.splitlines()[0].split()[-1].rstrip(".") for reply in replies]
        self.assertEqual(len(set(report_ids)), len(users))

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
                self.assertEqual(result["demo_review"]["outcome"], "needs_review")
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
                self.assertIn(f"Арбитр (GigaChat). {explanation}", reply)
                self.assertIn(action, reply)
                report_id = reply.splitlines()[0].split()[-1].rstrip(".")
                self.assertEqual((await self.approve(report_id))[0], approval_status)
        self.assertIn("Учебный баланс: 185", await self.send("Баланс"))

    async def test_arbiter_chat_uses_own_wallet_and_keeps_context_until_cancel(self):
        _, report = await self.post_report("wallet-seed")
        self.assertEqual((await self.approve(report["report_id"]))[0], 200)
        first_answer = "Учебный баланс 185 PSH, последнее начисление 21 PSH."
        self.arbiter.chat = AsyncMock(side_effect=[
            ArbiterReply(answer=first_answer, context=ArbiterContext(topic="balance")),
            ArbiterReply(answer="Это исправление пропущенного начисления."),
            ArbiterReply(answer="У вас 164 PSH."),
            ArbiterReply(answer="Для списания нужна операция на сервере."),
        ])

        self.assertIn("GigaChat определяет тему", await self.send("/arbiter"))
        first_question = "Какой у меня баланс?"
        self.assertEqual(await self.send(first_question), first_answer)
        self.assertIn("исправление", await self.send("А откуда последнее начисление?"))
        self.assertEqual(self.arbiter.chat.call_args.args[2], 185)
        self.assertEqual(
            self.arbiter.chat.call_args.args[1], ArbiterContext(topic="balance"),
        )
        self.assertEqual(self.arbiter.chat.call_args.args[3][0].amount, 21)

        await self.send("Арбитр", user_id=102)
        self.assertIn("164", await self.send("А у меня?", user_id=102))
        self.assertEqual(self.arbiter.chat.call_args.args[1:3], (None, 164))
        self.assertIn("завершён", await self.send("/cancel"))
        await self.send("/arbiter")
        self.assertIn("нужна операция", await self.send("Спиши 100 PSH."))
        self.assertEqual(self.arbiter.chat.call_args.args[1:3], (None, 185))
        await self.send("/cancel")
        self.assertIn("Учебный баланс: 185", await self.send("Баланс"))


def provider_response(status, body):
    response = Mock(status=status, json=AsyncMock(return_value=body))
    return MagicMock(__aenter__=AsyncMock(return_value=response), __aexit__=AsyncMock(return_value=False))


class GigaChatTests(unittest.IsolatedAsyncioTestCase):
    def test_tls_loads_the_bundled_root_without_an_environment_override(self):
        with patch.dict(os.environ, {"GIGACHAT_CA_PEM": ""}):
            context = gigachat_tls()
        trusted_fingerprints = {sha256(cert).hexdigest() for cert in context.get_ca_certs(binary_form=True)}
        self.assertIn("d26d2d0231b7c39f92cc738512ba54103519e4405d68b5bd703e9788ca8ecf31", trusted_fingerprints)

    async def test_only_server_facts_reach_the_answer_model(self):
        question = "Откуда 21 PSH? Контрольная метка участника."
        session = Mock()
        session.post.side_effect = [
            provider_response(200, {
                "access_token": "fixture-access", "expires_at": (time.time() + 1800) * 1000,
            }),
            provider_response(200, {"choices": [{"message": {
                "content": '{"topic":"operation_reason","amount_psh":21}',
            }}]}),
            provider_response(200, {"choices": [{"message": {
                "content": "Начисление 21 PSH исправляет пропущенную выплату.",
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
        self.assertIn("Исправление пропущенного начисления", generation[1]["content"])
        self.assertEqual(reply.context, ArbiterContext(topic="operation_reason", amount_psh=21))
        self.assertIn("21 PSH", reply.answer)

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
        self.assertEqual(session.post.call_count, 1)
