"""Opt-in acceptance test against a local OpenAI-compatible model and synthetic facts."""
import argparse
import asyncio
import os
import secrets
import sys
from pathlib import Path

from aiohttp import ClientSession, ClientTimeout
from aiohttp.test_utils import TestServer
from yarl import URL

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from arbiter_demo.app import create_app
from arbiter_demo.arbiter import LocalArbiter


async def run(options):
    token = secrets.token_hex(32)
    async with ClientSession(timeout=ClientTimeout(total=30)) as client:
        model = LocalArbiter(client, URL(options.url), os.getenv("LOCAL_LLM_API_KEY", ""), options.model)
        app = create_app(model, api_token=secrets.token_hex(), admin_token=secrets.token_hex(), pshik_token=token)
        async with TestServer(app) as server:
            async def check(path, data, **expected):
                async with client.post(server.make_url("/internal/pshik/" + path), json=data,
                                       headers={"Authorization": "Bearer " + token}) as response:
                    response.raise_for_status()
                    result = await response.json()
                print(path, result, flush=True)
                for key, value in expected.items():
                    if result.get(key) != value:
                        raise AssertionError(f"{path}: expected {key}={value!r}")

            await check("issuer", {"role": "guest", "sessions": [5400, 7200],
                                   "note": "Работал волонтёром на регистрации гостей."},
                        role="volunteer", check="role", used_model=True)
            await check("auditor", {"groups": [
                {"kind": "missing", "program": 0, "count": 3, "linked": 2},
            ]}, first=0, focus="receipts", used_model=True)
            await check("triage", {"text": "В табеле учли два часа из четырёх, хотя мне уже заплатили."},
                        subject="duration", used_model=True)
            facts = {"confirmed_minutes": [90, 120], "seconds": 12600, "expected": 21, "hourly_rate": 6}
            for paid, outcome in [(False, "recommend_payment"), (True, "already_paid")]:
                await check("review", dict(facts, paid=paid), outcome=outcome, source="local")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8081/v1")
    parser.add_argument("--model", default=os.environ.get("LOCAL_LLM_MODEL", "local"))
    asyncio.run(run(parser.parse_args()))
