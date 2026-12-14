import unittest
from unittest.mock import AsyncMock

from tg_bot.backend import Discrepancy, ReportList, ReportSummary
from tg_bot.handlers import immediate_result, report_outcome, show_reports


class EvidenceMessages(unittest.IsolatedAsyncioTestCase):
    async def test_only_open_cases_with_actionable_findings_get_a_summary(self):
        for kind, expected in (("amount", "расхождение в 2 PSH"), ("multiple", "разных операций"),
                               ("repeat", "Вторую выплату пока не подтвердили"), ("budget", "недостаточно средств")):
            with self.subTest(kind=kind):
                finding = Discrepancy(kind=kind, expected=10, recorded=8)
                report = ReportSummary(report_id="mine", status="in_review", discrepancy=finding)
                backend = AsyncMock()
                backend.get_reports.return_value = ReportList(items=[report])
                self.assertIn(expected, await immediate_result(backend, 1, "mine"))
                self.assertEqual(await immediate_result(backend, 1, "another"), "")
                message = AsyncMock()
                await show_reports(message, AsyncMock(id=1), backend)
                self.assertIn(expected, message.answer.await_args.args[0])
                report.status = "rejected"
                self.assertEqual(report_outcome(report), "")

    def test_incomplete_amount_does_not_invent_a_delta(self):
        for finding in (Discrepancy(kind="amount"), Discrepancy(kind="amount", expected=8, recorded=8)):
            report = ReportSummary(report_id="open", status="in_review", discrepancy=finding)
            self.assertEqual(report_outcome(report), "")

    def test_role_changes_are_distinct_from_work_confirmation(self):
        from tg_bot.backend import ReviewCard
        from tg_bot.reviews import render
        change = {"before": 1, "after": 2}
        report = ReportSummary(report_id="mine", status="waiting_member", revision="12345678",
                               question="Уточните вашу роль", registration_change=change)
        card = ReviewCard(report_id="mine", token="a"*24, subject="amount", title="Семинар",
                          seconds=3600, role=2, rate=10, amount=10, claim="Работал ведущим",
                          clarification="Вёл встречу", registration_change=change)
        for text in [render(card)[0], report_outcome(report)]:
            self.assertIn("«посетитель» на «волонтёр»", text)
            self.assertIn("нужно подтвердить отдельно", text)
        self.assertIn("/reply 12345678", report_outcome(report))
        card.role = 3
        self.assertNotIn("перезаписи", render(card)[0])
        report.status = "resolved"
        self.assertNotIn("перезаписи", report_outcome(report))

    def test_signed_hours_are_explained_without_guessing_an_extra_shift(self):
        from tg_bot.backend import ReviewCard
        from tg_bot.reviews import render
        data = dict(submitted=7200, credited=3600, outside=1800, overlap=1800, capped=0,
                    spans=[[0, 3600]], more=False)
        report = ReportSummary(report_id="mine", status="waiting_member", revision="12345678",
                               question="Укажите смену", time_breakdown=data)
        card = ReviewCard(report_id="mine", token="a"*24, subject="duration", title="Семинар",
                          seconds=3600, role=2, rate=5, amount=5, claim="Работал два часа",
                          clarification="С пяти до семи", time_breakdown=data)
        for text in (render(card)[0], report_outcome(report)):
            self.assertIn("05:00–06:00", text)
            self.assertIn("Совпадение отметок · 30 мин", text)
            self.assertIn("Вне расписания · 30 мин", text)
            self.assertNotIn("лимита", text)
        self.assertIn("/reply 12345678", report_outcome(report))
        card.seconds = 5400
        self.assertNotIn("05:00", render(card)[0])
        report.time_breakdown.submitted = 3600
        self.assertNotIn("05:00", report_outcome(report))
        report.time_breakdown.outside = report.time_breakdown.overlap = 0
        self.assertIn("Других интервалов в этом табеле нет", report_outcome(report))
        report.time_breakdown.spans = [[0, 3400]]
        self.assertNotIn("05:00", report_outcome(report))

    def test_time_note_marks_midnight_and_keeps_seconds(self):
        from tg_bot.backend import TimeBreakdown
        from tg_bot.reviews import time_note
        data = TimeBreakdown(submitted=3601, credited=3600, outside=0, overlap=0, capped=1,
                             spans=[[66601, 70201]], more=False)
        self.assertIn("01.01.1970 23:30:01–02.01.1970 00:30:01", time_note(data))
        self.assertIn("Сверх дневного лимита · 0 мин 1 с", time_note(data))

    def test_document_requests_are_specific_and_do_not_infer_payment(self):
        from tg_bot.backend import DocumentCard
        from tg_bot.reviews import document_question
        for request, phrase in [
            (dict(kind="adjustment", expected=10, recorded=8), "документ о корректировке"),
            (dict(kind="grounds", count=2, amount=5), "отдельное основание"),
            (dict(kind="funding", expected=6, available=2), "Не хватает 4 PSH"),
            (dict(kind="funding", expected=6, available=9), None),
            (dict(kind="adjustment", expected=8, recorded=8), None),
        ]:
            text = document_question(DocumentCard(report_id="a", title="Семинар", request=request))
            if phrase:
                self.assertIn(phrase, text)
            else:
                self.assertEqual(text, "")
