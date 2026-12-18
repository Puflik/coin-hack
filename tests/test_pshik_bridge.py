import unittest

from aiohttp.test_utils import TestClient, TestServer

from arbiter_demo.app import create_app
from arbiter_demo.arbiter import StubArbiter


class PshikBridgeTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = TestClient(TestServer(create_app(StubArbiter(), api_token='test-token', admin_token='admin-token', pshik_token='arbiter-token')))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()

    async def test_authorization_and_outcomes(self):
        url = '/internal/pshik/review'
        facts = {'paid': False, 'confirmed_minutes': [], 'hourly_rate': None}
        response = await self.client.post(url, json=facts)
        self.assertEqual(response.status, 401)
        headers = {'Authorization': 'Bearer arbiter-token'}
        response = await self.client.post(url, json=facts, headers=headers)
        self.assertEqual((await response.json())['outcome'], 'needs_review')
        facts['paid'] = True
        response = await self.client.post(url, json=facts, headers=headers)
        self.assertEqual((await response.json())['outcome'], 'already_paid')
        facts['paid'] = 'false'
        response = await self.client.post(url, json=facts, headers=headers)
        self.assertEqual(response.status, 400)

    async def test_metrics_require_internal_token(self):
        path = '/internal/pshik/metrics'
        for key in ('test-token', 'admin-token'):
            response = await self.client.post(path, headers={'Authorization': 'Bearer ' + key})
            self.assertEqual(response.status, 401)
        response = await self.client.post(path, headers={'Authorization': 'Bearer arbiter-token'})
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.assertEqual(await response.json(), {'source': 'stub', 'queue': None})

    async def test_chat_key_cannot_review_cases_or_access_agent_routes(self):
        from unittest.mock import AsyncMock
        from arbiter_demo.contracts import ArbiterReply
        model = StubArbiter()
        model.chat = AsyncMock(return_value=ArbiterReply(answer="OK"))
        for review_key in ("", "review-key"):
            app = create_app(model, api_token="bot", admin_token="admin",
                             pshik_token=review_key, chat_token="chat-key")
            async with TestClient(TestServer(app)) as client:
                headers = {"Authorization": "Bearer chat-key"}
                url = "/internal/pshik/"
                payload = {"question": "How to report?", "transactions": [], "balance": 0}
                response = await client.post(url + "chat", headers=headers, json=payload)
                self.assertEqual(response.status, 200)
                self.assertEqual((await response.json())["answer"], "OK")
                for path in ("review", "triage", "issuer", "auditor", "metrics"):
                    response = await client.post(url + path, headers=headers, json={})
                    self.assertEqual(response.status, 401 if review_key else 404)
                response = await client.post(url + "chat", headers={"Authorization": "Bearer review-key"}, json=payload)
                self.assertEqual(response.status, 401)

    def test_chat_secret_must_be_separate(self):
        from unittest.mock import patch
        from arbiter_demo.__main__ import Settings, StartupError
        env = dict(HACK_COIN_API_TOKEN="a" * 40, HACK_COIN_DEMO_ADMIN_TOKEN="b" * 40, PSH_ARBITER_TOKEN="c" * 40)
        for key in ["short", *env.values()]:
            with patch.dict("os.environ", dict(env, PSH_CHAT_TOKEN=key), clear=True):
                with self.assertRaises(StartupError):
                    Settings.from_env()
