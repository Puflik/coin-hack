import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock
from aiogram.fsm.context import FSMContext
from arbiter_demo.contracts import ArbiterContext, ArbiterReply
from tg_bot.backend import StubBackend, ReportPrograms, ReportProgram, ReportReceipt
from tests import test_handlers
from aiogram import Bot
from aiogram.types import Chat, Message, Update, User
from datetime import datetime, timezone
from tg_bot.handlers import create_dispatcher

class ChatClaimTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.backend = StubBackend()
        self.telegram = test_handlers.RecordingSession()
        self.bot = Bot(f"{123456}:{'x' * 35}", session=self.telegram)
        self.message_id = 0
        self.addAsyncCleanup(self.bot.session.close)
        self.backend.is_pshik = True
        self.backend.has_demo_cases = False
        self.backend.get_report_programs = AsyncMock(return_value=ReportPrograms(items=[ReportProgram(id=5,title='Мероприятие')]))
        self.backend.create_report = AsyncMock(return_value=ReportReceipt(report_id='c',status='accepted'))
        self.dispatcher = create_dispatcher(self.backend)
        self.addAsyncCleanup(self.dispatcher.emit_shutdown)

    async def send(self, text):
        self.message_id += 1
        message=Message(message_id=self.message_id,date=datetime.now(timezone.utc),chat=Chat(id=101,type="private"),from_user=User(id=101,first_name="Тест",is_bot=False),text=text)
        await self.dispatcher.feed_update(self.bot, Update(update_id=self.message_id,message=message))

    async def test_reward_chat_creates_original_text_after_selection(self):
        text='был на меро 12 числа, ничего не пришло'
        self.backend.ask_arbiter=AsyncMock(return_value=ArbiterReply(answer='ok',context=ArbiterContext(topic='dispute',dispute_topic='reward',reward_subject='missing')))
        await self.send('/arbiter'); await self.send(text)
        self.backend.create_report.assert_not_awaited()
        await self.send('№6 · Мероприятие'); await self.send('Создать обращение')
        args=self.backend.create_report.await_args.kwargs
        self.assertEqual(args['text'],text); self.assertEqual(args['program'],5); self.assertTrue(args['confirmedMissing'])

    async def test_free_text_from_main_menu_starts_claim(self):
        self.backend.ask_arbiter=AsyncMock(return_value=ArbiterReply(answer='ok',context=ArbiterContext(topic='dispute',dispute_topic='order')))
        await self.send('Мне не выдали заказ')
        await self.send('Создать обращение')
        self.assertEqual(self.backend.create_report.await_args.kwargs['topic'],'order')

    async def test_order_and_transfer_claim_keep_original_text(self):
        for topic in ['order','transfer','other']:
            with self.subTest(topic=topic):
                self.backend.ask_arbiter=AsyncMock(return_value=ArbiterReply(answer='ok',context=ArbiterContext(topic='dispute',dispute_topic=topic)))
                await self.send('/arbiter'); await self.send('У меня проблема, помогите')
                await self.send('Создать обращение')
                self.assertEqual(self.backend.create_report.await_args.kwargs['topic'],topic)
                self.assertEqual(self.backend.create_report.await_args.kwargs['text'],'У меня проблема, помогите')
