import unittest
from unittest.mock import AsyncMock

from arbiter_demo import agents
from arbiter_demo.arbiter import Dispute


class AgentTests(unittest.IsolatedAsyncioTestCase):
    async def test_roles_do_not_change_signed_facts(self):
        model = AsyncMock()
        model.predict.return_value = '{"role":"host","check":"clear"}'
        data = agents.Application(role="guest", sessions=[3600], note="Вёл лекцию")
        self.assertEqual((await agents.issue(model, data))["check"], "role")
        self.assertEqual(data.role, "guest")
        model.predict.return_value = '{"role":"guest","check":"clear","amount":7}'
        self.assertEqual((await agents.issue(model, data))["check"], "clarify")
        self.assertEqual((await agents.issue(None, data))["check"], "clarify")

    async def test_unavailable_or_extra_fields_do_not_decide_a_complaint(self):
        model = AsyncMock()
        case = agents.TextCase(text="Неверные часы")
        model.predict.return_value = '{"subject":"duration","paid":true}'
        self.assertEqual((await agents.triage(model, case))["subject"], "clarify")
        model.predict.side_effect = TimeoutError
        self.assertFalse((await agents.triage(model, case))["used_model"])

    async def test_invalid_audit_group_cannot_suppress_findings(self):
        model = AsyncMock()
        model.predict.return_value = '{"first":9,"focus":"attendance"}'
        data = agents.Audit(groups=[agents.Group(kind="balance", count=1, linked=0)])
        self.assertEqual(await agents.audit(model, data), {"first": 0, "focus": "ledger", "used_model": False})

    def test_seconds_and_minimum(self):
        for seconds, expected in [(1799, 0), (1800, 3), (2100, 3), (2400, 4)]:
            self.assertEqual(Dispute((seconds // 60,), 6, False, seconds).amount(), expected)
        self.assertEqual(Dispute((30,), 120, False, 1830).amount(), 61)
