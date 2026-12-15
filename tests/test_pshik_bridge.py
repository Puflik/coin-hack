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
