import argparse
import asyncio
import logging
import os
import re
import ssl
from dataclasses import dataclass
from pathlib import Path

from aiohttp import ClientError, ClientSession, ClientTimeout, TCPConnector, web
from yarl import URL

from .app import create_app
from .arbiter import CLOUDRU_DEFAULT_MODEL, LOCAL_DEFAULT_MODEL, CloudRuArbiter, GigaChatArbiter, LocalArbiter, StubArbiter
from .traffic import ModelQueue


class StartupError(Exception):
    """Безопасное сообщение об ошибке запуска."""


def required_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise StartupError(f"Задайте переменную {name}.")
    return value


def integer_env(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.environ.get(name, str(default)))
        if minimum <= value <= maximum:
            return value
    except ValueError:
        pass
    raise StartupError(f"В {name} укажите целое число от {minimum} до {maximum}.")


@dataclass(frozen=True, repr=False)
class Settings:
    api_token: str
    admin_token: str
    mode: str
    credentials: str = ""
    scope: str = ""
    model: str = ""
    concurrency: int = 1
    queue_size: int = 16
    wait_seconds: int = 5
    requests_per_minute: int = 0
    local_url: URL | None = None
    pshik_token: str = ""
    fallback_url: URL | None = None
    fallback_model: str = ""
    fallback_key: str = ""
    chat_token: str = ""

    @classmethod
    def from_env(cls) -> "Settings":
        api_token = required_env("HACK_COIN_API_TOKEN")
        admin_token = required_env("HACK_COIN_DEMO_ADMIN_TOKEN")
        if api_token == admin_token:
            raise StartupError("Для бота и оператора нужны разные токены.")
        pshik_token = os.environ.get("PSH_ARBITER_TOKEN", "").strip()
        if pshik_token and (len(pshik_token) < 32 or pshik_token in {api_token, admin_token}):
            raise StartupError("PSH_ARBITER_TOKEN должен содержать не менее 32 символов и отличаться от других токенов.")
        chat_token = os.environ.get("PSH_CHAT_TOKEN", "").strip()
        if chat_token and (len(chat_token) < 32 or chat_token in {api_token, admin_token, pshik_token}):
            raise StartupError("Для PSH_CHAT_TOKEN нужен отдельный ключ длиной не менее 32 символов.")
        mode = os.environ.get("HACK_COIN_ARBITER", "stub")
        if mode == "stub":
            return cls(api_token, admin_token, mode, pshik_token=pshik_token, chat_token=chat_token)
        local_url = None
        if mode == "gigachat":
            credentials = required_env("GIGACHAT_CREDENTIALS")
            model = os.environ.get("GIGACHAT_MODEL", "GigaChat-2")
        elif mode == "cloudru":
            credentials = required_env("CLOUDRU_API_KEY")
            model = os.environ.get("CLOUDRU_MODEL", CLOUDRU_DEFAULT_MODEL)
        elif mode == "local":
            credentials = os.environ.get("LOCAL_LLM_API_KEY", "").strip()
            model = os.environ.get("LOCAL_LLM_MODEL", LOCAL_DEFAULT_MODEL)
            local_url = URL(required_env("LOCAL_LLM_URL"))
            if (
                local_url.scheme not in {"http", "https"} or not local_url.host
                or local_url.user is not None or local_url.query_string or local_url.fragment
                or not local_url.path.rstrip("/").endswith("/v1")
            ):
                raise StartupError("Укажите в LOCAL_LLM_URL базовый адрес HTTP(S) с путём /v1.")
        else:
            raise StartupError("В HACK_COIN_ARBITER укажите stub, gigachat, cloudru или local.")
        fallback = None
        if mode == "local" and os.getenv("LOCAL_LLM_FALLBACK_URL", "").strip():
            fallback = URL(required_env("LOCAL_LLM_FALLBACK_URL"))
            if (fallback.scheme not in {"http", "https"} or not fallback.host or fallback.user is not None
                    or fallback.query_string or fallback.fragment or not fallback.path.rstrip("/").endswith("/v1")
                    or fallback == local_url):
                raise StartupError("Проверьте адрес резервной модели LOCAL_LLM_FALLBACK_URL.")
        prefix = {"local": "LOCAL_LLM", "gigachat": "GIGACHAT", "cloudru": "CLOUDRU"}[mode]
        return cls(
            api_token, admin_token, mode, credentials,
            os.environ.get("GIGACHAT_SCOPE", "GIGACHAT_API_PERS"),
            model,
            concurrency=integer_env(prefix + "_CONCURRENCY", 1, 1, 100),
            queue_size=integer_env(prefix + "_QUEUE_SIZE", 16, 0, 1000),
            wait_seconds=integer_env(prefix + "_WAIT_SECONDS", 20 if mode == "local" else 5, 1, 120),
            requests_per_minute=integer_env(prefix + "_REQUESTS_PER_MINUTE", 2 if mode == "gigachat" else 0, 0, 10000),
            local_url=local_url, fallback_url=fallback,
            fallback_model=os.getenv("LOCAL_LLM_FALLBACK_MODEL") or model,
            fallback_key=os.getenv("LOCAL_LLM_FALLBACK_API_KEY", "").strip(),
            pshik_token=pshik_token, chat_token=chat_token,
        )


def gigachat_tls() -> ssl.SSLContext:
    context = ssl.create_default_context()
    if pem := os.environ.get("GIGACHAT_CA_PEM"):
        try:
            context.load_verify_locations(cadata=pem)
        except (ssl.SSLError, ValueError):
            raise StartupError("В GIGACHAT_CA_PEM ожидаются сертификаты в формате PEM.") from None
    else:
        try:
            context.load_verify_locations(cafile=Path(__file__).with_name("russian_trusted_root_ca.pem"))
        except OSError:
            raise StartupError("Не удалось загрузить корневой сертификат GigaChat из поставки.") from None
    return context


async def configured_app(settings: Settings) -> web.Application:
    options = dict(api_token=settings.api_token, admin_token=settings.admin_token, pshik_token=settings.pshik_token,
                   chat_token=settings.chat_token)
    if settings.mode == "stub":
        return create_app(StubArbiter(), **options)

    connector = TCPConnector(ssl=gigachat_tls()) if settings.mode == "gigachat" else None
    session = ClientSession(timeout=ClientTimeout(total=10), connector=connector)
    queue = ModelQueue(
        concurrency=settings.concurrency, queue_size=settings.queue_size, wait_seconds=settings.wait_seconds,
        requests_per_minute=settings.requests_per_minute,
    )
    if settings.mode == "cloudru":
        arbiter = CloudRuArbiter(session, settings.credentials, settings.model, queue=queue)
    elif settings.local_url is not None:
        arbiter = LocalArbiter(session, settings.local_url, settings.credentials, settings.model, queue=queue)
        if settings.fallback_url:
            arbiter.fallback = LocalArbiter(session, settings.fallback_url, settings.fallback_key,
                                            settings.fallback_model, queue=queue)
    else:
        arbiter = GigaChatArbiter(session, settings.credentials, settings.scope, settings.model, queue=queue)
    app = create_app(arbiter, **options)

    async def close_session(_app: web.Application) -> None:
        await session.close()

    app.on_cleanup.append(close_session)
    return app


async def approve(report_id: str) -> None:
    if not re.fullmatch(r"[a-f0-9]{32}", report_id):
        raise StartupError("Укажите номер учебного обращения из Telegram.")
    token = required_env("HACK_COIN_DEMO_ADMIN_TOKEN")
    try:
        async with ClientSession(timeout=ClientTimeout(total=30)) as session:
            async with session.post(
                f"http://127.0.0.1:8080/api/v1/demo/reports/{report_id}/approve",
                headers={"Authorization": f"Bearer {token}"},
                allow_redirects=False,
            ) as response:
                result = await response.json()
                if response.status != 200:
                    reasons = {
                        "unauthorized": "Проверьте токен оператора.",
                        "report_not_found": "Учебное обращение не найдено.",
                        "already_paid": "Начисление за это участие уже есть.",
                        "review_required": "Обращение требует ручной проверки. Начисление не проведено.",
                    }
                    raise StartupError(reasons.get(result.get("code"), "Сервер отклонил подтверждение."))
                print(f"Учебное начисление подтверждено. +{result['amount']} PSH. Баланс {result['balance']} PSH.")
    except (ClientError, asyncio.TimeoutError, ValueError, KeyError, TypeError, AttributeError):
        raise StartupError("Ответ сервера на подтверждение не получен или повреждён.") from None


def main() -> None:
    parser = argparse.ArgumentParser(description="Учебный сервер «Хакатон-койна»")
    subcommands = parser.add_subparsers(dest="command")
    subcommands.add_parser("serve")
    operator = subcommands.add_parser("approve")
    operator.add_argument("report_id")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    try:
        if args.command == "approve":
            asyncio.run(approve(args.report_id))
            return
        settings = Settings.from_env()
        logging.info("Учебный сервер запускается. Режим арбитра %s.", settings.mode)
        web.run_app(
            configured_app(settings), host=os.environ.get("HACK_COIN_DEMO_HOST", "127.0.0.1"),
            port=8080, access_log=None, print=None,
        )
    except StartupError as exc:
        raise SystemExit(str(exc)) from None


if __name__ == "__main__":
    main()
