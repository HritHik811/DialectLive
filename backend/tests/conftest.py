"""
Shared test fixtures.

Environment variables are set here, at import time, because `main.py` reads its
settings once at module import — conftest is imported before any test module,
so this is the only place the values can be fixed from.
"""

import os
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_ROOT))

os.environ.setdefault("GEMINI_API_KEY", "test-key-not-a-real-key")
os.environ.setdefault("GEMINI_LIVE_MODEL", "gemini-test-model")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost:5173,https://app.example.com")
os.environ.setdefault("WS_ENFORCE_ORIGIN", "true")
os.environ.setdefault("MAX_SESSION_SECONDS", "900")
os.environ.setdefault("MAX_SESSIONS_PER_IP", "2")
os.environ.setdefault("MAX_CONCURRENT_SESSIONS", "10")
os.environ.setdefault("SESSION_STARTS_PER_WINDOW", "0")  # don't throttle the suite
os.environ["REQUIRE_AUTH"] = "false"  # sign-in has its own tests (test_security.py)
os.environ["SUPABASE_URL"] = ""  # never talk to a real project from the suite
os.environ["SENTRY_DSN"] = ""
os.environ.setdefault("LOG_LEVEL", "WARNING")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402
from rate_limit import RateLimiter  # noqa: E402


@pytest.fixture
def client():
    with TestClient(main.app) as test_client:
        yield test_client


@pytest.fixture(autouse=True)
def fresh_limiter(monkeypatch):
    """Give every test its own limiter, so a leaked session slot in one test
    can't fail the next one."""
    monkeypatch.setattr(
        main,
        "limiter",
        RateLimiter(max_per_ip=2, max_global=10, starts_per_window=0, window_seconds=60),
    )


class FakeLiveSession:
    """Stand-in for the Gemini Live session.

    Records what the app sent upstream and replays a scripted list of events
    downstream, so the whole WebSocket bridge can be exercised without a
    network call or an API key. Instances are collected in `created` so a test
    can assert on what the app did.
    """

    created: list["FakeLiveSession"] = []
    scripted_events: list[dict] = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.audio_chunks: list[bytes] = []
        self.texts: list[str] = []
        self.tool_responses: list[dict] = []
        self.director_notes: list[tuple[str, str | None]] = []
        self.events = list(FakeLiveSession.scripted_events)
        FakeLiveSession.created.append(self)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def send_audio_chunk(self, pcm16_bytes):
        self.audio_chunks.append(pcm16_bytes)

    async def send_text(self, text):
        self.texts.append(text)

    async def send_tool_response(self, call_id, name, response):
        self.tool_responses.append({"call_id": call_id, "name": name, "response": response})

    async def send_director_note(self, action, value=None):
        from personas import build_director_note

        note = build_director_note(action, value)
        if note is not None:
            self.director_notes.append((action, value))
        return note

    async def receive(self):
        import asyncio

        for event in self.events:
            yield event
        # The real session stays open across turns; blocking here keeps the
        # session alive so the test, not the stub, decides when it ends.
        await asyncio.Event().wait()


@pytest.fixture
def fake_live(monkeypatch):
    FakeLiveSession.created = []
    FakeLiveSession.scripted_events = []
    monkeypatch.setattr(main, "LiveSession", FakeLiveSession)
    return FakeLiveSession


def start_frame(**overrides):
    frame = {
        "type": "start",
        "language": "de",
        "dialect": "bavarian",
        "scenario": "street_food",
        "proficiency": "b2",
    }
    frame.update(overrides)
    return frame
