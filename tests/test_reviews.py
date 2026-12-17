import unittest
from datetime import datetime, timezone
from unittest.mock import AsyncMock, patch

from aiogram.types import CallbackQuery, Chat, Message, User

from tg_bot.alerts import RewardWatcher
from tg_bot.backend import ReviewCard, ReviewInbox, ReviewUnavailable, ReportList, ReportSummary
from tg_bot.reviews import render, review_button, suggested_minutes, visible_page


def sample():
    return ReviewCard(report_id="test", token="f" * 24, title="Семинар", subject="duration",
                      seconds=3600, rate=5, role=2, amount=5, claim="Работал два часа",
                      clarification="Вчера\nПодтверждаю\u202e")


class Reviews(unittest.IsolatedAsyncioTestCase):
    def test_suggest_only_one_explicit_duration(self):
        for claim, expected in [("Я работал четыре часа", 240), ("Отработал 95 минут", 95),
                                ("Один час", None), ("Указано 3 часа вместо 5 часов", None),
                                ("Был 1,5 часа", None), ("2 часа 15 минут", None)]:
            with self.subTest(claim=claim):
                self.assertEqual(suggested_minutes(sample().model_copy(update={"claim": claim})), expected)

    async def test_untrusted_text_and_private_callbacks(self):
        text, keyboard = render(sample())
        self.assertNotIn("\u202e", text)
        self.assertIn("› Вчера Подтверждаю", text)
        button = keyboard.inline_keyboard[0][1]
        self.assertEqual(button.text, "120 мин")
        backend = AsyncMock()
        state = AsyncMock()
        state.get_state.return_value = None
        for chat, kind, value in [(42, "group", None), (43, "private", None), (42, "private", "Report:pending")]:
            state.get_state.return_value = value
            query = CallbackQuery(
                id="cb", from_user=User(id=42, is_bot=False, first_name="А"), chat_instance="x",
                message=Message(message_id=7, chat=Chat(id=chat, type=kind), date=datetime.now(timezone.utc)),
                data=button.callback_data,
            )
            with patch.object(CallbackQuery, "answer", new_callable=AsyncMock) as callback:
                await review_button(query, state, backend)
                callback.assert_awaited_once()
        backend.answer_review.assert_not_awaited()
        state.set_data.assert_not_awaited()

    async def test_skip_only_complete_empty_pages_and_bound_the_scan(self):
        empty = ReviewInbox(items=[], more=True)
        partial = ReviewInbox(items=[], more=True, incomplete=True)
        last = ReviewInbox(items=[sample()], more=False)
        load = AsyncMock(side_effect=[empty, empty, last])
        self.assertEqual(await visible_page(load, 2), (4, last))
        self.assertEqual([call.kwargs["page"] for call in load.await_args_list], [1, 2, 3])
        load = AsyncMock(side_effect=[partial, last])
        self.assertEqual(await visible_page(load, 1), (1, partial))
        load = AsyncMock(return_value=empty)
        self.assertEqual(await visible_page(load, 1), (5, empty))
        self.assertEqual(load.await_count, 5)

    async def test_checks_retry_one_empty_incomplete_page_without_skipping_lost_data(self):
        partial = ReviewInbox(items=[], more=True, incomplete=True)
        blank = ReviewInbox(items=[], more=True)
        final = ReviewInbox(items=[sample()], more=False)
        load = AsyncMock(side_effect=[partial, blank, final])
        self.assertEqual(await visible_page(load, 1, retry_incomplete=True), (2, final))
        self.assertEqual([x.kwargs["page"] for x in load.await_args_list], [0, 0, 1])
        load = AsyncMock(side_effect=[partial, blank, partial, final])
        self.assertEqual(await visible_page(load, 1, retry_incomplete=True), (2, partial))
        self.assertEqual(load.await_count, 3)
        load = AsyncMock(side_effect=[partial, ReviewUnavailable()])
        with self.assertRaises(ReviewUnavailable):
            await visible_page(load, 1, retry_incomplete=True)

    async def test_partial_review_page_does_not_repeat_notifications_after_recovery(self):
        bot, backend = AsyncMock(), AsyncMock()
        watcher = RewardWatcher(bot, backend)
        watcher.reviewers[42] = {sample().token}
        backend.get_reviews.side_effect = [
            ReviewInbox(items=[], more=False, incomplete=True),
            ReviewInbox(items=[sample()], more=False),
        ]
        await watcher.check_reviews(42)
        await watcher.check_reviews(42)
        bot.send_message.assert_not_awaited()

    async def test_unsubscribe_and_revoked_access(self):
        bot, backend = AsyncMock(), AsyncMock()
        watcher = RewardWatcher(bot, backend)
        watcher.reviewers[42] = set()

        async def revoke(**kwargs):
            watcher.reviewers.pop(42)
            return ReviewInbox(items=[sample()], more=False)

        backend.get_reviews.side_effect = revoke
        await watcher.check_reviews(42)
        bot.send_message.assert_not_awaited()
        watcher.reviewers[42] = set()
        backend.get_reviews.side_effect = ReviewUnavailable
        await watcher.check_reviews(42)
        self.assertNotIn(42, watcher.reviewers)
        bot.send_message.assert_not_awaited()

    async def test_follow_waits_for_a_real_answer_even_when_sources_are_temporarily_unavailable(self):
        bot, backend = AsyncMock(), AsyncMock()
        watcher = RewardWatcher(bot, backend)
        key = (42, "mine")
        watcher.followed.add(key)
        for state in (dict(team_answered=False), dict(check_pending=True), dict(team_answered=False)):
            backend.get_reports.return_value = ReportList(items=[
                ReportSummary(report_id="mine", status="in_review", **state)])
            await watcher.check_result(*key)
            self.assertIn(key, watcher.followed)
            bot.send_message.assert_not_awaited()
        backend.get_reports.return_value = ReportList(items=[
            ReportSummary(report_id="mine", status="in_review", team_answered=True, team_advice="manual")])
        await watcher.check_result(*key)
        await watcher.check_result(*key)
        bot.send_message.assert_awaited_once()
        self.assertTrue(bot.send_message.await_args.kwargs["protect_content"])
        self.assertNotIn(key, watcher.followed)

    async def test_no_notification_for_a_different_case(self):
        bot, backend = AsyncMock(), AsyncMock()
        watcher = RewardWatcher(bot, backend)
        watcher.followed.add((42, "mine"))
        backend.get_reports.return_value = ReportList(items=[
            ReportSummary(report_id="other", status="needs_review", team_answered=True, team_advice="manual"),
        ])
        await watcher.check_result(42, "mine")
        bot.send_message.assert_not_awaited()
        self.assertFalse(watcher.followed)
