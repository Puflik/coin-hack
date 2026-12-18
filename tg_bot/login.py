"""Optional Telegram Login adapter. Only mount /telegram/ under the wallet origin."""
import hashlib
import logging
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from html import escape

from aiohttp import ClientSession, ClientTimeout, DummyCookieJar, web

from .transport import login_connector
from .backend import BackendError, LinkRejected
from .handlers import greet_linked
from .pairing import Pairings
from .oidc import Identity, TelegramLogin

TTL = 300
FLOW = "__Secure-pshik_tg"
logger = logging.getLogger(__name__)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


@dataclass(frozen=True, repr=False)
class Attempt:
    expires: float
    session: str
    browser: str
    verifier: str
    notify: bool
    identity: Identity | None = None


def page(title: str, body: str, status: int = 200):
    return web.Response(status=status, content_type="text/html", text=(
        '<!doctype html><html lang="ru"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<title>Пшик · Telegram</title><style>body{font:17px/1.5 system-ui;color:#192f26;'
        'background:#f3f8f6;margin:10vh auto;max-width:28em;padding:1.2em}h1{font-size:1.5em}'
        'button,a{font:inherit;color:#165c43}button{background:#166448;color:white;padding:.65em 1em;'
        'border:0;border-radius:.7em;cursor:pointer;margin:.6em 0}label{display:block}</style>'
        f'<main><b>Пшик · Telegram</b><h1>{title}</h1>{body}<p><a href="/">В кошелёк</a></p></main></html>'
    ))


def restart():
    return page("Подключение не завершено",
                'Войдите в исходный кошелёк и <a href="/telegram/login">начните заново</a>.', 400)


@web.middleware
async def protect(request, handler):
    try:
        response = await handler(request)
    except web.HTTPException as exc:
        response = web.Response(status=exc.status)
    except Exception:
        # Never log callback URLs, authorization codes, tokens or Telegram responses.
        logger.warning("Ошибка при подключении Telegram.")
        response = page("Не удалось проверить подключение", "Проверьте статус в боте и повторите позже.", 502)
    response.headers.update({
        "Cache-Control": "no-store", "Referrer-Policy": "strict-origin",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; "
                                   "base-uri 'none'; form-action 'self' https://oauth.telegram.org",
        "X-Content-Type-Options": "nosniff",
    })
    return response


def create_login_app(origin: str, provider, link, welcome, username: str, pairings=None):
    app = web.Application(middlewares=[protect], client_max_size=2048)
    secure = origin.startswith("https://")
    flow = FLOW if secure else "pshik_local_pair"
    pending: dict[str, Attempt] = {}
    bot_link = f'<a href="https://t.me/{escape(username)}">Открыть бота</a>'

    def wallet(request):
        value = request.cookies.get("pshik_session", "")
        return value if re.fullmatch("[a-f0-9]{64}", value) else ""

    def consume(key, request):
        attempt = pending.get(key)
        if not attempt or attempt.expires <= time.monotonic() or not secrets.compare_digest(
            attempt.browser, digest(request.cookies.get(flow, ""))
        ):
            return None
        return pending.pop(key)

    alternative = (
        '<form method="post" action="/telegram/pair"><button>Подключить через бота</button></form>'
        if pairings is not None else ""
    )

    async def pair(request):
        if request.headers.get("Origin") != origin or not wallet(request):
            return restart()
        browser = secrets.token_urlsafe(32)
        key = pairings.create(digest(wallet(request)), digest(browser))
        if not key:
            raise web.HTTPTooManyRequests()
        response = page("Подключить через бота", (
            '<p>Откройте бота, нажмите «Старт» и подтвердите запрос. Затем вернитесь в эту вкладку в течение пяти минут.</p>'
            f'<a target="_blank" rel="noopener noreferrer" href="https://t.me/{escape(username)}?start=pair_{key}">Открыть бота</a>'
            '<form method="post" action="/telegram/check">'
            f'<input type="hidden" name="key" value="{key}"><button>Проверить аккаунт</button></form>'
        ))
        response.set_cookie(flow, browser, secure=secure, httponly=True, samesite="Lax", path="/telegram/", max_age=TTL)
        return response

    async def check(request):
        if request.headers.get("Origin") != origin or not wallet(request):
            return restart()
        key = (await request.post()).get("key", "")
        item = pairings.get(key)
        if not item or item.session != digest(wallet(request)) or item.browser != digest(request.cookies.get(flow, "")):
            return restart()
        if not item.accepted:
            return page("Ждём подтверждения в боте", '<form method="post" action="/telegram/check">'
                        f'<input type="hidden" name="key" value="{key}"><button>Проверить аккаунт</button></form>')
        pairings.items.pop(key)
        return review(Attempt(item.expires, item.session, item.browser, "", False), Identity(item.candidate, item.name, False))

    async def landing(request):
        if provider is None:
            return page("Подключить Telegram",
                        "<p>Войдите в кошелёк, подтвердите запрос в боте и вернитесь в эту вкладку.</p>" + alternative)
        return page("Подключить Telegram", (
            '<p>Откройте эту страницу в браузере, где вы вошли в свой кошелёк. '
            'Подтвердите аккаунт у Telegram. Код в чат отправлять не нужно.</p>'
            '<form method="post" action="/telegram/start"><label><input type="checkbox" '
            'name="notify" value="yes"> Получать приветствие и уведомления о начислениях</label>'
            '<button>Подключить Telegram</button></form>' + alternative
        ))

    async def start(request):
        if request.headers.get("Origin") != origin or not wallet(request):
            return restart()
        notify = (await request.post()).get("notify") == "yes"
        now = time.monotonic()
        for key in [k for k, v in pending.items() if v.expires <= now]:
            del pending[key]
        if len(pending) >= 1024:
            raise web.HTTPTooManyRequests()
        state, browser = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        url, verifier = provider.begin(state, notify)
        pending[state] = Attempt(now + TTL, digest(wallet(request)), digest(browser), verifier, notify)
        response = web.Response(status=303, headers={"Location": str(url)})
        response.set_cookie(flow, browser, secure=secure, httponly=True, samesite="Lax",
                            path="/telegram/", max_age=TTL)
        return response

    async def callback(request):
        query = request.query
        if len(query.getall("state", [])) != 1:
            return restart()
        attempt = consume(query["state"], request)
        if not attempt or attempt.identity or "error" in query or len(query.getall("code", [])) != 1:
            return restart()
        if not 0 < len(query["code"]) <= 2048:
            return restart()
        try:
            identity = await provider.exchange(query["code"], attempt.verifier, attempt.notify)
        except Exception as exc:
            stage = getattr(exc, "stage", "exchange")
            logger.warning("Telegram Login failed at %s (%s)", stage, type(exc).__name__)
            return page("Telegram не подтвердил вход",
                        "Попробуйте ещё раз в том же браузере или подключитесь через бота. "
                        '<a href="/telegram/login">Повторить вход</a>' + alternative, 502)
        return review(attempt, identity)

    def review(attempt, identity):
        for key in [k for k, v in pending.items() if v.expires <= time.monotonic()]:
            del pending[key]
        if len(pending) >= 1024 or attempt.expires <= time.monotonic():
            return restart()
        ticket = secrets.token_urlsafe(32)
        pending[ticket] = Attempt(attempt.expires, attempt.session, attempt.browser, "", attempt.notify, identity)
        # The wallet session cookie is SameSite=Strict and absent on a cross-site redirect.
        # The same-origin POST below brings it back and lets the user check the account.
        return page("Проверьте аккаунт Telegram", (
            f'<p><bdi>{escape(identity.name)}</bdi> · ID {identity.user_id}</p>'
            '<form method="post" action="/telegram/confirm">'
            f'<input type="hidden" name="ticket" value="{ticket}">'
            '<button>Привязать к моему кошельку</button></form>'
            '<a href="/telegram/login">Выбрать другой аккаунт</a>'
        ))

    async def confirm(request):
        if request.headers.get("Origin") != origin or not wallet(request):
            return restart()
        attempt = consume((await request.post()).get("ticket", ""), request)
        if not attempt or not attempt.identity or not secrets.compare_digest(attempt.session, digest(wallet(request))):
            return restart()
        identity = attempt.identity
        try:
            await link(wallet(request), identity.user_id)
        except LinkRejected as exc:
            if exc.already_linked:
                return page("Аккаунт или кошелёк уже привязан", "Проверьте выбранный аккаунт Telegram.", 409)
            return restart()
        except BackendError:
            return page("Проверьте привязку в боте", "Сервер не подтвердил результат. " + bot_link, 502)
        delivered = False
        if attempt.notify and identity.notify:
            try:
                delivered = await welcome(identity.user_id)
            except Exception:
                logger.warning("Приветствие не доставлено. Привязка сохранена.")
        detail = "Бот отправил вам сообщение." if delivered else "Откройте бота и нажмите «Старт»."
        response = page("Telegram подключён", f"<p>{detail}</p>{bot_link}")
        response.del_cookie(flow, path="/telegram/", secure=secure, httponly=True, samesite="Lax")
        return response

    if pairings is not None:
        app.router.add_post("/telegram/pair", pair)
        app.router.add_post("/telegram/check", check)
    app.router.add_get("/telegram/login", landing)
    if provider is not None:
        app.router.add_post("/telegram/start", start)
        app.router.add_get("/telegram/callback", callback, allow_head=False)
    app.router.add_post("/telegram/confirm", confirm)
    return app


async def link_fastify(http, api_url, origin, session_id, user_id, token):
    async with http.post(api_url / "api/v1/links/confirm", allow_redirects=False,
                         headers={"Origin": origin, "Authorization": f"Bearer {token}"},
                         cookies={"pshik_session": session_id},
                         json={"telegram_user_id": user_id, "chat_id": user_id}) as response:
        if response.status == 409:
            raise LinkRejected(already_linked=True)
        if response.status in {401, 403}:
            raise LinkRejected
        if response.status != 200 or (await response.json()).get("linked") is not True:
            raise BackendError


@asynccontextmanager
async def login_server(bot, backend, settings, watcher):
    origin = settings.login_origin
    me = await bot.get_me()
    async with ClientSession(timeout=ClientTimeout(total=10), cookie_jar=DummyCookieJar(),
                             connector=login_connector()) as http:
        provider = (TelegramLogin(http, str(me.id), settings.login_secret, origin + "/telegram/callback")
                    if settings.login_secret else None)

        async def link(session_id, user_id):
            await link_fastify(http, settings.server_url, os.getenv("PSH_API_ORIGIN", origin), session_id, user_id, settings.link_token)

        async def welcome(user_id):
            delivered = await greet_linked(bot, backend, user_id)
            if delivered:
                try:
                    await watcher.enable(user_id)
                except BackendError:
                    logger.warning("Не удалось включить уведомления. Доступна команда /notify_on.")
            return delivered

        backend.pairings = Pairings()
        runner = web.AppRunner(create_login_app(origin, provider, link, welcome, me.username, backend.pairings), access_log=None)
        await runner.setup()
        try:
            await web.TCPSite(runner, os.getenv("PSH_LOGIN_HOST", "127.0.0.1"), settings.login_port).start()
            logger.info("Вход Telegram доступен на локальном порту %d.", settings.login_port)
            yield
        finally:
            await runner.cleanup()
