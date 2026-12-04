"""Run Anton's arbiter against confirmed attendance on the PSH server."""
import asyncio
import logging
import os
import sys

from aiohttp import ClientError, ClientSession, ClientTimeout, TCPConnector

from .__main__ import gigachat_tls, required_env
from .arbiter import Dispute, GigaChatArbiter, StubArbiter, review


async def process_once(api, base, arbiter):
    async with api.get(f"{base}/arbiter/cases", allow_redirects=False) as response:
        response.raise_for_status()
        cases = (await response.json())["items"]
    for case in cases:
        dispute = Dispute(tuple(case["minutes"]), case["hourly_rate"], case["paid"])
        decision = await review(arbiter, dispute)
        body = {"revision": case["revision"], **decision.model_dump(exclude_none=True)}
        async with api.post(f"{base}/arbiter/cases/{case['report_id']}/recommendation",
                            json=body, allow_redirects=False) as response:
            if response.status not in (200, 409):
                logging.warning("Сервер отклонил рекомендацию: HTTP %s", response.status)


async def main():
    mode = os.getenv("HACK_COIN_ARBITER", "stub")
    if mode not in ("stub", "gigachat"):
        raise ValueError("HACK_COIN_ARBITER должен быть stub или gigachat")
    base = required_env("HACK_COIN_API_URL").rstrip("/") + "/api/v1"
    timeout = ClientTimeout(total=35)
    headers = {"Authorization": "Bearer " + required_env("PSH_ARBITER_TOKEN")}
    connector = TCPConnector(ssl=gigachat_tls()) if mode == "gigachat" else None
    async with ClientSession(timeout=timeout, headers=headers) as api, ClientSession(timeout=timeout, connector=connector) as model:
        arbiter = StubArbiter() if mode == "stub" else GigaChatArbiter(
            model, required_env("GIGACHAT_CREDENTIALS"), os.getenv("GIGACHAT_SCOPE", "GIGACHAT_API_PERS"),
            os.getenv("GIGACHAT_MODEL", "GigaChat-2"))
        if sys.argv[1:] == ["--once"]:
            await process_once(api, base, arbiter)
            return
        while True:
            try:
                await process_once(api, base, arbiter)
            except (ClientError, asyncio.TimeoutError) as error:
                logging.warning("Связь с Пшиком: %s", type(error).__name__)
            await asyncio.sleep(3)


if __name__ == "__main__":
    asyncio.run(main())


