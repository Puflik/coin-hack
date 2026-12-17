"""Private, read-only investigation cards. Organizer replies are statements, never transfers."""
import re
import unicodedata
from datetime import datetime, timedelta, timezone

from aiogram.enums import ChatType
from aiogram.filters import CommandObject
from aiogram.fsm.context import FSMContext
from aiogram.fsm.state import State, StatesGroup
from aiogram.types import CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, Message

from .backend import BackendError, DocumentCard, RegistrationChange, ReviewCard, ReviewUnavailable, TimeBreakdown

ADVICE = {
    "ask_duration": "Арбитр запросил сверку времени у организатора.",
    "ask_rate": "Арбитр запросил сверку роли и ставки у организатора.",
    "retry_checks": "Проверка данных временно недоступна. Дело остаётся открытым.",
    "check_records": "Нужна дополнительная сверка операций и табеля.",
    "check_timesheet": "Организатор указал другое время. Нужна проверка табеля.",
    "check_assignment": "Организатор сообщил о расхождении в роли или ставке.",
    "explain_record": "Организатор подтвердил данные табеля. Арбитр рекомендует разъяснить расчёт.",
    "manual": "Организатор запросил ручную проверку.",
}
ROLES = {1: "посетитель", 2: "волонтёр", 3: "ведущий"}


class Organizer(StatesGroup):
    minutes = State()


def quoted(text):
    # Untrusted claims should remain distinguishable from the bot controls.
    clean = "".join(c if not unicodedata.category(c).startswith("C") else " " for c in text)
    return " ".join(clean.split())


def suggested_minutes(card: ReviewCard):
    # A convenience shortcut only. Never send without an organizer's explicit selection.
    numbers = {"один": 1, "два": 2, "три": 3, "четыре": 4, "пять": 5, "шесть": 6,
               "семь": 7, "восемь": 8, "девять": 9, "десять": 10}
    pattern = (r"(?<![\w.,:+/–-])([0-9]{1,5}|" + "|".join(numbers) +
               r")\s*(час(?:а|ов)?|ч|минут(?:а|ы|у)?|мин)\b")
    matches = re.findall(pattern, card.claim.lower())
    if len(matches) != 1:
        return None
    raw, unit = matches[0]
    value = int(raw) if raw.isdigit() else numbers[raw]
    minutes = value * 60 if unit.startswith("ч") else value
    if 0 < minutes <= 44640 and minutes * 60 != card.seconds:
        return minutes
    return None


def registration_note(change: RegistrationChange | None) -> str:
    if not change or change.before == change.after:
        return ""
    roles = {i: f"№{i}" for i in ROLES} if change.managed else ROLES
    return (f"При перезаписи роль изменилась с «{roles[change.before]}» на «{roles[change.after]}». "
            "Фактические обязанности нужно подтвердить отдельно.")


def duration_label(seconds: int) -> str:
    minutes, rest = divmod(seconds, 60)
    return f"{minutes} мин" + (f" {rest} с" if rest else "")


def time_note(data: TimeBreakdown | None) -> str:
    if not data or data.submitted != data.credited + data.overlap + data.outside + data.capped:
        return ""
    local = timezone(timedelta(hours=5))
    spans = []
    shown, previous = 0, -1
    for start, end in data.spans:
        if start <= previous or start >= end:
            return ""
        shown += end - start
        previous = end
        a, b = (datetime.fromtimestamp(t, local) for t in (start, end))
        clock = "%H:%M:%S" if a.second or b.second else "%H:%M"
        date = "%d.%m.%Y "
        spans.append(a.strftime(date + clock) + "–" + b.strftime(("" if a.date() == b.date() else date) + clock))
    if shown > data.credited or data.more != (shown < data.credited) or (data.more and len(spans) != 3):
        return ""
    lines = ["Учтено по Екатеринбургу · " + ", ".join(spans) + (" и другие интервалы" if data.more else "")]
    if data.submitted == data.credited:
        lines.append("Все подписанные отметки учтены. Других интервалов в этом табеле нет.")
    else:
        lines.append(f"Сумма отметок до сверки · {duration_label(data.submitted)}")
        for value, label in ((data.overlap, "Совпадение отметок"), (data.outside, "Вне расписания"),
                             (data.capped, "Сверх дневного лимита")):
            if value:
                lines.append(f"{label} · {duration_label(value)}")
    return "\n".join(lines)


def render(card: ReviewCard):
    duration = duration_label(card.seconds)
    role = f"№{card.role}" if card.managed else ROLES.get(card.role, f"№{card.role}")
    topic = "Время работы" if card.subject == "duration" else "Роль и ставка"
    lines = [f"{topic} · № {card.report_id}", quoted(card.title),
             f"Табель · {duration} · {role} · {card.rate} PSH/ч", f"Квитанция · {card.amount} PSH",
             "", "Со слов участника", "› " + quoted(card.claim), "› " + quoted(card.clarification), ""]
    if card.subject == "duration" and card.time_breakdown and card.seconds == card.time_breakdown.credited:
        if note := time_note(card.time_breakdown):
            lines.insert(4, note)
    if card.subject == "amount" and card.registration_change and card.role == card.registration_change.after:
        if note := registration_note(card.registration_change):
            lines.insert(4, note)
    if card.answer:
        labels = {"matches": "данные верны", "different": "есть расхождение",
                  "manual": "ручная проверка", "minutes": f"{card.answer.minutes} мин"}
        lines.append("Ваш ответ — " + labels[card.answer.choice])
        lines.append(ADVICE.get(card.recommendation, "Проверка продолжается."))
        return "\n".join(lines), None
    if card.recommendation in {"retry_checks", "check_records"}:
        lines.append(ADVICE[card.recommendation])
    lines.append("Сверьте с ведомостью. Ответ сохранится отдельно. Табель и баланс не изменятся.")

    def button(title, action):
        return InlineKeyboardButton(text=title, callback_data=f"review:{action}:{card.token}")

    if card.subject == "duration":
        row = [button(duration, "matches")]
        if minutes := suggested_minutes(card):
            row.append(button(f"{minutes} мин", str(minutes)))
        rows = [row, [button("Указать другое время", "custom")]]
    else:
        rows = [[button("Роль и ставка верны", "matches")], [button("Есть расхождение", "different")]]
    rows.append([button("Нужна ручная проверка", "manual")])
    return "\n".join(lines), InlineKeyboardMarkup(inline_keyboard=rows)


def document_question(card: DocumentCard) -> str:
    item = card.request
    if item.kind == "adjustment" and item.recorded != item.expected:
        return (f"По табелю {item.expected} PSH, в журнале {item.recorded} PSH. "
                f"Расхождение составляет {abs(item.expected - item.recorded)} PSH. "
                "Есть ли документ о корректировке суммы? Сверьте его с ведомостью.")
    if item.kind == "payment_revision":
        return (f"Квитанция подтверждает выплату {item.amount} PSH, но в версии табеля её нет. "
                "Сверьте зачисление и обновите подтверждение табеля. Повторная выплата не нужна.")
    if item.kind == "grounds":
        return (f"В журнале несколько разных операций по {item.amount} PSH. Всего операций · {item.count}. "
                "Есть ли отдельное основание для каждой операции или запись об отмене?")
    if item.kind == "funding" and item.available < item.expected:
        return (f"По табелю {item.expected} PSH, в бюджете {item.available} PSH. "
                f"Не хватает {item.expected - item.available} PSH. "
                "Подтверждено ли финансирование этой программы? Проверьте решение о выделении средств.")
    return ""


async def visible_page(load, page: int, *, retry_incomplete: bool = False):
    # Fastify checks at most three cases per page. Bound the total work when
    # several pages contain only cases that need no organizer action.
    for offset in range(5):
        number = page + offset
        batch = await load(page=number - 1)
        # A slow chain read on an empty page can hide an older receipt.
        # Spend at most one retry per command, with fresh server authorization.
        if retry_incomplete and batch.incomplete and not batch.items:
            retry_incomplete = False
            batch = await load(page=number - 1)
        if batch.items or batch.incomplete or not batch.more or number >= 9999:
            break
    return number, batch


async def checks(message: Message, backend, command: CommandObject):
    uid = message.from_user.id
    if message.chat.type != ChatType.PRIVATE or message.chat.id != uid:
        return
    page = (command.args or "1").strip()
    if not re.fullmatch(r"[1-9][0-9]{0,3}", page):
        await message.answer("Укажите номер страницы, например /checks 2")
        return
    try:
        page, batch = await visible_page(lambda page: backend.get_checks(telegram_user_id=uid, page=page),
                                         int(page), retry_incomplete=True)
    except ReviewUnavailable:
        await message.answer("Очередь недоступна. Проверьте привязку и права на мероприятие.")
        return
    except BackendError:
        await message.answer("Не удалось загрузить запросы. Повторите /checks позже.")
        return
    lines = [f"№ {card.report_id} · {quoted(card.title)}\n{question}" for card in batch.items
             if (question := document_question(card))]
    if lines:
        lines.append("Сверьте документы в системе организатора. Здесь нельзя изменить табель или провести выплату.")
    elif not batch.incomplete:
        lines.append("На просмотренных страницах пока нет подтверждённых расхождений для сверки документов.")
    if batch.incomplete:
        lines.append(f"Часть данных временно недоступна. Повторите /checks {page} позже.")
    if batch.more and page < 9999:
        lines.append(f"Следующая страница — /checks {page + 1}")
    await message.answer("\n\n".join(lines), disable_web_page_preview=True, protect_content=True)


async def reviews(message: Message, backend, watcher, command: CommandObject):
    uid = message.from_user.id
    if message.chat.id != uid:
        return
    if command.command == "reviews_off":
        if watcher:
            watcher.reviewers.pop(uid, None)
            await watcher.persist(uid)
        await message.answer("Уведомления о спорах отключены.")
        return
    answered = command.command == "reviewed"
    page = (command.args or "1").strip()
    if not re.fullmatch(r"[1-9][0-9]{0,3}", page):
        await message.answer("Укажите номер страницы, например /reviews 2")
        return
    try:
        page, batch = await visible_page(
            lambda page: backend.get_reviews(telegram_user_id=uid, page=page, answered=answered), int(page))
    except ReviewUnavailable:
        await message.answer("Очередь недоступна. Проверьте привязку и права на мероприятие.")
        return
    except BackendError:
        await message.answer("Не удалось загрузить очередь. Повторите /reviews позже.")
        return
    if command.command == "reviews_on" and watcher:
        watcher.reviewers[uid] = {c.token for c in batch.items}
        await watcher.persist(uid)
        await message.answer("Уведомления о новых спорах включены. Отключить — /reviews_off")
    name = "reviewed" if answered else "reviews"
    if batch.incomplete:
        await message.answer(f"Часть данных временно недоступна. Повторите /{name} {page} позже.")
    elif not batch.items:
        await message.answer("На просмотренных страницах нет запросов на проверку.")
    for card in batch.items:
        text, keyboard = render(card)
        await message.answer(text, reply_markup=keyboard, disable_web_page_preview=True, protect_content=True)
    if batch.more and page < 9999:
        await message.answer(f"Следующая страница — /{name} {page + 1}")


async def send_answer(message, backend, token, choice, minutes=None):
    try:
        result = await backend.answer_review(telegram_user_id=message.chat.id, token=token,
                                             choice=choice, minutes=minutes)
    except ReviewUnavailable:
        await message.answer("Запрос изменился или недоступен. Обновите список через /reviews.")
    except BackendError:
        await message.answer("Ответ не подтверждён. Проверьте /reviews и повторите, если дело в очереди.")
    else:
        await message.answer("Ответ сохранён. " + ADVICE[result.recommendation] +
                             " Дело открыто. Табель и баланс не менялись. Ваши ответы — /reviewed.")


async def review_button(query: CallbackQuery, state: FSMContext, backend):
    m = query.message
    parts = re.fullmatch(r"review:(matches|different|custom|[0-9]{1,5}|manual):([0-9a-f]{24})", query.data or "")
    if not parts or not isinstance(m, Message) or m.chat.type != ChatType.PRIVATE or m.chat.id != query.from_user.id:
        await query.answer("Откройте /reviews в своём чате.")
        return
    if await state.get_state() is not None:
        await query.answer("Завершите текущий ввод или нажмите /cancel.", show_alert=True)
        return
    await query.answer()
    action, token = parts.groups()
    if action == "custom":
        await state.set_data({"review_token": token})
        await state.set_state(Organizer.minutes)
        await m.answer("Сколько минут отработано по ведомости? Введите целое число или /cancel.",
                       reply_to_message_id=m.message_id)
        return
    if action.isdigit():
        await send_answer(m, backend, token, "minutes", int(action))
    else:
        await send_answer(m, backend, token, action)


async def read_minutes(message: Message, state: FSMContext, backend):
    if message.chat.id != message.from_user.id:
        return
    text = (message.text or "").strip()
    if not re.fullmatch(r"[0-9]{1,5}", text) or int(text) > 44640:
        await message.answer("Введите целое число минут от 0 до 44640 или /cancel.")
        return
    token = (await state.get_data())["review_token"]
    await state.clear()
    await send_answer(message, backend, token, "minutes", int(text))


def follow_keyboard(report_id):
    return InlineKeyboardMarkup(inline_keyboard=[[
        InlineKeyboardButton(text="Сообщить о результате сверки", callback_data="follow:" + report_id),
    ]])


async def follow_button(query: CallbackQuery, backend, watcher):
    m = query.message
    uid = query.from_user.id
    match = re.fullmatch(r"follow:([A-Za-z0-9][A-Za-z0-9._-]{0,55})", query.data or "")
    if not watcher or not match or not isinstance(m, Message) or m.chat.type != ChatType.PRIVATE or m.chat.id != uid:
        await query.answer("Откройте свои обращения в личном чате.")
        return
    report_id = match[1]
    key = (uid, report_id)
    if key in watcher.followed:
        watcher.followed.discard(key)
        await watcher.persist(uid)
        await query.answer("Уведомление отменено.")
        return
    try:
        batch = await backend.get_reports(telegram_user_id=uid, report_id=report_id)
    except BackendError:
        await query.answer("Не удалось проверить обращение.")
        return
    if len(batch.items) != 1 or batch.items[0].report_id != report_id or batch.items[0].team_answered is None:
        await query.answer("Проверьте раздел «Мои обращения».")
        return
    if batch.items[0].team_answered:
        await query.answer("Сверка выполнена.")
        await m.answer(ADVICE.get(batch.items[0].team_advice, "Проверьте «Мои обращения»."))
        return
    watcher.followed.add(key)
    await watcher.persist(uid)
    await query.answer("Уведомление включено. Нажмите ещё раз для отмены.", show_alert=True)
