"""
Environment-driven configuration for the DialectLive backend.

Every tunable lives here, so `main.py` stays declarative and
`backend/.env.example` has exactly one counterpart in code.

Convention: a limit of `0` means "unlimited". That keeps local development
frictionless (set everything to 0) while production can tighten each knob
independently.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

from dotenv import load_dotenv

# Loaded at import time, before any module reads os.environ. Importing this
# module is therefore the one place .env becomes visible to the app — which
# also fixes a subtle ordering bug: gemini_live_client used to read
# GEMINI_LIVE_MODEL at import, which ran *before* main.py called
# load_dotenv(), so the value in .env was silently ignored.
load_dotenv()

DEFAULT_ORIGIN = "http://localhost:5173"
DEFAULT_MODEL = "gemini-3.8-live"


def _str(name: str, default: str) -> str:
    raw = os.environ.get(name)
    return raw.strip() if raw and raw.strip() else default


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip())
    except ValueError:
        return default
    return max(0, value)


def _bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _csv(name: str) -> list[str]:
    raw = os.environ.get(name)
    if not raw:
        return []
    return [item.strip() for item in raw.split(",") if item.strip()]


@dataclass(frozen=True)
class Settings:
    # --- Gemini ---
    gemini_api_key: str | None
    gemini_live_model: str

    # --- Networking / CORS ---
    allowed_origins: list[str] = field(default_factory=lambda: [DEFAULT_ORIGIN])
    enforce_ws_origin: bool = True
    trust_proxy_headers: bool = False
    # Header that the hosting proxy itself sets to the visitor's address and
    # that visitors cannot forge, e.g. "cf-connecting-ip" on Render.
    client_ip_header: str | None = None
    enable_docs: bool = False

    # --- Sign-in (Supabase) ---
    require_auth: bool = False
    supabase_url: str | None = None
    supabase_publishable_key: str | None = None

    # --- Session guardrails (0 == unlimited) ---
    max_session_seconds: int = 900
    max_sessions_per_ip: int = 2
    max_sessions_per_user: int = 2
    start_timeout_seconds: int = 10
    idle_timeout_seconds: int = 20
    max_concurrent_sessions: int = 50
    session_starts_per_window: int = 10
    rate_limit_window_seconds: int = 60

    # --- Observability ---
    log_level: str = "INFO"
    sentry_dsn: str | None = None
    environment: str = "development"

    @classmethod
    def load(cls) -> "Settings":
        # ALLOWED_ORIGINS is the forward-looking name; FRONTEND_ORIGIN is kept
        # as a single-value alias so existing .env files keep working.
        origins = _csv("ALLOWED_ORIGINS")
        if not origins:
            origins = [_str("FRONTEND_ORIGIN", DEFAULT_ORIGIN)]

        supabase_url = _str("SUPABASE_URL", "") or None

        return cls(
            gemini_api_key=os.environ.get("GEMINI_API_KEY") or None,
            gemini_live_model=_str("GEMINI_LIVE_MODEL", DEFAULT_MODEL),
            allowed_origins=origins,
            enforce_ws_origin=_bool("WS_ENFORCE_ORIGIN", True),
            trust_proxy_headers=_bool("TRUST_PROXY_HEADERS", False),
            client_ip_header=_str("CLIENT_IP_HEADER", "").lower() or None,
            enable_docs=_bool("ENABLE_DOCS", False),
            # Configuring Supabase turns sign-in on. Production also sets
            # REQUIRE_AUTH=true, so forgetting the URL refuses sessions
            # instead of silently opening the app to everyone.
            require_auth=_bool("REQUIRE_AUTH", supabase_url is not None),
            supabase_url=supabase_url,
            supabase_publishable_key=_str("SUPABASE_PUBLISHABLE_KEY", "") or None,
            max_session_seconds=_int("MAX_SESSION_SECONDS", 900),
            max_sessions_per_ip=_int("MAX_SESSIONS_PER_IP", 2),
            max_sessions_per_user=_int("MAX_SESSIONS_PER_USER", 2),
            start_timeout_seconds=_int("START_TIMEOUT_SECONDS", 10),
            idle_timeout_seconds=_int("IDLE_TIMEOUT_SECONDS", 20),
            max_concurrent_sessions=_int("MAX_CONCURRENT_SESSIONS", 50),
            session_starts_per_window=_int("SESSION_STARTS_PER_WINDOW", 10),
            rate_limit_window_seconds=_int("RATE_LIMIT_WINDOW_SECONDS", 60),
            log_level=_str("LOG_LEVEL", "INFO").upper(),
            sentry_dsn=_str("SENTRY_DSN", "") or None,
            environment=_str("APP_ENV", "development"),
        )

    def origin_allowed(self, origin: str | None) -> bool:
        """Whether a browser `Origin` header may open a WebSocket session.

        A missing Origin is allowed: non-browser clients (curl, the pytest
        suite, load balancers' health probes) don't send one, and the header
        is only a defence against *browser* cross-site connections, which
        always send it.
        """
        if not self.enforce_ws_origin:
            return True
        if origin is None:
            return True
        if "*" in self.allowed_origins:
            return True
        return origin in self.allowed_origins
