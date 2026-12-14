import asyncio
import json
import os
import sys
import unittest
from argparse import Namespace
from unittest.mock import AsyncMock, patch

from aiohttp import web
from aiohttp.test_utils import TestServer

from arbiter_demo.fastify import AccessDenied, Unavailable, poll_once_or_repeat, process
from tg_bot.backend import RegistrationChange
from tg_bot.reviews import registration_note


class QueueTest(unittest.IsolatedAsyncioTestCase):
    async def test_poll_reloads_after_uncertain_write_and_stops_cleanly(self):
        stop = asyncio.Event()
        delays, summaries = [], []
        args = Namespace(interval=5, role="issuer", workers=2, apply=True)

        async def fake_wait(task, timeout):
            task.close()
            delays.append(timeout)
            if len(delays) == 2:
                stop.set()
            raise TimeoutError

        item = {"report_id": "id", "revision": "v", "expected": 6, "paid": False}
        invoke = AsyncMock(side_effect=[{"items": [item]}, dict(eligible=True, paid=False, expected=6),
                                        Unavailable, {"items": []}])

        with patch("arbiter_demo.fastify.asyncio.wait_for", fake_wait):
            await poll_once_or_repeat(args, invoke, stop, summaries.append)
        self.assertEqual(delays, [10, 5])
        self.assertEqual([x["unavailable"] for x in summaries], [1, 0])
        self.assertEqual([call.args[0] for call in invoke.await_args_list],
                         ["list_applications", "check_eligibility", "submit_reward_proposal", "list_applications"])

    async def test_denied_role_stops_polling(self):
        invoke = AsyncMock(side_effect=AccessDenied)
        args = Namespace(interval=15, role="arbiter", workers=1, apply=False)
        with self.assertRaises(AccessDenied):
            await poll_once_or_repeat(args, invoke, asyncio.Event(), self.fail)
        invoke.assert_awaited_once()

    async def test_parallel_reads_are_bounded_and_stale_decisions_are_not_retried(self):
        items = [{"report_id": str(i), "revision": "v", "expected": 6, "paid": True} for i in range(10)]
        active = peak = 0
        writes = []

        async def invoke(name, args):
            nonlocal active, peak
            if name == "list_cases":
                return {"items": items}
            if name == "get_operation":
                active += 1
                peak = max(active, peak)
                await asyncio.sleep(0)
                active -= 1
                return dict(verified=True, permitted="already_paid", paid=True, amount=6)
            self.assertEqual(name, "submit_recommendation")
            writes.append(args["report_id"])
            if args["report_id"] == "1":
                raise Unavailable
            return {"status": "already_paid"}

        stats = await process("arbiter", invoke, workers=3, apply=True)
        self.assertEqual((peak, stats["applied"], stats["unavailable"]), (3, 9, 1))
        self.assertCountEqual(writes, [x["report_id"] for x in items])

    async def test_mixed_and_incomplete_claims_stay_open(self):
        for patch in ({"verified": False}, {"amount": 5}, {"amount": 6.0}, {"paid": False},
                      {"permitted": None}, {"revision_mismatch": True}):
            item = {"report_id": "id", "revision": "v", "expected": 6, "paid": True}
            op = dict(verified=True, permitted="already_paid", paid=True, amount=6)
            invoke = AsyncMock(side_effect=[{"items": [item]}, {**op, **patch}])
            stats = await process("arbiter", invoke, apply=True)
            self.assertEqual(stats["deferred"], 1)
            self.assertEqual(stats.get("revision_mismatches", 0), int("revision_mismatch" in patch))
            self.assertEqual(invoke.await_count, 2)

    async def test_issuer_proposes_only_and_auditor_preview_is_read_only(self):
        item = {"report_id": "id", "revision": "v", "expected": 6, "paid": False}
        invoke = AsyncMock(side_effect=[{"items": [item]}, dict(eligible=True, paid=False, expected=6),
                                        {"status": "awaiting_approval"}])
        self.assertEqual((await process("issuer", invoke, apply=True))["applied"], 1)
        self.assertEqual(invoke.await_args.args[0], "submit_reward_proposal")
        self.assertEqual(invoke.await_args.args[1]["outcome"], "recommend_payment")
        invoke = AsyncMock(return_value={"items": []})
        self.assertIsNone((await process("auditor", invoke))["snapshot"])
        invoke.assert_awaited_once_with("get_audit_history", {})

    def test_minimum_explains_without_rejection(self):
        from tg_bot.backend import ReportSummary
        from tg_bot.handlers import report_outcome
        report = ReportSummary(report_id="r", status="in_review", minimum_time={"seconds": 1740, "required": 1800})
        text = report_outcome(report)
        self.assertIn("29 мин", text)
        self.assertIn("30 мин", text)
        self.assertIn("открыто", text)
        report.minimum_time.seconds = 1800
        self.assertEqual(report_outcome(report), "")

    def test_managed_roles_do_not_assume_seed_names(self):
        text = registration_note(RegistrationChange(before=2, after=1, managed=True))
        self.assertIn("№2", text)
        self.assertNotIn("волонтёр", text)

    async def test_stop_during_read_prevents_write(self):
        stop = asyncio.Event()

        async def invoke(name, args):
            if name == "list_applications":
                return {"items": [{"report_id": "id", "revision": "v", "expected": 6, "paid": False}]}
            self.assertEqual(name, "check_eligibility")
            stop.set()
            return dict(eligible=True, paid=False, expected=6)

        stats = await process("issuer", invoke, stop=stop, apply=True)
        self.assertEqual(stats["applied"], 0)

    @unittest.skipUnless(os.name == "posix", "SIGTERM handling on the Linux deployment host")
    async def test_three_processes_use_separate_roles_and_exit_on_stop(self):
        calls = []
        roles = {"arbiter": "list_cases", "issuer": "list_applications", "auditor": "get_audit_history"}
        tokens = {role: os.urandom(32).hex() for role in roles}

        async def serve(request):
            role, name = request.match_info["role"], request.match_info["name"]
            if roles.get(role) != name or request.headers.get("Authorization") != "Bearer " + tokens[role]:
                raise web.HTTPForbidden()
            calls.append(role)
            return web.json_response({"items": []})

        app = web.Application()
        app.router.add_post("/api/v1/agents/{role}/tools/{name}", serve)
        async with TestServer(app) as server:
            async def check(role):
                proc = await asyncio.create_subprocess_exec(
                    sys.executable, "-B", "-m", "arbiter_demo.fastify", role, "--interval", "60",
                    env={"HACK_COIN_API_URL": str(server.make_url("/")), "PSH_MCP_TOKEN": tokens[role]},
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                )
                try:
                    line = await asyncio.wait_for(proc.stdout.readline(), 15)
                    self.assertEqual(json.loads(line)["role"], role)
                    self.assertNotIn(tokens[role].encode(), line)
                    proc.terminate()
                    self.assertEqual(await asyncio.wait_for(proc.wait(), 10), 0)
                finally:
                    if proc.returncode is None:
                        proc.kill()
                        await proc.wait()

            await asyncio.gather(*(check(role) for role in roles))
        self.assertCountEqual(calls, roles)
