import argparse
import asyncio
import logging
import os
import re
import ssl
from dataclasses import dataclass
from pathlib import Path

from aiohttp import ClientError, ClientSession, ClientTimeout, TCPConnector, web

from .app import create_app
from .arbiter import GigaChatArbiter, StubArbiter


class StartupError(Exception):
    """Безопасное сообщение об ошибке запуска."""


def required_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise StartupError(f"Задайте переменную {name}.")
    return value


@dataclass(frozen=True, repr=False)
class Settings:
    api_token: str
    admin_token: str
    arbiter_token: str
    mode: str
    credentials: str = ""
    scope: str = ""
    model: str = ""

    @classmethod
    def from_env(cls) -> "Settings":
        api_token = required_env("HACK_COIN_API_TOKEN")
        admin_token = required_env("HACK_COIN_DEMO_ADMIN_TOKEN")
        arbiter_token = required_env("PSH_ARBITER_TOKEN")
        if len({api_token, admin_token, arbiter_token}) != 3:
            raise StartupError("Для бота, оператора и арбитра нужны разные токены.")
        mode = os.environ.get("HACK_COIN_ARBITER", "stub")
        if mode == "stub":
            return cls(api_token, admin_token, arbiter_token, mode)
        if mode != "gigachat":
            raise StartupError("В HACK_COIN_ARBITER укажите stub или gigachat.")
        return cls(
            api_token, admin_token, arbiter_token, mode,
            required_env("GIGACHAT_CREDENTIALS"),
            os.environ.get("GIGACHAT_SCOPE", "GIGACHAT_API_PERS"),
            os.environ.get("GIGACHAT_MODEL", "GigaChat-2"),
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
    options = dict(api_token=settings.api_token, admin_token=settings.admin_token, arbiter_token=settings.arbiter_token)
    if settings.mode == "stub":
        return create_app(StubArbiter(), **options)

    session = ClientSession(timeout=ClientTimeout(total=10), connector=TCPConnector(ssl=gigachat_tls()))
    app = create_app(GigaChatArbiter(session, settings.credentials, settings.scope, settings.model), **options)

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
