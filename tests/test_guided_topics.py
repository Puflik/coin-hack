import unittest
from unittest.mock import AsyncMock

from tg_bot.backend import ArbiterContext, ArbiterReply, BackendUnavailable, ReportSummary
from tg_bot.handlers import offer_receipts, reward_hint


class GuidedTopics(unittest.IsolatedAsyncioTestCase):
    async def test_only_server_options_can_be_highlighted(self):
        backend, message = AsyncMock(), AsyncMock()
        card = ReportSummary(report_id="test", status="in_review", receipt_choices={
            "duration": "a"*48, "amount": "b"*48, "role": "c"*48,
        })
        for hint in ("role", "missing"):
            backend.ask_arbiter.return_value = ArbiterReply(
                answer="arbitrary text",
                context=ArbiterContext(topic="dispute", dispute_topic="reward", reward_subject=hint),
            )
            suggestion = await reward_hint(backend, 101, "Проверьте роль")
            await offer_receipts(message, [card], suggestion)
            args = message.answer.await_args
            self.assertNotIn("arbitrary", args.args[0])
            rows = args.kwargs["reply_markup"].inline_keyboard
            self.assertEqual(len(rows), 3)
            self.assertNotIn("Не получил выплату", [row[0].text for row in rows])
            if hint == "role":
                self.assertEqual(rows[0][0].callback_data, "receipt:"+"c"*48)
        backend.ask_arbiter.side_effect = BackendUnavailable()
        self.assertIsNone(await reward_hint(backend, 101, "Проверьте выплату"))
