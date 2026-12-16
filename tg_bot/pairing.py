"""One-time, two-sided confirmation when the OIDC provider is unreachable."""
import secrets
import time
from dataclasses import dataclass

from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup


@dataclass(repr=False)
class Pair:
    expires: float
    session: str
    browser: str
    candidate: int | None = None
    name: str = ""
    accepted: bool = False


class Pairings:
    def __init__(self):
        self.items: dict[str, Pair] = {}

    def create(self, session, browser):
        now = time.monotonic()
        self.items = {k: v for k, v in self.items.items() if v.expires > now}
        if len(self.items) >= 512:
            return None
        key = secrets.token_urlsafe(24)
        self.items[key] = Pair(now + 300, session, browser)
        return key

    def get(self, key):
        item = self.items.get(key)
        if item and item.expires > time.monotonic():
            return item


async def pair_request(message, backend, key):
    store = getattr(backend, "pairings", None)
    item = store and store.get(key)
    if not item or item.accepted or item.candidate not in (None, message.from_user.id):
        await message.answer("Ссылка недействительна. Начните заново из профиля на сайте.")
        return
    item.candidate = message.from_user.id
    item.name = message.from_user.full_name[:80]
    await message.answer(
        "Вы сами открыли эту ссылку в своём кошельке Пшика? Если ссылку прислали, не подтверждайте. "
        "После подтверждения вернитесь к исходной вкладке сайта.",
        reply_markup=InlineKeyboardMarkup(inline_keyboard=[[
            InlineKeyboardButton(text="Да, это мой кошелёк", callback_data="pair:" + key),
            InlineKeyboardButton(text="Отмена", callback_data="cancelpair:" + key),
        ]]))


async def pair_button(query, backend):
    action, key = query.data.split(":", 1)
    store = getattr(backend, "pairings", None)
    item = store and store.get(key)
    if not item or item.accepted or item.candidate != query.from_user.id or not query.message or (
        query.message.chat.id != query.from_user.id or query.message.chat.type != "private"
    ):
        await query.answer("Запрос недоступен.")
        return
    if action == "pair":
        item.accepted = True
        text = "Вернитесь в исходную вкладку и нажмите «Проверить аккаунт»."
    else:
        store.items.pop(key)
        text = "Подключение отменено."
    await query.answer(text, show_alert=True)
