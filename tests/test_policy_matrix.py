"""Cross product of signed facts and untrusted model decisions, without a live model."""
import unittest
from itertools import product

from arbiter_demo.arbiter import Decision, Dispute, review


class FixedModel:
    source = "local"

    def __init__(self, outcome, evidence):
        self.decision = Decision(outcome=outcome, evidence=evidence)

    async def recommend(self, dispute):
        return self.decision


class DecisionPolicyTests(unittest.IsolatedAsyncioTestCase):
    async def test_boundaries_and_incomplete_evidence(self):
        # Expected integer payouts for rates None, 0, 1, 4, 6, 120 respectively.
        rates = [None, 0, 1, 4, 6, 120]
        amounts = {
            0: [0]*6, 59: [0]*6, 1799: [0]*6,
            1800: [0, 0, 0, 2, 3, 60], 1830: [0, 0, 0, 2, 3, 61],
            2399: [0, 0, 0, 2, 3, 79], 2400: [0, 0, 0, 2, 4, 80],
            3599: [0, 0, 0, 3, 5, 119], 3600: [0, 0, 1, 4, 6, 120],
            12600: [0, 0, 3, 14, 21, 420],
        }
        predictions = [
            ("recommend_payment", ["attendance", "ledger", "rule"]),
            ("recommend_payment", ["attendance", "rule"]),
            ("recommend_payment", ["ledger", "rule"]),
            ("already_paid", ["ledger"]),
            ("already_paid", ["attendance"]),
            ("needs_review", ["attendance"]),
        ]
        for seconds, column, paid, index in product(amounts, range(len(rates)), (False, True), range(len(predictions))):
            rate = rates[column]
            with self.subTest(seconds=seconds, rate=rate, paid=paid, prediction=index):
                dispute = Dispute((seconds // 60,), rate, paid, seconds)
                amount = amounts[seconds][column]
                self.assertEqual(dispute.amount(), amount)
                result = await review(FixedModel(*predictions[index]), dispute)
                expected = "needs_review"
                if index == 0 and not paid and amount > 0:
                    expected = "recommend_payment"
                    self.assertIn(f" {amount} PSH", result.explanation)
                if index == 3 and paid:
                    expected = "already_paid"
                self.assertEqual(result.outcome, expected)
