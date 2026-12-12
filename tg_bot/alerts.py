"""Opt-in reward alerts for the alpha API, which only exposes the last ten operations."""
import asyncio
import base64
import logging
import re
from contextlib import asynccontextmanager, suppress

from aiogram.exceptions import TelegramAPIError, TelegramForbiddenError
from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup

from .backend import BackendError, WalletNotLinked

logger = logging.getLogger(__name__)


def rewards(history):
    return {entry.tx: entry for entry in history.items if
            entry.kind == "reward" and entry.tx and entry.amount > 0}


def buttons(tx: str):
    key = base64.urlsafe_b64encode(bytes.fromhex(tx[2:])).decode().rstrip("=")
    return InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(text="Подробнее", callback_data="reward:info:" + key),
        InlineKeyboardButton(text="Оспорить", callback_data="reward:appeal:" + key),
    ]])


def parse_button(data: str):
    match = re.fullmatch(r"reward:(info|appeal):([\w-]{43})", data, re.ASCII)
    if not match:
        return None
    return match[1], "0x" + base64.urlsafe_b64decode(match[2] + "=").hex()


class RewardWatcher:
    """One reader per bot process. No history is sent at subscription time."""
    def __init__(self, bot, backend):
        self.bot = bot
        self.backend = backend
        self.seen: dict[int, set[str]] = {}
        self.slots = asyncio.Semaphore(4)

    async def enable(self, uid):
        if uid in self.seen:
            return
        history = await self.backend.get_history(telegram_user_id=uid)
        if history is None:
            raise WalletNotLinked
        self.seen.setdefault(uid, set(rewards(history)))

    def disable(self, uid):
        self.seen.pop(uid, None)

    async def check(self, uid):
        async with self.slots:
            seen = self.seen.get(uid)
            if seen is None:
                return
            try:
                history = await self.backend.get_history(telegram_user_id=uid)
                if history is None:
                    raise WalletNotLinked
                current = rewards(history)
                for tx, item in reversed(current.items()):
                    if tx in seen:
                        continue
                    balance = await self.backend.get_balance(telegram_user_id=uid)
                    if balance is None or self.seen.get(uid) is not seen:
                        return
                    await self.bot.send_message(
                        uid, f"Начислено +{item.amount} PSH за участие.\nБаланс — {balance.amount} PSH."
                        "\nОтключить уведомления — /notify_off", reply_markup=buttons(tx),
                    )
                    seen.add(tx)
                seen.intersection_update(current)
            except (WalletNotLinked, TelegramForbiddenError):
                if self.seen.get(uid) is seen:
                    self.disable(uid)
            except (BackendError, TelegramAPIError, TimeoutError):
                logger.warning("Не удалось проверить или доставить уведомление о начислении.")

    async def run(self):
        while True:
            await asyncio.sleep(60)
            ids = list(self.seen)
            for i in range(0, len(ids), 4):
                await asyncio.gather(*(self.check(uid) for uid in ids[i:i+4]))


@asynccontextmanager
async def watch_rewards(bot, backend):
    watcher = RewardWatcher(bot, backend)
    task = asyncio.create_task(watcher.run())
    try:
        yield watcher
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
