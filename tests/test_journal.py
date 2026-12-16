"""Local Telegram updates; the integration entry point connects only to test Fastify."""
import asyncio
import io
import os
import sys
import unittest
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock
from xml.sax.saxutils import escape

from aiogram import Bot
from aiogram.types import Chat, Document, Message, Update, User
from aiohttp import ClientSession, ClientTimeout
from yarl import URL

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_receipt_choice import Transport, update
from tg_bot.backend import StubBackend, HttpBackend
from tg_bot.handlers import create_dispatcher
from tg_bot.journal import HEADER, parse_line, spreadsheet


def book(rows, formula=False):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        xml = "<worksheet><sheetData>"
        for i, row in enumerate([HEADER, *rows], 1):
            xml += f'<row r="{i}">'
            for col, value in zip("ABCDEFGH", row):
                xml += f'<c r="{col}{i}" t="inlineStr"><is><t>{escape(value)}</t></is>'
                xml += ("<f>1+1</f>" if formula else "") + "</c>"
            xml += "</row>"
        archive.writestr("xl/worksheets/sheet1.xml", xml + "</sheetData></worksheet>")
    return data.getvalue()


def incoming(i, text, uid=101, file=None):
    return Update(update_id=i, message=Message(
        message_id=i, date=datetime.now(timezone.utc), chat=Chat(id=uid, type="private"),
        from_user=User(id=uid, first_name="Тест", is_bot=False),
        text=None if file else text, caption=text if file else None, document=file))


class JournalTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.row = ["visit", "0", "0x" + "1" * 40, "1", "2024-01-12", "14:00", "16:00", "0"]

    def test_strict_sheet(self):
        self.assertEqual(spreadsheet(book([self.row])), [parse_line(" ".join(self.row))])
        for raw in [book([]), book([self.row], True), book([self.row[:-1]]), book([self.row] * 26),
                    book([["pay", *self.row[1:]]])]:
            with self.assertRaises(ValueError):
                spreadsheet(raw)
        self.assertTrue(parse_line(f"revoke visit 0 {self.row[2]} 1")["revoke"])

    async def test_uploaded_journal(self):
        backend = StubBackend()
        backend.is_pshik = True
        backend.register_records = AsyncMock(return_value=[1])
        session = Transport()
        bot = Bot(f"123456:{'x' * 35}", session=session)
        dispatcher = create_dispatcher(backend)
        self.addAsyncCleanup(dispatcher.emit_shutdown)
        self.addAsyncCleanup(bot.session.close)
        raw = book([self.row])
        bot.download = AsyncMock(side_effect=lambda _, destination: destination.write(raw))
        doc = Document(file_id="file", file_unique_id="id", file_name="visit.xlsx", file_size=len(raw))
        await dispatcher.feed_update(bot, incoming(1, "/journal", file=doc))
        backend.register_records.assert_awaited_once_with(101, spreadsheet(raw))
        self.assertIn("добавлено 1", session.sent[-1].text)
        await dispatcher.feed_update(bot, update(2, "both:" + "a"*22 + ":" + "b"*32, chat=202))
        self.assertEqual(len(session.sent), 1)


async def check():
    headers = {"Authorization": "Bearer " + os.environ["PSH_TEST_BOT_TOKEN"]}
    async with ClientSession(timeout=ClientTimeout(total=45), headers=headers) as client:
        backend = HttpBackend(client, URL(os.environ["PSH_TEST_URL"]), is_pshik=True)
        session = Transport()
        bot = Bot(f"123456:{'x' * 35}", session=session)
        dispatcher = create_dispatcher(backend)
        try:
            if "PSH_JOURNAL" in os.environ:
                await dispatcher.feed_update(bot, incoming(20, "/journal " + os.environ["PSH_JOURNAL"], 202))
                assert "добавлено 1" in session.sent[-1].text, session.sent[-1].text
                return
            await dispatcher.feed_update(bot, update(21, "venue:" + os.environ["PSH_FIRST"]))
            options = session.sent[-1].reply_markup.keyboard
            target = next(row[0].text for row in options if row[0].text.endswith("Программа venue"))
            await dispatcher.feed_update(bot, incoming(22, target))
            await dispatcher.feed_update(bot, incoming(23, "Не пришли листики"))
            button = session.sent[-1].reply_markup.inline_keyboard[0][0]
            assert button.text == "Проверить оба поступления"
            assert len(button.callback_data.encode()) <= 64
            await dispatcher.feed_update(bot, update(24, button.callback_data))
            assert "обе смены" in session.sent[-1].text.lower()
            await dispatcher.feed_update(bot, update(25, button.callback_data))
            assert "недоступен" in session.sent[-1].text
        finally:
            await dispatcher.emit_shutdown()
            await bot.session.close()


if __name__ == "__main__":
    asyncio.run(check())
