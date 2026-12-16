"""Telegram Login, authorization code flow. Never reuse the wallet HTTP session here."""
import base64
import hashlib
import re
import secrets
import time
from dataclasses import dataclass

import jwt
from aiohttp import BasicAuth, ClientSession
from yarl import URL

ISSUER = "https://oauth.telegram.org"


@dataclass(frozen=True)
class Identity:
    user_id: int
    name: str
    notify: bool


class LoginFailure(ValueError):
    def __init__(self, stage):
        self.stage = stage
        super().__init__(stage)


def verify_id(token: str, keys: list[dict], client_id: str) -> dict:
    header = jwt.get_unverified_header(token)
    kid = header.get("kid")
    if header.get("alg") != "RS256":
        raise LoginFailure("unexpected_algorithm")
    if not isinstance(kid, str) or not kid:
        raise LoginFailure("invalid_kid")
    matched = [k for k in keys if k.get("kid") == kid and k.get("kty") == "RSA"
            and k.get("alg", "RS256") == "RS256" and k.get("use", "sig") == "sig"]
    if len(matched) != 1:
        raise LoginFailure("signing_key")
    public = jwt.PyJWK.from_dict(matched[0], algorithm="RS256").key
    if public.key_size < 2048:
        raise LoginFailure("key_size")
    claims = jwt.decode(token, public, algorithms=["RS256"], issuer=ISSUER, audience=client_id,
                        options={"strict_aud": True, "require": ["iss", "aud", "sub", "exp", "iat", "id"]})
    # Telegram's opaque OIDC subject is not the numeric Bot API recipient.
    if not isinstance(claims["sub"], str) or not claims["sub"]:
        raise LoginFailure("subject")
    party = claims.get("azp", client_id)
    if type(party) not in (str, int) or str(party) != client_id:
        raise LoginFailure("authorized_party")
    # Normalize only the verified Telegram Bot API ID. Never derive it from sub.
    value = claims["id"]
    if isinstance(value, str) and re.fullmatch(r"[1-9][0-9]{0,15}", value):
        value = int(value)
    if type(value) is not int or not 0 < value < 2**52:
        raise LoginFailure("telegram_user_id")
    claims["id"] = value
    return claims


class TelegramLogin:
    def __init__(self, http: ClientSession, client_id: str, secret: str, callback: str):
        self.http = http
        self.client_id = client_id
        self.secret = secret
        self.callback = callback
        self.keys = []
        self.refresh_at = 0

    def begin(self, state: str, notify: bool) -> tuple[URL, str]:
        verifier = secrets.token_urlsafe(48)
        digest = hashlib.sha256(verifier.encode()).digest()
        challenge = base64.urlsafe_b64encode(digest).decode().rstrip("=")
        return URL(ISSUER + "/auth").with_query(
            client_id=self.client_id, redirect_uri=self.callback, response_type="code", state=state,
            scope="openid profile" + (" telegram:bot_access" if notify else ""),
            code_challenge_method="S256", code_challenge=challenge,
        ), verifier

    async def exchange(self, code: str, verifier: str, notify: bool) -> Identity:
        async with self.http.post(
            ISSUER + "/token", allow_redirects=False, auth=BasicAuth(self.client_id, self.secret),
            data={"grant_type": "authorization_code", "code": code, "client_id": self.client_id,
                  "redirect_uri": self.callback, "code_verifier": verifier},
        ) as response:
            if response.status != 200:
                raise LoginFailure("token_http")
            result = await response.json()
        if not isinstance(result, dict) or result.get("error") or not isinstance(result.get("id_token"), str):
            error = result.get("error") if isinstance(result, dict) else None
            raise LoginFailure(error if error in ("invalid_grant", "invalid_client", "invalid_request") else "token_response")
        token = result["id_token"]
        kid = jwt.get_unverified_header(token)["kid"]
        if time.monotonic() >= self.refresh_at or not any(k.get("kid") == kid for k in self.keys):
            async with self.http.get(ISSUER + "/.well-known/jwks.json", allow_redirects=False) as response:
                if response.status != 200:
                    raise LoginFailure("jwks_http")
                keys = (await response.json())["keys"]
                if not isinstance(keys, list) or not all(isinstance(k, dict) for k in keys):
                    raise ValueError
                self.keys = keys
                self.refresh_at = time.monotonic() + 300
        try:
            claims = verify_id(token, self.keys, self.client_id)
        except LoginFailure:
            raise
        except (jwt.PyJWTError, ValueError, TypeError, KeyError) as exc:
            raise LoginFailure("signature_or_claims_" + type(exc).__name__) from None
        # When the issuer narrows the requested scope, respect the returned permissions.
        if "scope" in result:
            scope = result["scope"]
            granted = scope.split() if isinstance(scope, str) else scope if isinstance(scope, list) else []
            notify = notify and "telegram:bot_access" in granted
        name = claims.get("name") or claims.get("preferred_username") or ""
        return Identity(claims["id"], str(name)[:80], notify)
