import asyncio
import logging
import os
import time
from dataclasses import dataclass

from aiohttp import ClientSession, ClientTimeout
from aiogram import Bot
from aiogram.exceptions import TelegramAPIError, TelegramRetryAfter
from aiogram.methods import SendMessage
from aiogram.utils.token import TokenValidationError
from yarl import URL

from .backend import Backend, HttpBackend, StubBackend
from .handlers import create_dispatcher

logger = logging.getLogger("tg_bot")


class TelegramSendPacer:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._next_send = 0.0

    async def __call__(self, make_request, bot, method):
        if not isinstance(method, SendMessage):
            return await make_request(bot, method)
        for attempt in range(2):
            async with self._lock:
                delay = self._next_send - time.monotonic()
                while delay > 0:
                    await asyncio.sleep(delay)
                    delay = self._next_send - time.monotonic()
                self._next_send = time.monotonic() + 1 / 25
            try:
                return await make_request(bot, method)
            except TelegramRetryAfter as exc:
                self._next_send = max(self._next_send, time.monotonic() + exc.retry_after)
                if attempt:
                    raise
                logger.warning("Telegram попросил паузу в отправке сообщений на %d с.", exc.retry_after)


def safe_log_record(record: logging.LogRecord) -> bool:
    if record.name == "tg_bot" or record.name.startswith("tg_bot."):
        return True
    if not record.name.startswith("aiogram.") or record.levelno < logging.ERROR:
        return False

    # Ошибки библиотеки могут содержать URL с токеном и данные обновления.
    if record.msg == "Failed to fetch updates - %s: %s":
        record.msg = "Telegram не отдал обновления. Бот повторит запрос."
    else:
        record.msg = "Ошибка при обработке обновления Telegram."
    record.args = ()
    record.exc_info = None
    record.exc_text = None
    return True


def configure_logging() -> None:
    handler = logging.StreamHandler()
    handler.addFilter(safe_log_record)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        handlers=[handler],
    )


class StartupError(Exception):
    """Безопасное сообщение об ошибке запуска."""


@dataclass(frozen=True, repr=False)
class Settings:
    telegram_token: str
    server_url: URL | None
    server_token: str
    server_timeout: int = 5
    has_demo_cases: bool = False
    is_pshik: bool = False

    @classmethod
    def from_env(cls) -> "Settings":
        telegram_token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
        if not telegram_token:
            raise StartupError("Задайте переменную TELEGRAM_BOT_TOKEN.")

        mode = os.environ.get("HACK_COIN_BACKEND", "stub").strip().lower()
        if mode == "stub":
            return cls(telegram_token, None, "")
        if mode not in {"http", "pshik"}:
            raise StartupError("В HACK_COIN_BACKEND укажите stub, http или pshik.")

        server_url_error = "Укажите адрес HTTP(S) в HACK_COIN_API_URL без логина, пароля, запроса и фрагмента."
        try:
            server_url = URL(os.environ.get("HACK_COIN_API_URL", "").strip())
            if (
                server_url.scheme not in {"http", "https"} or not server_url.host
                or server_url.user is not None or server_url.query_string or server_url.fragment
            ):
                raise ValueError
        except ValueError:
            raise StartupError(server_url_error) from None
        try:
            server_timeout = int(os.environ.get("HACK_COIN_API_TIMEOUT", "40" if mode == "pshik" else "5"))
            if not 1 <= server_timeout <= 120:
                raise ValueError
        except ValueError:
            raise StartupError("В HACK_COIN_API_TIMEOUT укажите целое число от 1 до 120.") from None
        server_token = os.environ.get("HACK_COIN_API_TOKEN", "").strip()
        if mode == "pshik" and len(server_token) < 32:
            raise StartupError("Для API Пшика нужен HACK_COIN_API_TOKEN длиной не менее 32 символов.")
        return cls(
            telegram_token, server_url, server_token, server_timeout,
            has_demo_cases=os.environ.get("HACK_COIN_DEMO_CASES") == "1" and mode == "http",
            is_pshik=mode == "pshik",
        )


async def poll(bot: Bot, settings: Settings) -> None:
    if (await bot.get_webhook_info()).url:
        raise StartupError("У бота активен вебхук. Согласуйте способ запуска с владельцем бота.")

    logger.info("Telegram ответил. Бот ждёт сообщения.")
    if settings.server_url is None:
        await run_dispatcher(bot, StubBackend())
        return

    headers = {"Authorization": f"Bearer {settings.server_token}"} if settings.server_token else None
    async with ClientSession(timeout=ClientTimeout(total=settings.server_timeout), headers=headers) as session:
        await run_dispatcher(bot, HttpBackend(
            session, settings.server_url, has_demo_cases=settings.has_demo_cases, is_pshik=settings.is_pshik,
        ))


async def run_dispatcher(bot: Bot, backend: Backend) -> None:
    dispatcher = create_dispatcher(backend)
    await dispatcher.start_polling(
        bot, allowed_updates=dispatcher.resolve_used_update_types(), close_bot_session=False, tasks_concurrency_limit=64,
    )


async def run(settings: Settings) -> None:
    async with Bot(settings.telegram_token) as bot:
        bot.session.middleware(TelegramSendPacer())
        await poll(bot, settings)


def main() -> None:
    configure_logging()
    try:
        settings = Settings.from_env()
        logger.info("Бот запускается. Режим %s.", "stub" if settings.server_url is None else "http")
        asyncio.run(run(settings))
    except TokenValidationError:
        raise SystemExit("Проверьте формат TELEGRAM_BOT_TOKEN.") from None
    except TelegramAPIError:
        raise SystemExit("Не удалось подключиться к Telegram. Проверьте токен и доступ к сети.") from None
    except StartupError as exc:
        raise SystemExit(str(exc)) from None
    except KeyboardInterrupt:
        pass
    logger.info("Бот остановлен.")


if __name__ == "__main__":
    main()
