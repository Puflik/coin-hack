"""Opt-in alerts with a persistent reward cursor per Telegram binding."""
import asyncio
import base64
import logging
import re
from contextlib import asynccontextmanager, suppress

from aiogram.exceptions import TelegramAPIError, TelegramForbiddenError
from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup

from .backend import BackendError, ReviewUnavailable, WalletNotLinked
from .reviews import ADVICE, render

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
        self.reviewers: dict[int, set[str]] = {}
        self.followed: set[tuple[int, str]] = set()

        self.durable = getattr(backend, "durable_alerts", False) is True
        self.cursor = getattr(backend, "reward_cursor", False) is True
        self.bindings = {}
        self.locks = {}
        self.dirty = set()

    def forget(self, uid):
        self.seen.pop(uid, None)
        self.reviewers.pop(uid, None)
        self.followed.difference_update([key for key in self.followed if key[0] == uid])
        self.bindings.pop(uid, None)
        self.dirty.discard(uid)

    async def restore(self):
        if not self.durable:
            return
        for item in await self.backend.subscriptions():
            uid, state = item.uid, item.subscriptions
            if uid in self.bindings:
                continue
            self.bindings[uid] = item.binding_id
            if "rewards" in state:
                self.seen[uid] = set(state["rewards"])
            if "reviews" in state:
                self.reviewers[uid] = set(state["reviews"])
            self.followed.update((uid, rid) for rid in state.get("followed", []))

    async def current(self, uid):
        if not self.durable:
            return
        try:
            binding = await self.backend.binding(uid)
        except WalletNotLinked:
            self.forget(uid)
            raise
        if self.bindings.setdefault(uid, binding) != binding:
            self.forget(uid)
            raise WalletNotLinked

    async def persist(self, uid):
        if not self.durable:
            return
        self.dirty.add(uid)
        async with self.locks.setdefault(uid, asyncio.Lock()):
            try:
                await self.current(uid)
                state = {}
                if uid in self.seen:
                    state["rewards"] = sorted(self.seen[uid])
                if uid in self.reviewers:
                    state["reviews"] = sorted(self.reviewers[uid])
                ids = sorted(rid for user, rid in self.followed if user == uid)
                if ids:
                    state["followed"] = ids
                await self.backend.save_alerts(uid, self.bindings[uid], state)
                self.dirty.discard(uid)
            except BackendError:
                logger.warning("Подписка не сохранена. Повтор при следующей проверке.")

    async def enable(self, uid):
        await self.current(uid)
        if uid in self.seen:
            return
        history = (await self.backend.reward_page(uid) if self.cursor else
                   await self.backend.get_history(telegram_user_id=uid))
        if history is None:
            raise WalletNotLinked
        self.seen.setdefault(uid, set(rewards(history)))
        await self.persist(uid)

    def disable(self, uid):
        self.seen.pop(uid, None)

    async def check(self, uid):
        async with self.slots:
            seen = self.seen.get(uid)
            if seen is None:
                return
            try:
                history = (await self.backend.reward_page(uid, after=next(iter(seen), "start"))
                           if self.cursor else await self.backend.get_history(telegram_user_id=uid))
                if history is None:
                    raise WalletNotLinked
                current = rewards(history)
                for tx, item in reversed(current.items()):
                    if tx in seen:
                        continue
                    balance = await self.backend.get_balance(telegram_user_id=uid)
                    if balance is None or self.seen.get(uid) is not seen:
                        return
                    await self.current(uid)
                    await self.bot.send_message(
                        uid, f"Начислено +{item.amount} PSH за участие.\nБаланс — {balance.amount} PSH."
                        "\nОтключить уведомления — /notify_off", reply_markup=buttons(tx),
                    )
                    if self.cursor:
                        seen.clear()
                    seen.add(tx)
                    await self.persist(uid)
                if not self.cursor:
                    seen.intersection_update(current)
            except (WalletNotLinked, TelegramForbiddenError):
                if self.seen.get(uid) is seen:
                    self.disable(uid)
                    await self.persist(uid)
            except (BackendError, TelegramAPIError, TimeoutError):
                logger.warning("Не удалось проверить или доставить уведомление о начислении.")

    async def check_result(self, uid, report_id):
        key = (uid, report_id)
        async with self.slots:
            if key not in self.followed:
                return
            try:
                batch = await self.backend.get_reports(telegram_user_id=uid, report_id=report_id)
                if len(batch.items) != 1 or batch.items[0].report_id != report_id:
                    self.followed.discard(key)
                    await self.persist(uid)
                    return
                report = batch.items[0]
                waiting = report.status in {"in_review", "needs_review"}
                if waiting and (report.team_answered is False or report.check_pending):
                    return
                if key not in self.followed:
                    return
                if waiting and report.team_answered and report.team_advice:
                    text = ADVICE[report.team_advice] + " Дело остаётся открытым."
                else:
                    text = "Состояние изменилось. Проверьте раздел «Мои обращения»."
                await self.current(uid)
                await self.bot.send_message(uid, f"Обращение № {report_id}\n{text}", protect_content=True)
                self.followed.discard(key)
                await self.persist(uid)
            except (WalletNotLinked, TelegramForbiddenError):
                self.followed.discard(key)
                await self.persist(uid)
            except (BackendError, TelegramAPIError, TimeoutError):
                logger.warning("Не удалось получить или доставить результат сверки.")

    async def check_reviews(self, uid):
        async with self.slots:
            seen = self.reviewers.get(uid)
            if seen is None:
                return
            try:
                # The inbox is also available on demand if the bot was offline.
                page = 0
                current = set()
                while True:
                    batch = await self.backend.get_reviews(telegram_user_id=uid, page=page)
                    for card in batch.items:
                        if self.reviewers.get(uid) is not seen:
                            return
                        current.add(card.token)
                        if card.token in seen:
                            continue
                        text, keyboard = render(card)
                        await self.current(uid)
                        await self.bot.send_message(uid, text, reply_markup=keyboard,
                                                    disable_web_page_preview=True, protect_content=True)
                        seen.add(card.token)
                        await self.persist(uid)
                    if batch.incomplete:
                        # Keep known tokens until a complete scan succeeds.
                        return
                    if not batch.more or page >= 9:
                        break
                    page += 1
                seen.intersection_update(current)
            except (ReviewUnavailable, WalletNotLinked, TelegramForbiddenError):
                if self.reviewers.get(uid) is seen:
                    self.reviewers.pop(uid, None)
                    await self.persist(uid)
            except (BackendError, TelegramAPIError, TimeoutError):
                logger.warning("Не удалось получить или доставить запрос на сверку.")

    async def run(self):
        while True:
            await asyncio.sleep(60)
            for uid in list(self.dirty):
                await self.persist(uid)
            ids = list(self.seen)
            for i in range(0, len(ids), 4):
                await asyncio.gather(*(self.check(uid) for uid in ids[i:i+4]))
            followed = list(self.followed)
            for i in range(0, len(followed), 4):
                await asyncio.gather(*(self.check_result(*key) for key in followed[i:i+4]))
            reviewers = list(self.reviewers)
            for i in range(0, len(reviewers), 4):
                await asyncio.gather(*(self.check_reviews(uid) for uid in reviewers[i:i+4]))


@asynccontextmanager
async def watch_rewards(bot, backend):
    watcher = RewardWatcher(bot, backend)
    async def run():
        while True:
            try:
                await watcher.restore()
                break
            except (BackendError, TimeoutError):
                logger.warning("Подписки временно недоступны. Повтор через 15 секунд.")
                await asyncio.sleep(15)
        await watcher.run()

    task = asyncio.create_task(run())
    try:
        yield watcher
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
