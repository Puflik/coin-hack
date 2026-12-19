import os
import re
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from aiohttp.test_utils import TestClient, TestServer
from yarl import URL

from tg_bot.__main__ import Settings, StartupError
from tg_bot.backend import BackendUnavailable, LinkRejected

try:
    import jwt
    from cryptography.hazmat.primitives.asymmetric import rsa
except ImportError:
    jwt = None

ORIGIN = "https://pshik.example"
SESSION = "a" * 64
HEADERS = {"Origin": ORIGIN}


class LoginConfiguration(unittest.TestCase):
    def test_explicit_opt_in_and_no_secrets_in_repr(self):
        env = dict(TELEGRAM_BOT_TOKEN="token", HACK_COIN_BACKEND="pshik", HACK_COIN_API_TOKEN="k"*32,
                   HACK_COIN_API_URL="http://127.0.0.1:4184")
        with patch.dict(os.environ, env, clear=True):
            self.assertFalse(Settings.from_env().login_origin)
            os.environ["TELEGRAM_LOGIN_SECRET"] = "private-value"
            for value in ["", "http://example.org", ORIGIN + "/wallet", ORIGIN + "?x=y", "https://user@ph.org"]:
                os.environ["PSH_TELEGRAM_ORIGIN"] = value
                with self.assertRaises(StartupError):
                    Settings.from_env()
            os.environ["PSH_TELEGRAM_ORIGIN"] = ORIGIN
            for value in ["", "k"*32, "short"]:
                os.environ["PSH_TELEGRAM_LINK_TOKEN"] = value
                with self.assertRaises(StartupError):
                    Settings.from_env()
            os.environ["PSH_TELEGRAM_LINK_TOKEN"] = "l"*32
            settings = Settings.from_env()
            self.assertNotIn("l"*32, repr(settings))
            self.assertEqual(settings.login_origin, ORIGIN)
            self.assertNotIn("private-value", repr(settings))
            os.environ["HACK_COIN_BACKEND"] = "stub"
            with self.assertRaises(StartupError):
                Settings.from_env()


@unittest.skipUnless(jwt, "Install tg_bot/requirements-login.txt to test Telegram Login")
class LoginFlow(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from tg_bot.login import create_login_app
        from tg_bot.oidc import Identity
        self.link = AsyncMock()
        self.welcome = AsyncMock(return_value=True)
        self.provider = MagicMock()
        self.provider.begin.side_effect = lambda state, notify: (
            URL("https://oauth.telegram.org/auth").with_query(state=state), "verifier")
        self.provider.exchange = AsyncMock(return_value=Identity(101, "<script>", True))
        app = create_login_app(ORIGIN, self.provider, self.link, self.welcome, "pshik_test_bot")
        self.client = TestClient(TestServer(app))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def start(self, notify=True):
        response = await self.client.post("/telegram/start", headers=HEADERS, allow_redirects=False,
                                          cookies={"pshik_session": SESSION}, data={"notify": "yes" if notify else ""})
        self.assertEqual(response.status, 303)
        self.flow = {k: v.value for k,v in response.cookies.items()}
        cookie, = response.cookies.values()
        self.assertTrue(cookie["secure"] and cookie["httponly"])
        self.assertEqual(cookie["samesite"], "Lax")
        self.state = URL(response.headers["Location"]).query["state"]

    async def callback(self, **args):
        return await self.client.get("/telegram/callback", cookies=self.flow,
                                     params={"code": "private", "state": self.state, **args})

    async def ticket(self, notify=True):
        await self.start(notify)
        # No Strict wallet cookie on the cross-site callback.
        response = await self.callback()
        html = await response.text()
        self.assertEqual(response.status, 200)
        self.assertIn("&lt;script&gt;", html)
        self.assertNotIn("private", html)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.link.assert_not_awaited()
        return re.search('name="ticket" value="([^"]+)"', html)[1]

    async def finish(self, ticket, session=SESSION, origin=ORIGIN):
        return await self.client.post("/telegram/confirm", cookies={**self.flow, "pshik_session": session},
                                      headers={"Origin": origin}, data={"ticket":ticket, "telegram_user_id": "999"})

    async def test_complete_once_even_when_callback_or_confirmation_is_replayed(self):
        ticket = await self.ticket()
        self.assertEqual((await self.callback()).status, 400)
        self.assertEqual((await self.finish(ticket, origin="https://other.example")).status, 400)
        self.assertIn("отправил", await (await self.finish(ticket)).text())
        self.assertEqual((await self.finish(ticket)).status, 400)
        self.provider.exchange.assert_awaited_once_with("private", "verifier", True)
        self.link.assert_awaited_once_with(SESSION, 101)
        self.welcome.assert_awaited_once_with(101)

    async def test_no_permission_no_delivery(self):
        text = await (await self.finish(await self.ticket(False))).text()
        self.assertIn("Открыть бота", text)
        self.assertIn("Telegram подключён", text)
        self.welcome.assert_not_awaited()
        self.link.assert_awaited_once()

    async def test_failed_delivery_does_not_repeat_binding(self):
        self.welcome.side_effect = TimeoutError
        text = await (await self.finish(await self.ticket())).text()
        self.assertIn("Telegram подключён", text)
        self.assertIn("https://t.me/pshik_test_bot", text)
        self.link.assert_awaited_once()

    async def test_invalid_state_cancel_missing_browser_and_wrong_session(self):
        self.assertEqual((await self.client.post("/telegram/start", headers=HEADERS)).status, 400)
        await self.start()
        self.assertEqual((await self.callback(state="other")).status, 400)
        self.assertEqual((await self.client.get("/telegram/callback", params={"state":self.state,"code":"x"})).status, 400)
        self.assertEqual((await self.callback(error="access_denied")).status, 400)
        self.assertEqual((await self.callback()).status, 400)
        self.provider.exchange.assert_not_awaited()
        ticket = await self.ticket()
        self.assertEqual((await self.finish(ticket, session="b"*64)).status, 400)
        self.link.assert_not_awaited()
        self.welcome.assert_not_awaited()

    async def test_expiry_duplicate_and_backend_failure(self):
        with patch("tg_bot.login.TTL", 0):
            await self.start()
            self.assertEqual((await self.callback()).status, 400)
        for error, status in [(LinkRejected(already_linked=True),409), (BackendUnavailable(),502)]:
            self.link.reset_mock()
            self.link.side_effect = error
            self.assertEqual((await self.finish(await self.ticket())).status, status)
            self.welcome.assert_not_awaited()

    async def test_issuer_failure_never_commits_or_reflects_secrets(self):
        await self.start()
        self.provider.exchange.side_effect = ValueError("private")
        response = await self.callback()
        self.assertEqual(response.status, 502)
        self.assertNotIn("private", await response.text())
        self.link.assert_not_awaited()

    async def test_local_pairing_only(self):
        from tg_bot.login import create_login_app
        from tg_bot.pairing import Pairings
        origin = "http://127.0.0.1:3000"
        env = dict(TELEGRAM_BOT_TOKEN="token", HACK_COIN_BACKEND="pshik", HACK_COIN_API_TOKEN="k"*32,
                   HACK_COIN_API_URL="http://pshik:4184", PSH_LOCAL_PAIRING="1",
                   PSH_TELEGRAM_LINK_TOKEN="z"*32, PSH_TELEGRAM_ORIGIN=origin)
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(Settings.from_env().login_origin, origin)
            os.environ["PSH_TELEGRAM_ORIGIN"] = "https://example.org"
            self.assertEqual(Settings.from_env().login_origin, "https://example.org")
            os.environ["PSH_TELEGRAM_ORIGIN"] = "http://example.org"
            with self.assertRaises(StartupError):
                Settings.from_env()
        app = create_login_app(origin, None, self.link, self.welcome, "pshik_test_bot", Pairings())
        async with TestClient(TestServer(app)) as client:
            landing = await (await client.get("/telegram/login")).text()
            self.assertNotIn("/telegram/start", landing)
            self.assertEqual((await client.post("/telegram/start")).status, 404)
            pair = await client.post("/telegram/pair", headers={"Origin": origin}, cookies={"pshik_session": SESSION})
            self.assertIn("start=pair_", await pair.text())
            self.assertTrue(pair.cookies["pshik_local_pair"]["httponly"])
            self.link.assert_not_awaited()

    async def test_bot_pair_is_single_use_and_needs_both_session_and_consent(self):
        from types import SimpleNamespace
        from tg_bot.login import create_login_app
        from tg_bot.pairing import Pairings, pair_request, pair_button
        backend = SimpleNamespace(pairings=Pairings())
        app = create_login_app(ORIGIN, self.provider, self.link, self.welcome, "pshik_test_bot", backend.pairings)
        async with TestClient(TestServer(app)) as client:
            response = await client.post("/telegram/pair", headers=HEADERS, cookies={"pshik_session": SESSION})
            html = await response.text()
            key = re.search("start=pair_([a-zA-Z0-9_-]+)", html)[1]
            self.assertNotIn(SESSION, html)
            flow = {k: v.value for k,v in response.cookies.items()}

            async def check(session=SESSION):
                return await client.post("/telegram/check", data={"key":key}, headers=HEADERS,
                                         cookies={**flow, "pshik_session":session})
            message = SimpleNamespace(from_user=SimpleNamespace(id=101, full_name="<Test>"), answer=AsyncMock(),
                                      chat=SimpleNamespace(id=101, type="private"))
            await pair_request(message, backend, key)
            data = message.answer.await_args.kwargs["reply_markup"].inline_keyboard[0][0].callback_data
            self.assertNotEqual(data, "pair:"+key)
            query = SimpleNamespace(data=data, message=message, from_user=SimpleNamespace(id=102), answer=AsyncMock())
            await pair_button(query, backend)
            self.assertNotIn("ticket", await (await check()).text())
            query.from_user = message.from_user
            await pair_button(query, backend)
            self.assertEqual((await check("b"*64)).status, 400)
            html = await (await check()).text()
            self.assertIn("&lt;Test&gt;",html)
            ticket = re.search('name="ticket" value="([^"]+)"',html)[1]
            self.assertEqual((await check()).status,400)
            self.link.assert_not_called()
            self.assertEqual((await client.post("/telegram/confirm",headers=HEADERS,data={"ticket":ticket},
                                              cookies={**flow,"pshik_session":SESSION})).status,200)
            self.link.assert_awaited_once_with(SESSION,101)

    async def test_inline_pair_requires_private_button_and_original_sender(self):
        from types import SimpleNamespace
        from tg_bot.pairing import Pairings, pair_request, pair_button
        backend = SimpleNamespace(pairings=Pairings())
        key = backend.pairings.create("session", "browser")
        item = backend.pairings.get(key)
        sender = SimpleNamespace(id=101, full_name="Test")
        msg = SimpleNamespace(from_user=sender, chat=SimpleNamespace(id=101, type="private"), answer=AsyncMock())
        await pair_request(msg, backend, key)
        buttons = msg.answer.await_args.kwargs["reply_markup"].inline_keyboard[0]
        query = SimpleNamespace(data="pair:"+key, message=None, inline_message_id="inline",
                                from_user=sender, answer=AsyncMock())
        await pair_button(query, backend)
        self.assertFalse(item.accepted)
        query.data = buttons[0].callback_data
        query.from_user = SimpleNamespace(id=102)
        await pair_button(query, backend)
        self.assertFalse(item.accepted)
        query.from_user = sender
        query.message = SimpleNamespace(chat=SimpleNamespace(id=101, type="group"))
        await pair_button(query, backend)
        self.assertFalse(item.accepted)
        query.message = None
        await pair_button(query, backend)
        self.assertTrue(item.accepted)
        await pair_button(query, backend)
        self.assertIn("Уже подтверждено", query.answer.await_args.args[0])
