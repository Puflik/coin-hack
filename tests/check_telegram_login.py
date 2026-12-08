"""Offline smoke test: temporary real alpha wallet, signed mock OIDC, no Telegram network."""
import asyncio
import json
import os
import re
import secrets
import socket
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import jwt
from aiohttp import ClientSession, DummyCookieJar
from aiohttp.test_utils import TestClient, TestServer
from cryptography.hazmat.primitives.asymmetric import rsa
from yarl import URL

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
SITE = Path(os.environ.get("PSHIK_DIR", ROOT / "pshik")).resolve()
from tg_bot.backend import HttpBackend, WalletNotLinked
from tg_bot.handlers import greet_linked
from tg_bot.login import create_login_app, link_alpha
from tg_bot.oidc import ISSUER, TelegramLogin

ORIGIN = "https://pshik.example"


async def check(base, token):
    async with ClientSession(cookie_jar=DummyCookieJar()) as http, ClientSession(
        headers={"Authorization": "Bearer " + token}, cookie_jar=DummyCookieJar()
    ) as service:
        backend = HttpBackend(service, base, is_pshik=True)
        async def rpc(method, args):
            async with http.post(base / "api", headers={"Origin": ORIGIN}, json={"method": method, "args": args}) as r:
                r.raise_for_status()
                return (await r.json())["result"], r.cookies

        # Sign the node's challenge with a throwaway wallet, exactly like the site.
        signer = await asyncio.create_subprocess_exec(
            "node", "--input-type=module", "-e",
            """import { Wallet } from 'ethers';
               import { createInterface } from 'node:readline';
               const w = Wallet.createRandom();
               console.log(w.address);
               for await (const line of createInterface({input:process.stdin})) {
                 console.log(JSON.stringify({signature: await w.signMessage(JSON.parse(line)),
                    keystore: await w.encrypt('temporary-test-wallet')})); break;
               }""", cwd=SITE, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)
        address = (await signer.stdout.readline()).decode().strip()
        challenge, _ = await rpc("challenge", [address])
        signed, _ = await signer.communicate(json.dumps(challenge["message"]).encode() + b"\n")
        _, cookies = await rpc("join", [dict(address=address, login="tg-test", proof=secrets.token_hex(32), **json.loads(signed),
                                              name="Участник", group="test")])
        session = cookies["pshik_session"].value
        issuer = MagicMock()
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        public = {**jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key(), as_dict=True), "kid": "example"}
        issuer.get.return_value.__aenter__.return_value = AsyncMock(
            status=200, json=AsyncMock(return_value={"keys": [public]}))
        provider = TelegramLogin(issuer, "777", "dummy", ORIGIN + "/telegram/callback")
        bot = AsyncMock()

        async def link(cookie, uid):
            await link_alpha(http, backend, base, ORIGIN, cookie, uid)

        async def welcome(uid):
            return await greet_linked(bot, backend, uid)

        server = TestServer(create_login_app(ORIGIN, provider, link, welcome, "test_bot"))
        async with TestClient(server) as browser:
            async def connect(uid):
                token = jwt.encode(dict(id=uid, sub="123456789", name="Тест", iss=ISSUER, aud="777",
                                        iat=int(time.time()), exp=int(time.time())+60),
                                   key, algorithm="RS256", headers={"kid":"example"})
                issuer.post.return_value.__aenter__.return_value = AsyncMock(
                    status=200, json=AsyncMock(return_value={"id_token":token}))
                start = await browser.post("/telegram/start", cookies={"pshik_session":session},
                                           headers={"Origin":ORIGIN}, data={"notify":"yes"}, allow_redirects=False)
                assert start.status == 303
                state = URL(start.headers["Location"]).query["state"]
                flow = {k:v.value for k,v in start.cookies.items()}
                callback = await browser.get("/telegram/callback", cookies=flow, params={"state":state,"code":"code"})
                assert callback.status == 200
                ticket = re.search('name="ticket" value="([^"]+)"', await callback.text())[1]
                return await browser.post("/telegram/confirm", cookies={**flow, "pshik_session":session},
                                          headers={"Origin":ORIGIN}, data={"ticket":ticket})

            first = await connect(101)
            assert first.status == 200, await first.text()
            balance = await backend.get_balance(telegram_user_id=101)
            bot.send_message.assert_awaited_once()
            assert bot.send_message.await_args.args[0] == 101
            assert str(balance.amount) + " PSH" in bot.send_message.await_args.args[1]
            assert (await connect(102)).status != 200
            bot.send_message.assert_awaited_once()
            try:
                await backend.get_balance(telegram_user_id=102)
            except WalletNotLinked:
                pass
            else:
                raise AssertionError("Another Telegram account gained access")
            print("OK: signed login, wallet balance, one welcome, denied a second Telegram account.")


async def main():
    if not (SITE / "scripts/local.mjs").is_file():
        raise SystemExit("Set PSHIK_DIR to the alpha node directory with scripts/local.mjs")
    with tempfile.TemporaryDirectory(prefix="pshik-login-") as directory:
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        api_token = secrets.token_hex(32)
        base = URL(f"http://127.0.0.1:{port}")
        env = {k:os.environ[k] for k in ("PATH","HOME","SystemRoot","USERPROFILE","TEMP","TMP") if k in os.environ}
        env.update(PORT=str(port), PSH_LOCAL_DATA=directory, PSH_PUBLIC_ORIGIN=ORIGIN, PSH_LISTEN="127.0.0.1",
                   HACK_COIN_API_TOKEN=api_token, PSH_ARBITER_TOKEN=secrets.token_hex(32))
        node = await asyncio.create_subprocess_exec("node", "scripts/local.mjs", cwd=SITE,
                                                     stdout=asyncio.subprocess.PIPE, env=env)
        try:
            async with asyncio.timeout(70):
                while True:
                    line = await node.stdout.readline()
                    if not line:
                        raise RuntimeError("Alpha node exited before startup")
                    if ORIGIN.encode() in line or str(base).encode() in line:
                        break
                await check(base, api_token)
        finally:
            if node.returncode is None:
                node.terminate()
                await node.wait()


if __name__ == "__main__":
    asyncio.run(main())
