"""Organizer attestations. No formulas, extraction, external resources or LLM calls."""
import asyncio
import io
import re
import zipfile
import zlib
from xml.etree import ElementTree

from aiogram.exceptions import TelegramAPIError
from aiogram.types import Message

from .backend import BackendError

HEADER = ["kind", "program", "wallet", "role", "date", "start", "end", "version"]
GUIDE = (
    "Для ответственных за мероприятие. Указывайте полный интервал за всё событие, время Екатеринбурга. "
    "Для неполных журналов и нескольких смен нужна ручная сверка.\n"
    "/journal visit ID кошелёк роль ГГГГ-ММ-ДД ЧЧ:ММ ЧЧ:ММ 0\n"
    "visit — фактическая работа после события, assignment — назначение другим ответственным. "
    "ID — номер программы в контракте, роль — номер от 1 до 3. Последнее число — текущая версия, 0 для первой записи.\n"
    "Отозвать запись — /journal revoke visit ID кошелёк версия\n"
    "Или отправьте один лист .xlsx с подписью /journal, до 25 строк. Все ячейки текстовые. Заголовки по порядку\n"
    + " | ".join(HEADER)
)


def entry(values):
    kind, program, wallet, role, day, start, end, version = values
    if kind not in ("visit", "assignment") or not re.fullmatch("0x[0-9a-fA-F]{40}", wallet):
        raise ValueError
    if any(not re.fullmatch("[0-9]{1,10}", n) for n in (program, version, role)):
        raise ValueError
    return dict(kind=kind, program=int(program), wallet=wallet, role=int(role),
                period=f"{day} {start} {end}", version=int(version), complete=True)


def parse_line(text):
    values = text.split()
    if values[:1] == ["revoke"] and len(values) == 5:
        _, kind, program, wallet, version = values
        row = entry([kind, program, wallet, "1", "", "", "", version])
        return {k: row[k] for k in ("kind", "program", "wallet", "version")} | {"revoke": True}
    return entry(values)


class BoundedFile(io.BytesIO):
    def write(self, data):
        if self.tell() + len(data) > 600000:
            raise ValueError
        return super().write(data)


def spreadsheet(payload):
    if len(payload) > 600000:
        raise ValueError
    with zipfile.ZipFile(io.BytesIO(payload)) as book:
        files = book.infolist()
        names = {f.filename for f in files}
        if (len(files) > 80 or len(names) != len(files) or sum(f.file_size for f in files) > 3000000
                or any(f.flag_bits & 1 or f.compress_type not in (0, 8) for f in files)
                or any(re.search(r'\.bin$|externalLinks|embeddings|macrosheets', n, re.I) for n in names)
                or [n for n in names if re.fullmatch(r'xl/worksheets/[^/]+\.xml', n)] != ['xl/worksheets/sheet1.xml']):
            raise ValueError

        def xml(name):
            raw = book.read(name)
            if b'<!' in raw or b'\x00' in raw:
                raise ValueError
            root = ElementTree.fromstring(raw.decode("utf-8-sig"))
            for tag in root.iter():
                tag.tag = tag.tag.split("}")[-1]
                if (tag.tag in ("f", "hyperlink", "externalReference", "mergeCell")
                        or tag.get("TargetMode") == "External" or tag.get("hidden") in ("1", "true")
                        or tag.get("state") in ("hidden", "veryHidden")):
                    raise ValueError
            return root

        for name in names:
            if name.endswith(".rels") or name == "xl/workbook.xml":
                xml(name)
        strings = []
        if "xl/sharedStrings.xml" in names:
            strings = ["".join(t.text or "" for t in s.iter("t")) for s in xml("xl/sharedStrings.xml").findall("si")]
        lines = []
        for i, row in enumerate(xml("xl/worksheets/sheet1.xml").findall("sheetData/row"), 1):
            values = []
            if i > 26 or row.get("r") != str(i) or len(row.findall("c")) != len(HEADER):
                raise ValueError
            for col, cell in zip("ABCDEFGH", row.findall("c")):
                if cell.get("r") != f"{col}{i}":
                    raise ValueError
                if cell.get("t") == "inlineStr":
                    value = "".join(t.text or "" for t in cell.iter("t"))
                elif cell.get("t") == "s" and re.fullmatch("[0-9]{1,6}", cell.findtext("v", "")):
                    value = strings[int(cell.findtext("v"))]
                else:
                    raise ValueError
                if len(value) > 64 or not value or re.search(r"^[=+@-]|[\r\n]", value):
                    raise ValueError
                values.append(value.strip())
            lines.append(values)
        if len(lines) < 2 or lines[0] != HEADER:
            raise ValueError
        return [entry(row) for row in lines[1:]]


async def journal(message: Message, command, event_from_user, backend):
    try:
        if message.document:
            doc = message.document
            if (command.args or not (doc.file_name or "").lower().endswith(".xlsx")
                    or not doc.file_size or doc.file_size > 600000):
                raise ValueError
            payload = BoundedFile()
            await message.bot.download(doc, destination=payload)
            items = await asyncio.to_thread(spreadsheet, payload.getvalue())
        elif command.args:
            items = [parse_line(command.args)]
        else:
            await message.answer(GUIDE)
            return
        versions = await backend.register_records(event_from_user.id, items)
    except BackendError:
        await message.answer("Запись не подтверждена. Проверьте права на программу, версию и данные смены.")
        return
    except (ValueError, KeyError, IndexError, OSError, ElementTree.ParseError, zipfile.BadZipFile, zlib.error, TelegramAPIError):
        await message.answer("Не удалось прочитать данные.\n" + GUIDE)
        return
    await message.answer("Записей в журнале добавлено " + str(len(versions)) + ". Версии по порядку — "
                         + ", ".join(map(str, versions)) + ".")
