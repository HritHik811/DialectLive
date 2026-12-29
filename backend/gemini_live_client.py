from __future__ import annotations

import base64
import re
from typing import AsyncIterator

from google import genai
from google.genai import types

from personas import (
    DEFAULT_PROFICIENCY,
    FEEDBACK_TOOL_DECLARATION,
    LANGUAGES,
    build_director_note,
    build_system_instruction,
)

# The Live API streams input at 16kHz mono PCM16 and streams output at
# 24kHz mono PCM16. The frontend must match these rates.
INPUT_SAMPLE_RATE = 16000
OUTPUT_SAMPLE_RATE = 24000

# Google recommends 500-800 ms: any less and it cuts people off mid-sentence.
# Newer learners stop to search for words, so they get a little longer.
DEFAULT_SILENCE_MS = 500
SILENCE_MS = {"a2_b1": 700}


class LiveSession:
    """One live, bidirectional Gemini conversation for a single WebSocket client."""

    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        language_id: str,
        dialect_id: str,
        scenario_id: str,
        proficiency_id: str = DEFAULT_PROFICIENCY,
        custom_scenario: str | None = None,
    ):
        # google-genai 3.x defaults to API version "v1", which does not serve the
        # Live API: the WebSocket handshake fails with HTTP 404. Pin v1beta.
        self._client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(api_version="v1beta"),
        )
        self._model = model
        self._language_id = language_id
        self._dialect_id = dialect_id
        self._scenario_id = scenario_id
        self._proficiency_id = proficiency_id
        self._custom_scenario = custom_scenario
        self._session_ctx = None
        self.session = None  # set in __aenter__

    def _config(self) -> types.LiveConnectConfig:
        voice_name = LANGUAGES[self._language_id]["dialects"][self._dialect_id]["voice"]
        system_instruction = build_system_instruction(
            self._language_id,
            self._dialect_id,
            self._scenario_id,
            self._proficiency_id,
            self._custom_scenario,
        )

        return types.LiveConnectConfig(
            response_modalities=["AUDIO"],
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(
                        voice_name=voice_name
                    )
                )
            ),
            system_instruction=types.Content(
                parts=[types.Part(text=system_instruction)]
            ),
            # Native barge-in: the API's own VAD detects when the user starts
            # speaking over the model and emits an interruption signal in the
            # response stream (handled in main.py as server_content.interrupted).
            realtime_input_config=types.RealtimeInputConfig(
                automatic_activity_detection=types.AutomaticActivityDetection(
                    disabled=False,
                    # Keep the audio just before speech was detected, so the
                    # first syllable ("I'll...") isn't clipped.
                    prefix_padding_ms=300,
                    # How long a silence means "I'm done". This is dead time
                    # before every reply; the server's own default is ~800 ms.
                    silence_duration_ms=SILENCE_MS.get(
                        self._proficiency_id, DEFAULT_SILENCE_MS
                    ),
                )
            ),
            input_audio_transcription=types.AudioTranscriptionConfig(
                language_codes=LANGUAGES[self._language_id]["transcription_codes"]
            ),
            output_audio_transcription=types.AudioTranscriptionConfig(),
            tools=[types.Tool(function_declarations=[FEEDBACK_TOOL_DECLARATION])],
        )

    async def __aenter__(self) -> "LiveSession":
        self._session_ctx = self._client.aio.live.connect(
            model=self._model, config=self._config()
        )
        self.session = await self._session_ctx.__aenter__()
        return self

    async def __aexit__(self, exc_type, exc, tb):
        if self._session_ctx is not None:
            ctx, self._session_ctx = self._session_ctx, None
            self.session = None
            await ctx.__aexit__(exc_type, exc, tb)

    async def send_audio_chunk(self, pcm16_bytes: bytes) -> None:
        """Push one chunk of 16kHz mono PCM16 mic audio to Gemini."""
        await self.session.send_realtime_input(
            audio=types.Blob(data=pcm16_bytes, mime_type=f"audio/pcm;rate={INPUT_SAMPLE_RATE}")
        )

    async def send_text(self, text: str) -> None:
        """Optional: allow a typed message instead of / alongside voice.
        Goes through send_realtime_input, the same channel as audio."""
        await self.session.send_realtime_input(text=text)

    async def send_director_note(self, action: str, value: str | None = None) -> str | None:
        """Apply a mid-session pacing change from the UI.

        `system_instruction` is fixed for the life of a Live API session, so the
        instruction is injected as a [DIRECTOR]-prefixed realtime text turn
        instead; the system prompt tells the model to obey it silently and never
        read it aloud. Returns the note that was sent, or None if the action was
        unrecognised.
        """
        note = build_director_note(action, value)
        if note is None:
            return None
        if action == "set_proficiency" and value:
            # Keep the stored level in step, so a reconnect rebuilds the prompt
            # at the level the learner last chose.
            self._proficiency_id = value
        await self.session.send_realtime_input(text=note)
        return note

    async def send_tool_response(self, call_id: str, name: str, response: dict) -> None:
        await self.session.send_tool_response(
            function_responses=[
                types.FunctionResponse(
                    id=call_id,
                    name=name,
                    response=response,
                    # Tool calls are non-blocking on gemini-3.8-live, and by
                    # default the model takes a new turn when the result comes
                    # back. This is only an acknowledgement, so ask for none.
                    scheduling=types.FunctionResponseScheduling.SILENT,
                )
            ]
        )

    async def receive(self) -> AsyncIterator[dict]:
        """
        Yields normalized event dicts for main.py to forward to the browser:
          {"type": "audio", "data": "<base64 pcm16 24k>"}
          {"type": "input_transcript", "text": "..."}
          {"type": "output_transcript", "text": "..."}
          {"type": "interrupted"}
          {"type": "turn_complete"}
          {"type": "feedback", "corrected_text": ..., "had_errors": ..., ...}
        """
        # IMPORTANT: session.receive() yields messages for a single turn and
        # then its async iterator ends (StopAsyncIteration) once that turn's
        # turn_complete fires — it is not a single stream for the whole
        # session. We loop around it indefinitely so callers get a continuous
        # event stream across every subsequent turn, not just the first one.
        while True:
            async for message in self.session.receive():
                for event in parse_live_message(message):
                    yield event
            # Inner `async for` ended — that was just the end of one turn.
            # Loop back and call self.session.receive() again for the next one.


# Internal markers the model sometimes leaks into its own transcript, such as
# "<no speech>{pause}". Nobody said them, so they must not reach the screen.
_TRANSCRIPT_MARKERS = re.compile(r"<\s*no[ _]speech\s*>|\{\s*pause\s*\}", re.IGNORECASE)


def parse_live_message(message) -> list[dict]:
    """Normalise one Live API message into zero or more client events.

    Split out of `receive()` so it can be unit-tested against stub messages
    without opening a Gemini socket (see backend/tests/test_tool_parsing.py).
    """
    events: list[dict] = []
    server_content = getattr(message, "server_content", None)

    if server_content is not None:
        if getattr(server_content, "interrupted", False):
            events.append({"type": "interrupted"})

        model_turn = getattr(server_content, "model_turn", None)
        if model_turn is not None:
            for part in getattr(model_turn, "parts", None) or []:
                inline_data = getattr(part, "inline_data", None)
                if inline_data is not None and getattr(inline_data, "data", None):
                    audio_b64 = base64.b64encode(inline_data.data).decode("ascii")
                    events.append({"type": "audio", "data": audio_b64})

        in_tr = getattr(server_content, "input_transcription", None)
        if in_tr is not None and getattr(in_tr, "text", None):
            events.append({"type": "input_transcript", "text": in_tr.text})

        out_tr = getattr(server_content, "output_transcription", None)
        if out_tr is not None and getattr(out_tr, "text", None):
            spoken = _TRANSCRIPT_MARKERS.sub("", out_tr.text)
            if spoken:
                events.append({"type": "output_transcript", "text": spoken})

        if getattr(server_content, "turn_complete", False):
            events.append({"type": "turn_complete"})

    tool_call = getattr(message, "tool_call", None)
    if tool_call is not None:
        for fc in getattr(tool_call, "function_calls", None) or []:
            if fc.name != "provide_feedback":
                continue
            args = dict(fc.args or {})
            corrections = _clean_corrections(args.get("corrections"))
            events.append(
                {
                    "type": "feedback",
                    "call_id": fc.id,
                    "corrected_text": args.get("corrected_text", ""),
                    # The model sometimes reports had_errors=false while still
                    # listing corrections (or the reverse). The structured list
                    # is the more reliable signal, so let it win.
                    "had_errors": bool(args.get("had_errors", False)) or bool(corrections),
                    "error_notes": args.get("error_notes", ""),
                    "corrections": corrections,
                    "slang_used": _clean_slang(args.get("slang_used")),
                }
            )

    return events


def _text(value: object) -> str:
    return str(value).strip() if value is not None else ""


def _clean_corrections(raw) -> list[dict]:
    """Keep only corrections the UI can actually render.

    An entry needs both the original phrase (to highlight in the user's
    sentence) and the replacement; anything else the model improvises is
    dropped rather than shown as a blank chip.
    """
    if not isinstance(raw, (list, tuple)):
        return []
    cleaned = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        original = _text(item.get("original"))
        correction = _text(item.get("correction"))
        if not original or not correction:
            continue
        cleaned.append(
            {
                "original": original,
                "correction": correction,
                "explanation": _text(item.get("explanation")),
                "category": _text(item.get("category")) or "other",
            }
        )
    return cleaned


def _clean_slang(raw) -> list[dict]:
    """Drop malformed slang entries — the model occasionally returns a bare
    string or an object missing `meaning`, and the UI expects term+meaning."""
    if not isinstance(raw, (list, tuple)):
        return []
    cleaned = []
    for item in raw:
        if isinstance(item, dict) and item.get("term"):
            cleaned.append(
                {
                    "term": _text(item["term"]),
                    "meaning": _text(item.get("meaning")),
                    "literal": _text(item.get("literal")),
                    "usage_note": _text(item.get("usage_note")),
                }
            )
    return cleaned
