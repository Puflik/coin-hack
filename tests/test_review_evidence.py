import unittest
from unittest.mock import AsyncMock

from aiohttp.test_utils import TestClient, TestServer

from arbiter_demo.app import create_app
from arbiter_demo.arbiter import Decision, Dispute, StubArbiter, review


class EvidenceTests(unittest.IsolatedAsyncioTestCase):
    async def test_minute_and_second_inputs_apply_the_same_minimum(self):
        model = StubArbiter()
        model.recommend = AsyncMock(return_value=Decision(
            outcome="recommend_payment", evidence=["attendance", "ledger", "rule"],
        ))
        for minutes in [(29,), (14, 15), (10, 10, 10), (31,), (55, 60)]:
            for rate in [1, 6, 125]:
                total = sum(minutes)
                target = total * rate // 60 if total >= 30 else 0
                for seconds in (None, total * 60):
                    with self.subTest(minutes=minutes, rate=rate, seconds=seconds):
                        dispute = Dispute(minutes, rate, False, seconds)
                        self.assertEqual(dispute.amount(), target)
                        decision = await review(model, dispute)
                        self.assertEqual(decision.outcome, "recommend_payment" if target else "needs_review")
                        if total < 30:
                            self.assertIn("минимум 30 минут", decision.explanation)

    async def test_conflicting_expected_amount_never_reaches_model_or_confirms_payment(self):
        model = StubArbiter()
        model.recommend = AsyncMock(wraps=model.recommend)
        app = create_app(model, api_token="bot", admin_token="admin", pshik_token="internal")
        async with TestClient(TestServer(app)) as client:
            for paid in (True, False):
                for seconds in (None, 3600):
                    with self.subTest(paid=paid, seconds=seconds):
                        response = await client.post(
                            "/internal/pshik/review", headers={"Authorization": "Bearer internal"},
                            json={"paid": paid, "confirmed_minutes": [60], "seconds": seconds,
                                  "hourly_rate": 5, "expected": 8},
                        )
                        self.assertEqual(response.status, 200)
                        self.assertEqual((await response.json())["outcome"], "needs_review")
            model.recommend.assert_not_awaited()
