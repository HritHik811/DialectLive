"""
User authentication for practice sessions, backed by Supabase Auth.

The browser signs in with Supabase and gets a short-lived access token (a JWT).
It sends that token inside the WebSocket `start` message, never in the URL,
because URLs end up in proxy and browser logs. This module does two things:

  1. `verify`  checks the token's signature against Supabase's PUBLIC keys,
     plus issuer, audience and expiry. No shared secret is stored here.
  2. `claim_session` asks the database to count this session against the
     user's daily allowance. It runs with the user's own token, so the powerful
     service_role key is never needed by this app.

Both fail closed: if anything is wrong or unreachable, no session starts.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass

import httpx
import jwt

# Asymmetric only. Accepting HS256 here would allow classic key-confusion
# attacks, where a public key is used as if it were a shared secret.
ALLOWED_ALGORITHMS = ["ES256", "RS256"]
MAX_TOKEN_CHARS = 8192


class AuthError(Exception):
    """`code` is sent to the browser; `message` is safe to show to the user."""

    def __init__(self, code: str, message: str, retry_after_s: int | None = None):
        super().__init__(code)
        self.code = code
        self.message = message
        self.retry_after_s = retry_after_s


SIGN_IN_AGAIN = "Your sign-in has expired. Please sign in again."
UNAVAILABLE = "Sign-in is unavailable right now. Please try again in a moment."


@dataclass(frozen=True)
class User:
    id: str


class SupabaseAuth:
    def __init__(self, url: str, publishable_key: str, timeout: float = 8.0):
        base = url.rstrip("/")
        self._issuer = f"{base}/auth/v1"
        self._claim_url = f"{base}/rest/v1/rpc/claim_practice_session"
        self._key = publishable_key
        self._timeout = timeout
        self._jwks = jwt.PyJWKClient(
            f"{self._issuer}/.well-known/jwks.json", lifespan=600, timeout=timeout
        )

    def _verify_sync(self, token: str) -> User:
        try:
            if jwt.get_unverified_header(token).get("alg") not in ALLOWED_ALGORITHMS:
                raise AuthError("unauthenticated", SIGN_IN_AGAIN)
            key = self._jwks.get_signing_key_from_jwt(token)
            claims = jwt.decode(
                token,
                key.key,
                algorithms=ALLOWED_ALGORITHMS,
                audience="authenticated",
                issuer=self._issuer,
                leeway=10,
                options={"require": ["exp", "sub", "aud", "iss"]},
            )
        except jwt.PyJWKClientConnectionError as exc:
            raise AuthError("auth_unavailable", UNAVAILABLE) from exc
        except jwt.PyJWTError as exc:
            raise AuthError("unauthenticated", SIGN_IN_AGAIN) from exc

        if claims.get("is_anonymous"):
            raise AuthError("unauthenticated", "Please sign in to practise.")
        return User(id=str(claims["sub"]))

    async def verify(self, token: object) -> User:
        if not isinstance(token, str) or not token or len(token) > MAX_TOKEN_CHARS:
            raise AuthError("unauthenticated", "Please sign in to practise.")
        # Key fetching is blocking I/O, so keep it off the event loop.
        return await asyncio.to_thread(self._verify_sync, token)

    async def claim_session(self, token: str) -> None:
        """Count one session against the daily allowance, or raise AuthError."""
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                response = await client.post(
                    self._claim_url,
                    json={},
                    headers={"apikey": self._key, "Authorization": f"Bearer {token}"},
                )
            if response.status_code in (401, 403):
                raise AuthError("unauthenticated", SIGN_IN_AGAIN)
            response.raise_for_status()
            result = response.json()
            allowed, limit = result["allowed"], result["limit"]
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            raise AuthError("auth_unavailable", UNAVAILABLE) from exc

        if allowed is not True:
            raise AuthError(
                "daily_limit",
                f"You've used all {limit} practice sessions for today. Come back tomorrow!",
            )
