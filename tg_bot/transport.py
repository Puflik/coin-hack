"""Optional PC transport. Forward TCP only, keeping Telegram's TLS name and CA checks."""
import os
import socket

from aiogram.client.session.aiohttp import AiohttpSession
from aiohttp import TCPConnector
from aiohttp.resolver import ThreadedResolver


class TelegramResolver(ThreadedResolver):
    ports = {"api.telegram.org": 18446, "oauth.telegram.org": 18447}

    async def resolve(self, host, port=0, family=socket.AF_INET):
        if host not in self.ports or port != 443 or family == socket.AF_INET6:
            return await super().resolve(host, port, family)
        relay = dict(hostname=host, host="127.0.0.1", port=self.ports[host],
                     family=socket.AF_INET, proto=socket.IPPROTO_TCP, flags=socket.AI_NUMERICHOST)
        try:
            direct = await super().resolve(host, port, family)
        except OSError:
            direct = []
        # TCP connect fallback only. Never replay a Telegram API request.
        return [relay, *direct]


def relay_enabled():
    return os.environ.get("TELEGRAM_LOCAL_RELAY") == "1"


def bot_session():
    if not relay_enabled():
        return None
    session = AiohttpSession()
    # aiogram 3.25 creates its own connector. Retain its SSL context and limits.
    session._connector_init.update(resolver=TelegramResolver(), use_dns_cache=False)
    return session


def login_connector():
    return TCPConnector(resolver=TelegramResolver(), use_dns_cache=False) if relay_enabled() else None
