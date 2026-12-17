"""Run both batches against an ephemeral chat server and the local PC model."""
import asyncio
import os
from pathlib import Path
import secrets
import sys

from aiohttp import ClientSession, ClientTimeout, web
from yarl import URL

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from arbiter_demo.app import create_app
from arbiter_demo.arbiter import LocalArbiter


async def run():
    token = secrets.token_hex(32)
    os.environ["LOCAL_LLM_DISABLE_THINKING"] = "1"
    key = os.environ.pop("PSH_TEST_MODEL_TOKEN")
    async with ClientSession(timeout=ClientTimeout(total=30)) as client:
        model = LocalArbiter(client, URL("http://127.0.0.1:8091/v1"), key, "pshik-qwen")
        app = create_app(model, api_token=secrets.token_hex(32), admin_token=secrets.token_hex(32), chat_token=token)
        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        try:
            await web.TCPSite(runner, "127.0.0.1", 0).start()
            env = dict(os.environ, PSH_TEST_CHAT_TOKEN=token,
                       PSH_TEST_CHAT_URL=f"http://127.0.0.1:{runner.addresses[0][1]}")
            for flags in ([], ["--fresh"]):
                child = await asyncio.create_subprocess_exec(
                    os.environ.get("NODE_EXE", "node"), str(Path(__file__).with_name("flow.mjs")),
                    "--guided", *flags, env=env)
                if await child.wait():
                    raise RuntimeError("Dispute test failed")
                print(model.metrics(), flush=True)
        finally:
            await runner.cleanup()


if __name__ == "__main__":
    asyncio.run(run())
