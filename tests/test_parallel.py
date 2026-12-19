import asyncio
import os
import unittest
from unittest.mock import patch

from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer

from arbiter_demo.__main__ import Settings
from arbiter_demo.arbiter import LocalArbiter
from arbiter_demo.traffic import ModelQueue


class ParallelTests(unittest.IsolatedAsyncioTestCase):
    def test_independent_provider_limits(self):
        env = dict(HACK_COIN_API_TOKEN="bot", HACK_COIN_DEMO_ADMIN_TOKEN="admin",
                   GIGACHAT_CREDENTIALS="test", HACK_COIN_ARBITER="gigachat")
        with patch.dict(os.environ, env, clear=True):
            giga = Settings.from_env()
            os.environ.update(HACK_COIN_ARBITER="local", LOCAL_LLM_URL="http://model/v1", LOCAL_LLM_CONCURRENCY="4")
            local = Settings.from_env()
        self.assertEqual((giga.concurrency, giga.requests_per_minute), (1, 2))
        self.assertEqual((local.concurrency, local.requests_per_minute), (4, 0))
        self.assertEqual(local.wait_seconds, 20)
        self.assertEqual(giga.wait_seconds, 5)

    async def test_parallel_slots_and_cancellation(self):
        queue = ModelQueue(concurrency=4)
        async def task():
            async with queue.slot():
                await asyncio.sleep(.02)
        tasks = [asyncio.create_task(task()) for _ in range(12)]
        await asyncio.sleep(.005)
        tasks[0].cancel()
        tasks[8].cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.assertEqual(queue.metrics(), {"peak": 4, "started": 11, "active": 0, "waiting": 0})

    async def test_local_failover_uses_separate_auth(self):
        calls = []
        async def complete(request):
            calls.append((request.path, request.headers["Authorization"], (await request.json())["model"]))
            if request.path.startswith("/first"):
                raise web.HTTPServiceUnavailable()
            return web.json_response({"choices": [{"message": {"content": "ok"}}]})
        app = web.Application()
        app.router.add_post("/{service}/v1/chat/completions", complete)
        async with TestServer(app) as server, ClientSession() as session:
            model = LocalArbiter(session, server.make_url("/first/v1"), "one", "primary")
            model.fallback = LocalArbiter(session, server.make_url("/second/v1"), "two", "backup")
            self.assertEqual(await model._complete([], max_tokens=8), "ok")
            self.assertEqual(model.metrics()["failovers"], 1)
            self.assertEqual(model.metrics()["completed"], 1)
            self.assertEqual(model.metrics()["active"], 0)
        self.assertEqual(calls, [("/first/v1/chat/completions", "Bearer one", "primary"),
                                 ("/second/v1/chat/completions", "Bearer two", "backup")])
