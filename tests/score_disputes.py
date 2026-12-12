"""Evaluate post-confirmation dispute outcomes on frozen synthetic facts. Print JSON."""
import argparse
import asyncio
import os
from pathlib import Path
import secrets
import sys

from aiohttp import ClientSession, ClientTimeout
from aiohttp.test_utils import TestServer
from yarl import URL

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from arbiter_demo.app import create_app
from arbiter_demo.arbiter import LocalArbiter, StubArbiter


async def run(options):
    token = secrets.token_hex(32)
    async with ClientSession(timeout=ClientTimeout(total=15)) as client:
        model = StubArbiter()
        if options.url:
            model = LocalArbiter(client, URL(options.url), os.getenv("LOCAL_LLM_API_KEY", ""), options.model)
        app = create_app(model, api_token=secrets.token_hex(), admin_token=secrets.token_hex(), pshik_token=token)
        async with TestServer(app) as server:
            env = {k: v for k, v in os.environ.items() if k.upper() in {"PATH", "SYSTEMROOT", "TEMP", "TMP", "HOME"}}
            env.update(PSH_TEST_ARBITER_URL=str(server.make_url("/")), PSH_TEST_ARBITER_TOKEN=token,
                       PSH_AGENT_TEXT="1" if options.url else "0")
            child = await asyncio.create_subprocess_exec(
                "node", "tests/score-disputes.mjs", *(["--from-intake"] if options.from_intake else []),
                cwd=ROOT, env=env)
            try:
                return await child.wait()
            finally:
                if child.returncode is None:
                    child.terminate()
                    await child.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-intake", action="store_true",
                        help="Submit through the site intake path before simulating operator confirmation.")
    parser.add_argument("--url", help="OpenAI-compatible /v1 endpoint. Omit for a baseline without the model.")
    parser.add_argument("--model", default=os.environ.get("LOCAL_LLM_MODEL", "local"))
    sys.exit(asyncio.run(run(parser.parse_args())))
