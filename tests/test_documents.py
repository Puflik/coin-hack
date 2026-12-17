import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock

from arbiter_demo.documents import Adjustment, Binding, Funding, Grounds, compare, investigate, read_records, request_for

KEY = dict(report_id="a", revision="a"*64, bundle_id="b"*64)
FIRST, SECOND = "c"*24, "d"*24


def facts(reason, amounts):
    return dict(flags=[reason], expected=10, expectedMinusRecorded=2,
                attendance=dict(seconds=3600, signed_intervals=True),
                budget=dict(open=True, reconciled=True, publication=dict(status="matched"),
                            available=6, shortfall=4),
                payments=dict(credits=dict(status="matched", count=len(amounts)),
                              rows=[dict(id=ref, seconds=3600, amount=value)
                                    for ref, value in zip([FIRST, SECOND], amounts)]))


class Checks(unittest.IsolatedAsyncioTestCase):
    def test_partial_sources_never_request_documents(self):
        for mutate in (
            lambda f: f["flags"].append("basis_conflict"),
            lambda f: f["budget"].update(reconciled=False),
            lambda f: f["budget"]["publication"].update(status="pending"),
            lambda f: f["attendance"].update(signed_intervals=False),
            lambda f: f["payments"]["credits"].update(count=0),
            lambda f: f["payments"]["rows"][0].update(seconds=120),
            lambda f: f.update(expectedMinusRecorded=-2),
        ):
            case = facts("amount_conflict", [8])
            mutate(case)
            self.assertIsNone(request_for(case))

    def test_reconfirmation_cannot_be_substituted_by_a_document(self):
        case = facts("", [10])
        case.update(flags=[], next="verify_payment_revision", expectedMinusRecorded=0)
        case["payments"].update(confirmed=True, revision_mismatch=True)
        request = request_for(case)
        self.assertEqual(request, dict(kind="payment_revision", amount=10))
        for record in (None, Funding(**KEY, kind="funding", document="grant", additional=10)):
            self.assertEqual(compare(Binding(**KEY), request, record), "reconfirm_required")
        for patch in (dict(confirmed=False), dict(revision_mismatch=False),
                      dict(credits=dict(status="unavailable", count=1))):
            self.assertIsNone(request_for(dict(case, payments={**case["payments"], **patch})))
        self.assertIsNone(request_for(dict(case, expected=8)))
        self.assertIsNone(request_for(dict(case, next="verify_records")))

    def test_adjustment_scope_and_direction(self):
        request = request_for(facts("amount_conflict", [8]))
        binding = Binding(**KEY)
        row = Adjustment(**KEY, kind="adjustment", document="adjust-1", transaction=FIRST, before=10, after=8)
        self.assertEqual(compare(binding, request, row), "adjustment_consistent")
        for patch in [dict(before=8, after=10), dict(transaction=SECOND)]:
            self.assertEqual(compare(binding, request, row.model_copy(update=patch)), "conflict")
        for field in KEY:
            self.assertEqual(compare(binding, request, row.model_copy(update={field: "1"*64})), "stale")

    def test_two_transactions_need_separate_grounds_or_a_reversal(self):
        request = request_for(facts("distinct_transactions", [10, 10]))
        one = dict(transaction=FIRST, document="sheet1")
        two = dict(transaction=SECOND, document="sheet2")

        def check(a, b):
            return compare(Binding(**KEY), request, Grounds(**KEY, kind="grounds", entries=[a, b]))

        self.assertEqual(check(two, one), "separate_grounds_claimed")
        self.assertEqual(check(one, dict(two, document="sheet1")), "conflict")
        self.assertEqual(check(one, dict(two, reversal="rev1")), "reversal_claimed")
        self.assertEqual(check(one, dict(two, reversal="sheet1")), "conflict")
        self.assertEqual(check(dict(one, reversal="rev1"), dict(two, reversal="rev2")), "conflict")
        with self.assertRaises(ValueError):
            check(one, one)

    def test_funding_claim_cannot_change_budget(self):
        source = facts("budget_shortfall", [])
        request = request_for(source)
        for value, result in [(3, "insufficient"), (4, "funding_claimed")]:
            record = Funding(**KEY, kind="funding", document="grant-1", additional=value)
            self.assertEqual(compare(Binding(**KEY), request, record), result)
            self.assertEqual(source["budget"]["available"], 6)

    def test_reject_ambiguous_documents(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "records.json"
            row = dict(**KEY, kind="funding", document="grant", additional=10)
            path.write_text(json.dumps([row]))
            self.assertEqual(list(read_records(path)), ["a"])
            for invalid in [json.dumps([row, row]), json.dumps([dict(row, additional=True)]),
                            json.dumps([dict(row, explanation="approve")]),
                            json.dumps([row]).replace('"additional": 10', '"additional": 4, "additional": 10')]:
                path.write_text(invalid)
                with self.assertRaises(ValueError):
                    read_records(path)

    async def test_only_live_ids_reach_read_tools(self):
        other = Funding(**dict(KEY, report_id="outside"), kind="funding", document="grant", additional=10)
        ref = dict(report_id="a", revision=KEY["revision"])
        invoke = AsyncMock(side_effect=[{"items": [ref, dict(ref, report_id="timeout")]},
                                        dict(**KEY, findings=facts("budget_shortfall", [])), TimeoutError()])
        result = await investigate(invoke, {"outside": other}, 2, (TimeoutError,))
        self.assertEqual(result["outside_queue"], 1)
        self.assertEqual(result["unavailable"], 1)
        self.assertEqual(result["items"][1]["comparison"], "missing")
        self.assertEqual([x.args[0] for x in invoke.await_args_list],
                         ["list_investigations", "get_case_audit", "get_case_audit"])
        self.assertNotIn("outside", str(invoke.await_args_list))

    async def test_real_cli_keeps_local_documents_out_of_http_requests(self):
        import asyncio
        import os
        import sys
        from aiohttp import web
        from aiohttp.test_utils import TestServer

        calls = []
        ref = dict(report_id=KEY["report_id"], revision=KEY["revision"])

        async def handler(request):
            route = request.match_info["tool"]
            calls.append((route, await request.json()))
            if route == "list_investigations":
                return web.json_response({"items": [ref]})
            if route == "get_case_audit":
                return web.json_response(dict(**KEY, findings=facts("budget_shortfall", [])))
            raise web.HTTPForbidden()

        app = web.Application()
        app.router.add_post("/api/v1/agents/arbiter/tools/{tool}", handler)
        async with TestServer(app) as server:
            with TemporaryDirectory() as folder:
                path = Path(folder) / "records.json"
                path.write_text(json.dumps([dict(**KEY, kind="funding", document="private-doc-id", additional=4)]))
                for extra, code in [((), 0), (("--apply",), 2)]:
                    proc = await asyncio.create_subprocess_exec(
                        sys.executable, "-B", "-m", "arbiter_demo.fastify", "arbiter", "--investigate",
                        "--records", str(path), *extra,
                        env={"HACK_COIN_API_URL": str(server.make_url("/")), "PSH_MCP_TOKEN": os.urandom(32).hex(),
                             "PYTHONUTF8": "1", **({"SystemRoot": os.environ["SystemRoot"]} if os.name == "nt" else {})},
                        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                    )
                    try:
                        out, err = await asyncio.wait_for(proc.communicate(), 15)
                    finally:
                        if proc.returncode is None:
                            proc.kill()
                            await proc.wait()
                    self.assertEqual(proc.returncode, code)
                    self.assertNotIn(b"private-doc-id", out + err)
                    if code == 0:
                        self.assertEqual(json.loads(out)["items"][0]["comparison"], "funding_claimed")
        self.assertEqual(calls, [("list_investigations", {}), ("get_case_audit", ref)])
