import asyncio
import unittest
from datetime import datetime, timezone
from unittest.mock import AsyncMock

from aiogram.exceptions import TelegramForbiddenError
from aiogram.types import CallbackQuery, Chat, Message, User

from tg_bot.alerts import RewardWatcher, buttons
from tg_bot.backend import BackendUnavailable, Balance, History, Transaction, WalletNotLinked
from tg_bot.handlers import Report, reward_button


def reward(index, **changes):
    return Transaction(**{**dict(occurred_at=datetime.now(timezone.utc), amount=21, kind="reward",
                                 description="Участие", tx="0x"+f"{index:064x}"), **changes})


class RewardAlerts(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.bot = AsyncMock()
        self.backend = AsyncMock()
        self.watcher = RewardWatcher(self.bot, self.backend)
        self.backend.get_history.return_value = History(items=[reward(1)])
        self.backend.get_balance.return_value = Balance(amount=175)
        await self.watcher.enable(101)

    async def test_only_new_credits_once_and_in_order(self):
        await self.watcher.check(101)
        self.bot.send_message.assert_not_awaited()
        self.backend.get_history.return_value = History(items=[
            reward(4), reward(3, kind="transfer"), reward(2), reward(1),
        ])
        await self.watcher.check(101)
        await self.watcher.check(101)
        self.assertEqual(self.bot.send_message.await_count, 2)
        for i, call in zip((2,4), self.bot.send_message.await_args_list):
            self.assertEqual(call.args[0], 101)
            self.assertIn("175 PSH", call.args[1])
            self.assertEqual(call.kwargs["reply_markup"], buttons(reward(i).tx))
        self.watcher.disable(101)
        await self.watcher.check(101)
        self.assertEqual(self.bot.send_message.await_count, 2)

    async def test_retry_transient_failure_and_stop_after_block_or_unlink(self):
        self.backend.get_history.return_value = History(items=[reward(2)])
        self.backend.get_balance.side_effect = BackendUnavailable
        await self.watcher.check(101)
        self.assertIn(101, self.watcher.seen)
        self.backend.get_balance.side_effect = None
        self.bot.send_message.side_effect = TelegramForbiddenError(method=AsyncMock(), message="blocked")
        await self.watcher.check(101)
        self.assertNotIn(101, self.watcher.seen)
        await self.watcher.enable(102)
        self.backend.get_history.side_effect = WalletNotLinked
        await self.watcher.check(102)
        self.assertNotIn(102, self.watcher.seen)

    async def test_disable_while_waiting_for_balance(self):
        self.backend.get_history.return_value = History(items=[reward(2)])
        ready = asyncio.Event()
        async def pause(**kwargs):
            await ready.wait()
            return Balance(amount=175)
        self.backend.get_balance.side_effect = pause
        task = asyncio.create_task(self.watcher.check(101))
        await asyncio.sleep(0)
        self.watcher.disable(101)
        ready.set()
        await task
        self.bot.send_message.assert_not_awaited()

    async def test_buttons_verify_owner_and_do_not_submit_or_replace_a_draft(self):
        state = AsyncMock()
        state.get_state.return_value = None
        user = User(id=101, is_bot=False, first_name="Тест")
        chat = Chat(id=101, type="private")
        message = Message(message_id=7, chat=chat, date=datetime.now(timezone.utc), text="Награда")
        async def press(i, button):
            data = buttons(reward(i).tx).inline_keyboard[0][button].callback_data
            self.assertLessEqual(len(data.encode()), 64)
            q = CallbackQuery(id="cb", from_user=user, chat_instance="x", message=message, data=data)
            with unittest.mock.patch.object(CallbackQuery, "answer", new_callable=AsyncMock), \
                 unittest.mock.patch.object(Message, "answer", new_callable=AsyncMock) as answer:
                await reward_button(q, state, self.backend)
                return answer
        self.assertIn(reward(1).tx, (await press(1,0)).await_args.args[0])
        await press(3,1)
        state.set_data.assert_not_awaited()
        await press(1,1)
        state.set_data.assert_awaited_once_with({"report":{"topic":"reward","ref":reward(1).tx}})
        state.set_state.assert_awaited_once_with(Report.description)
        state.get_state.return_value = Report.pending.state
        await press(1,1)
        self.assertEqual(state.set_data.await_count, 1)
        self.backend.create_report.assert_not_awaited()
