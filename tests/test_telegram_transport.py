import os
import ssl
import unittest
from unittest.mock import AsyncMock, patch

from aiohttp.resolver import ThreadedResolver

from tg_bot.transport import TelegramResolver, bot_session, login_connector


class TelegramTransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_default_is_direct(self):
        with patch.dict(os.environ, {"TELEGRAM_LOCAL_RELAY": "0"}):
            self.assertIsNone(bot_session())
            self.assertIsNone(login_connector())

    async def test_only_telegram_tls_and_no_rotation(self):
        with patch.object(ThreadedResolver, "resolve", AsyncMock(return_value=["direct"])):
            resolver = TelegramResolver()
            for host, port in (("api.telegram.org", 18446), ("oauth.telegram.org", 18447)):
                relay, direct = await resolver.resolve(host, 443)
                self.assertEqual((relay["hostname"], relay["host"], relay["port"], direct),
                                 (host, "127.0.0.1", port, "direct"))
            for host, port in (("api.telegram.org", 80), ("api.telegram.org.example", 443),
                               ("localhost", 4184)):
                self.assertEqual(await resolver.resolve(host, port), ["direct"])
        with patch.dict(os.environ, {"TELEGRAM_LOCAL_RELAY": "1"}):
            async with bot_session() as session:
                client = await session.create_session()
                self.assertFalse(client.connector.use_dns_cache)
                self.assertTrue(client.connector._ssl.check_hostname)
                self.assertEqual(client.connector._ssl.verify_mode, ssl.CERT_REQUIRED)
            async with login_connector() as connector:
                self.assertFalse(connector.use_dns_cache)
                self.assertTrue(connector._ssl)
