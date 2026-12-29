"""
The real backend with a FAKE Gemini, for stress testing without using any quota.
Sign-in and limits are switched off, so run it on your own machine only:

    cd loadtest
    uvicorn fake_server:app --port 8123 --log-level error
"""

import asyncio
import base64
import os
import sys
from pathlib import Path

os.environ.update(
    GEMINI_API_KEY="fake",
    REQUIRE_AUTH="false",
    SUPABASE_URL="",
    SENTRY_DSN="",
    MAX_SESSIONS_PER_IP="0",
    MAX_CONCURRENT_SESSIONS="0",
    SESSION_STARTS_PER_WINDOW="0",
    LOG_LEVEL="ERROR",
)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))

import main  # noqa: E402

AUDIO = base64.b64encode(bytes(4800)).decode()  # 100 ms of 24 kHz silence


class FakeGemini:
    """Speaks for five seconds, listens for five seconds, repeats."""

    def __init__(self, **_kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def send_audio_chunk(self, _chunk):
        pass

    async def receive(self):
        while True:
            for _ in range(50):
                await asyncio.sleep(0.1)
                yield {"type": "audio", "data": AUDIO}
            await asyncio.sleep(5)


main.LiveSession = FakeGemini
app = main.app
