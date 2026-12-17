import asyncio
import logging
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import ClientSession, ClientTimeout, web
from aiohttp.test_utils import TestServer

from tg_bot.__main__ import Settings, StartupError, poll, safe_log_record
from tg_bot.backend import BackendError, BackendUnavailable, HttpBackend, ReportRejected


class HttpBackendTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.requests = []
        self.response = None
        self.release_response = None

        async def handle(request):
            body = await request.json() if request.method == "POST" else None
            self.requests.append((request.method, request.path, dict(request.query), body, request.headers))
            if self.release_response is not None:
                await self.release_response.wait()
            return self.response

        app = web.Application()
        app.router.add_route("*", "/{path:.*}", handle)
        self.server = TestServer(app)
        await self.server.start_server()
        self.addAsyncCleanup(self.server.close)
        session = ClientSession(timeout=ClientTimeout(total=1))
        self.addAsyncCleanup(session.close)
        self.client = HttpBackend(session, self.server.make_url("/service/"))

    async def submit(self):
        return await self.client.create_report(
            telegram_user_id=101, chat_id=201, text="Меня пропустили", request_id="telegram:1:201:7"
        )

    async def test_request_one_report_for_linked_user(self):
        self.response = web.json_response({"items": []})
        await self.client.get_reports(telegram_user_id=101, report_id="r-2")
        self.assertEqual(self.requests[-1][:3], (
            "GET", "/service/api/v1/reports", {"telegram_user_id": "101", "report_id": "r-2", "limit": "3"},
        ))

    async def test_report_programs_and_zero_id(self):
        self.response = web.json_response({"items": [{"id": 0, "title": "Фестиваль"}]})
        choices = await self.client.get_report_programs(telegram_user_id=101)
        self.assertEqual(choices.items[0].id, 0)
        self.assertEqual(self.requests[-1][:3], (
            "GET", "/service/api/v1/reports/programs", {"telegram_user_id": "101"},
        ))
        self.response = web.json_response({"report_id": "r", "status": "accepted"}, status=201)
        await self.client.create_report(telegram_user_id=101, chat_id=101, text="Нет выплаты",
                                        request_id="telegram:1:101:7", topic="reward", program=0)
        self.assertEqual(self.requests[-1][3]["program"], 0)
        self.response = web.json_response({"items": [{"id": True, "title": "Ошибочный ID"}]})
        with self.assertRaises(BackendError):
            await self.client.get_report_programs(telegram_user_id=101)

    async def test_balance_and_history_use_the_requested_user(self):
        self.response = web.json_response({"amount": 0})
        self.assertEqual((await self.client.get_balance(telegram_user_id=101)).amount, 0)
        self.assertEqual(self.requests[-1][:3], (
            "GET", "/service/api/v1/wallet/balance", {"telegram_user_id": "101"},
        ))
        self.response = web.json_response({"items": [{
            "occurred_at": "2026-12-01T10:00:00+05:00", "amount": -3, "description": "Списание",
        }]})
        history = await self.client.get_history(telegram_user_id=102)
        self.assertEqual(history.items[0].amount, -3)
        self.assertEqual(self.requests[-1][:3], (
            "GET", "/service/api/v1/wallet/history", {"telegram_user_id": "102", "limit": "10"},
        ))

    async def test_missing_data_and_invalid_responses_are_distinct(self):
        self.response = web.json_response({"code": "wallet_not_found"}, status=404)
        self.assertIsNone(await self.client.get_balance(telegram_user_id=101))
        self.response = web.json_response({"code": "route_not_found"}, status=404)
        with self.assertRaises(BackendError):
            await self.client.get_balance(telegram_user_id=101)
        self.response = web.json_response({"amount": "900"})
        with self.assertRaises(BackendError):
            await self.client.get_balance(telegram_user_id=101)
        self.response = web.json_response({"items": []})
        self.assertEqual((await self.client.get_history(telegram_user_id=101)).items, [])

    async def test_reports_require_accepted_receipt_and_send_idempotency_key(self):
        for status in (201, 200):
            self.response = web.json_response({"report_id": "r-1", "status": "accepted"}, status=status)
            self.assertEqual((await self.submit()).report_id, "r-1")
        self.assertEqual(self.requests[-1][:4], (
            "POST", "/service/api/v1/reports", {},
            {"telegram_user_id": 101, "chat_id": 201, "text": "Меня пропустили"},
        ))
        self.assertEqual(self.requests[-1][4]["Idempotency-Key"], "telegram:1:201:7")
        self.response = web.json_response({"status": "accepted"}, status=201)
        with self.assertRaises(BackendError):
            await self.submit()
        self.response = web.json_response({"report_id": "r-1", "status": "pending"}, status=201)
        with self.assertRaises(BackendError):
            await self.submit()

    async def test_rejection_rate_limit_and_server_error(self):
        self.response = web.json_response({"code": "invalid_report", "detail": "private data"}, status=422)
        with self.assertRaises(ReportRejected) as rejected:
            await self.submit()
        self.assertNotIn("private data", str(rejected.exception))
        for status in (429, 503):
            self.response = web.Response(status=status)
            with self.assertRaises(BackendUnavailable):
                await self.submit()

    async def test_transport_failure_is_unavailable(self):
        await self.server.close()
        with self.assertRaises(BackendUnavailable):
            await self.client.get_balance(telegram_user_id=101)

    async def test_server_timeout_is_unavailable(self):
        self.release_response = asyncio.Event()
        self.response = web.json_response({"amount": 12})
        try:
            async with ClientSession(timeout=ClientTimeout(total=0.1)) as session:
                slow_client = HttpBackend(session, self.server.make_url("/"))
                with self.assertRaises(BackendUnavailable):
                    await slow_client.get_balance(telegram_user_id=101)
        finally:
            self.release_response.set()


class StartupTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_startup_reads_retry_on_network_error(self):
        from aiogram.exceptions import TelegramNetworkError
        from aiogram.methods import GetMe, GetWebhookInfo, SendMessage
        from tg_bot.__main__ import TelegramSendPacer

        with patch("tg_bot.__main__.asyncio.sleep", new_callable=AsyncMock) as wait:
            for method in (GetMe(), GetWebhookInfo()):
                call = AsyncMock(side_effect=[TelegramNetworkError(method=method, message="offline"), "ok"])
                self.assertEqual(await TelegramSendPacer()(call, None, method), "ok")
                self.assertEqual(call.await_count, 2)
            self.assertEqual(wait.await_count, 2)
            offline = AsyncMock(side_effect=asyncio.TimeoutError)
            with self.assertRaises(StartupError):
                await TelegramSendPacer()(offline, None, GetMe())
            self.assertEqual(offline.await_count, 4)
            send = SendMessage(chat_id=101, text="test")
            call = AsyncMock(side_effect=TelegramNetworkError(method=send, message="unknown delivery"))
            with self.assertRaises(TelegramNetworkError):
                await TelegramSendPacer()(call, None, send)
            self.assertEqual(call.await_count, 1)

    def test_telegram_errors_are_logged_without_raw_exception_details(self):
        error = logging.LogRecord(
            "aiogram.dispatcher", logging.ERROR, __file__, 1,
            "Failed to fetch updates - %s: %s", ("NetworkError", "private URL"), None,
        )
        self.assertTrue(safe_log_record(error))
        self.assertIn("не отдал обновления", error.getMessage())
        self.assertNotIn("private URL", error.getMessage())
        self.assertIsNone(error.exc_info)

    def test_selects_backends_and_validates_settings(self):
        with patch.dict(os.environ, {"TELEGRAM_BOT_TOKEN": "test-token"}, clear=True):
            self.assertIsNone(Settings.from_env().server_url)
        with patch.dict(os.environ, {"TELEGRAM_BOT_TOKEN": "test-token", "HACK_COIN_BACKEND": "http"}, clear=True):
            with self.assertRaises(StartupError):
                Settings.from_env()
            with patch.dict(os.environ, {"HACK_COIN_API_URL": "https://example.invalid/team"}):
                self.assertEqual(Settings.from_env().server_url.host, "example.invalid")

    async def test_poll_stops_on_existing_webhook(self):
        bot = Mock(get_webhook_info=AsyncMock(return_value=SimpleNamespace(url="https://example.invalid")))
        with patch("tg_bot.__main__.run_dispatcher", new_callable=AsyncMock) as dispatcher:
            with self.assertRaises(StartupError):
                await poll(bot, Settings("test-token", None, ""))
            dispatcher.assert_not_awaited()
        bot.delete_webhook.assert_not_called()
        bot.set_webhook.assert_not_called()
