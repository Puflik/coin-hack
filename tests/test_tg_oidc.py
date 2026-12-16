import base64
import hashlib
import time
import unittest
from unittest.mock import AsyncMock, MagicMock

try:
    import jwt
    from cryptography.hazmat.primitives.asymmetric import rsa
except ImportError:
    jwt = None


@unittest.skipUnless(jwt, "Install tg_bot/requirements-login.txt to test Telegram Login")
class OIDCTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        from tg_bot.oidc import ISSUER
        cls.private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.key = {**jwt.algorithms.RSAAlgorithm.to_jwk(cls.private.public_key(), as_dict=True), "kid": "one"}
        cls.claims = dict(id=102, sub="123456789012345", name="Аня", iss=ISSUER, aud="777",
                          exp=int(time.time()) + 600, iat=int(time.time()))

    def sign(self, **updates):
        return jwt.encode({**self.claims, **updates}, self.private, algorithm="RS256", headers={"kid": "one"})

    def test_only_signed_telegram_id_is_authoritative(self):
        from tg_bot.oidc import verify_id
        self.assertEqual(verify_id(self.sign(), [self.key], "777")["id"], 102)
        for values in (dict(id=True), dict(id=-10), dict(id="0102"), dict(id="+102"), dict(id=" 102"),
                       dict(id="1e2"), dict(id="１０２"), dict(id="0"), dict(id=102.0), dict(id=str(2**52)), dict(id=None), dict(iss="other"),
                       dict(exp=1), dict(aud="123"), dict(aud=["777", "123"]), dict(azp="123"), dict(sub="")):
            with self.subTest(values=values), self.assertRaises((jwt.PyJWTError, ValueError)):
                verify_id(self.sign(**values), [self.key], "777")
        wrong = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        bad = jwt.encode(self.claims, wrong, algorithm="RS256", headers={"kid": "one"})
        with self.assertRaises(jwt.InvalidSignatureError):
            verify_id(bad, [self.key], "777")
        for keys in ([], [self.key, self.key], [{**self.key, "use": "enc"}]):
            with self.assertRaises(ValueError):
                verify_id(self.sign(), keys, "777")

    def test_signed_decimal_id_and_diagnostics(self):
        from tg_bot.oidc import verify_id, LoginFailure
        claims = verify_id(self.sign(id="102", azp=777), [self.key], "777")
        self.assertIs(type(claims["id"]), int)
        self.assertEqual(claims["id"], 102)
        for values, stage in [({"azp": 778}, "authorized_party"), ({"id": ""}, "telegram_user_id"),
                              ({"sub": ""}, "subject")]:
            with self.assertRaisesRegex(LoginFailure, "^" + stage + "$"):
                verify_id(self.sign(**values), [self.key], "777")

    async def test_pkce_issuer_and_narrower_grant(self):
        from tg_bot.oidc import TelegramLogin
        http = MagicMock()
        http.post.return_value.__aenter__.return_value = AsyncMock(
            status=200, json=AsyncMock(return_value={"id_token": self.sign(), "scope": "openid profile"}))
        http.get.return_value.__aenter__.return_value = AsyncMock(
            status=200, json=AsyncMock(return_value={"keys": [self.key]}))
        login = TelegramLogin(http, "777", "secret", "https://example.org/telegram/callback")
        url, verifier = login.begin("random", True)
        self.assertEqual(url.host, "oauth.telegram.org")
        self.assertNotIn("secret", str(url))
        self.assertEqual(url.query["scope"], "openid profile telegram:bot_access")
        self.assertEqual(login.begin("next", False)[0].query["scope"], "openid profile")
        self.assertEqual(url.query["code_challenge"], base64.urlsafe_b64encode(
            hashlib.sha256(verifier.encode()).digest()).decode().rstrip("="))
        account = await login.exchange("one-use", verifier, True)
        self.assertEqual((account.user_id, account.notify), (102, False))
        self.assertEqual(http.post.call_args.kwargs["data"]["code_verifier"], verifier)
        self.assertFalse(http.post.call_args.kwargs["allow_redirects"])
        self.assertFalse(http.get.call_args.kwargs["allow_redirects"])

    async def test_token_error_can_be_http_200(self):
        from tg_bot.oidc import TelegramLogin, LoginFailure
        http = MagicMock()
        http.post.return_value.__aenter__.return_value = AsyncMock(
            status=200, json=AsyncMock(return_value={"error":"invalid_grant","error_description":"private"}))
        with self.assertRaisesRegex(LoginFailure,"^invalid_grant$"):
            await TelegramLogin(http,"777","secret","https://example.org/cb").exchange("one","verifier",False)
