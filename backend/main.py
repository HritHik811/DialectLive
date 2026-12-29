"""
DialectLive — FastAPI app and the WebSocket bridge between the browser and
the Gemini Multimodal Live API.

    browser mic  ──ws──►  this app  ──Live API──►  Gemini
    browser spk  ◄──ws──  this app  ◄──Live API──  Gemini

Audio formats are fixed by the Live API and must not be changed here: input
is 16 kHz mono PCM16, output is 24 kHz mono PCM16 (see gemini_live_client).
This module only base64-wraps those bytes for JSON transport.
"""

import asyncio
import base64
import ipaddress
import json
import logging
import time
import uuid
from contextlib import asynccontextmanager
from typing import NamedTuple

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from starlette.websockets import WebSocketState

from auth import AuthError, SupabaseAuth
from gemini_live_client import INPUT_SAMPLE_RATE, OUTPUT_SAMPLE_RATE, LiveSession
from logging_utils import SessionMetrics, configure_logging, log_event
from monitoring import init_monitoring, report_error
from personas import (
    CUSTOM_SCENARIO_ID,
    DEFAULT_PROFICIENCY,
    LANGUAGES,
    PROFICIENCY_LEVELS,
    SCENARIOS,
    config_payload,
    sanitize_custom_scenario,
)
from rate_limit import RateLimiter, TokenBucket
from settings import Settings  # imports load_dotenv() side effect

settings = Settings.load()
configure_logging(settings.log_level)
logger = logging.getLogger("dialectlive")

limiter = RateLimiter(
    max_per_ip=settings.max_sessions_per_ip,
    max_global=settings.max_concurrent_sessions,
    starts_per_window=settings.session_starts_per_window,
    window_seconds=settings.rate_limit_window_seconds,
)

# Same limiter, keyed on the signed-in user instead of the address.
user_limiter = RateLimiter(
    max_per_ip=settings.max_sessions_per_user,
    max_global=0,
    starts_per_window=settings.session_starts_per_window,
    window_seconds=settings.rate_limit_window_seconds,
)


class LiveSlot:
    """A signed-in user's running conversation, so a newer one can replace it."""

    def __init__(self) -> None:
        self.replaced = asyncio.Event()  # set by the newer conversation
        self.released = asyncio.Event()  # set once the slot is free again


# Oldest first.
live_slots: dict[str, list[LiveSlot]] = {}

auth_client = (
    SupabaseAuth(settings.supabase_url, settings.supabase_publishable_key)
    if settings.supabase_url and settings.supabase_publishable_key
    else None
)

init_monitoring(settings.sentry_dsn, settings.environment)

# --- Limits on what one connected client may send ---------------------------
# The real client sends a ~1.7 kB frame 25 times a second (32 kB/s of audio).
MAX_FRAME_CHARS = 64_000
MAX_TEXT_CHARS = 500
AUDIO_BYTES_PER_SECOND = INPUT_SAMPLE_RATE * 2  # 16-bit mono
MESSAGES_PER_SECOND = 60

# RFC 6455 close codes used below.
WS_CLOSE_NORMAL = 1000
WS_CLOSE_POLICY_VIOLATION = 1008
WS_CLOSE_INTERNAL_ERROR = 1011
WS_CLOSE_TRY_AGAIN_LATER = 1013

# How long to wait for the browser to acknowledge a close.
CLOSE_TIMEOUT_SECONDS = 2

# How long a new conversation waits for the one it replaces to finish.
REPLACE_TIMEOUT_SECONDS = 5


@asynccontextmanager
async def lifespan(_app: FastAPI):
    log_event(
        logger,
        "startup",
        model=settings.gemini_live_model,
        api_key_present=bool(settings.gemini_api_key),
        allowed_origins=",".join(settings.allowed_origins),
        enforce_ws_origin=settings.enforce_ws_origin,
        max_session_seconds=settings.max_session_seconds,
        max_sessions_per_ip=settings.max_sessions_per_ip,
        max_concurrent_sessions=settings.max_concurrent_sessions,
        session_starts_per_window=settings.session_starts_per_window,
        require_auth=settings.require_auth,
    )
    if settings.require_auth and auth_client is None:
        logger.warning(
            "Sign-in is required but SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY are not "
            "both set, so every session will be refused."
        )
    elif not settings.require_auth:
        logger.warning("Sign-in is OFF: anyone who can reach this server can use it.")
    if not settings.gemini_api_key:
        logger.warning("GEMINI_API_KEY is not set — sessions will be refused.")
    yield
    log_event(logger, "shutdown", active_sessions=limiter.active_total)


app = FastAPI(
    title="DialectLive",
    lifespan=lifespan,
    # The API explorer is handy locally and a free map for attackers in public.
    docs_url="/docs" if settings.enable_docs else None,
    redoc_url=None,
    openapi_url="/openapi.json" if settings.enable_docs else None,
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Strict-Transport-Security"] = "max-age=31536000"
    if not settings.enable_docs:
        response.headers["Content-Security-Policy"] = (
            "default-src 'none'; frame-ancestors 'none'"
        )
    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_methods=["GET"],
)


# ---------------------------------------------------------------- REST ----


@app.get("/api/config")
def get_config():
    """Single source of truth for the frontend's pickers, served straight from
    personas.py. The frontend fetches this on load; its local copy is only an
    offline fallback."""
    return config_payload()


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model": settings.gemini_live_model,
        "input_sample_rate": INPUT_SAMPLE_RATE,
        "output_sample_rate": OUTPUT_SAMPLE_RATE,
    }


# ------------------------------------------------------------- helpers ----


def _normalise_ip(raw: str | None) -> str | None:
    """A valid address, or None. IPv6 is grouped by /64, because one home
    connection normally controls that whole range."""
    try:
        ip = ipaddress.ip_address((raw or "").strip())
    except ValueError:
        return None
    if ip.version == 6:
        if ip.ipv4_mapped:
            return str(ip.ipv4_mapped)
        return str(ipaddress.ip_network(f"{ip}/64", strict=False).network_address)
    return str(ip)


def _client_ip(websocket: WebSocket) -> str:
    """Best-effort client identity for rate limiting.

    CLIENT_IP_HEADER names a header the hosting proxy always overwrites, so it
    can be trusted. X-Forwarded-For is different: many proxies (Render's
    included) KEEP whatever the visitor sent and append to it, so its first
    entry is attacker-controlled. Only the last entry, added by the proxy
    directly in front of us, is used, and only when TRUST_PROXY_HEADERS is on.
    """
    if settings.client_ip_header:
        ip = _normalise_ip(websocket.headers.get(settings.client_ip_header))
        if ip:
            return ip
    if settings.trust_proxy_headers:
        forwarded = websocket.headers.getlist("x-forwarded-for")
        if forwarded:
            ip = _normalise_ip(forwarded[-1].split(",")[-1])
            if ip:
                return ip
    return websocket.client.host if websocket.client else "unknown"


async def _try_send(websocket: WebSocket, payload: dict) -> None:
    """Send if the socket is still usable; never raise on a dying socket."""
    if websocket.application_state is not WebSocketState.CONNECTED:
        return
    try:
        await websocket.send_json(payload)
    except (WebSocketDisconnect, RuntimeError):
        pass


async def _try_close(websocket: WebSocket, code: int = WS_CLOSE_NORMAL, reason: str = "") -> None:
    """End the connection without waiting long for the other side.

    Render's proxy holds back a close that the server starts, so the browser
    would learn of it ~20 s late while this session's slot stayed taken. The
    message asks the browser to hang up itself, which does get through at once.
    """
    if websocket.application_state is not WebSocketState.CONNECTED:
        return
    await _try_send(websocket, {"type": "closing", "code": code, "reason": reason})
    try:
        await asyncio.wait_for(websocket.close(code=code, reason=reason), CLOSE_TIMEOUT_SECONDS)
    except (WebSocketDisconnect, RuntimeError, asyncio.TimeoutError):
        pass


class StartParams(NamedTuple):
    language_id: str
    dialect_id: str
    scenario_id: str
    proficiency_id: str
    custom_scenario: str | None


def _validate_start(start_msg: dict) -> tuple[str | None, StartParams | None]:
    """Returns (error_message, params). Exactly one of the two is None."""
    if not isinstance(start_msg, dict) or start_msg.get("type") != "start":
        return "Expected a 'start' message first.", None

    language_id = start_msg.get("language")
    dialect_id = start_msg.get("dialect")
    scenario_id = start_msg.get("scenario")

    # These are used as dictionary keys, so anything but a string is refused.
    if not all(isinstance(v, str) for v in (language_id, dialect_id, scenario_id)):
        return "Language, dialect and scenario are required.", None

    if language_id not in LANGUAGES:
        return f"Unknown language '{language_id[:40]}'.", None
    if dialect_id not in LANGUAGES[language_id]["dialects"]:
        return f"Unknown dialect '{dialect_id[:40]}'.", None

    custom_scenario = None
    if scenario_id == CUSTOM_SCENARIO_ID:
        custom_scenario = sanitize_custom_scenario(start_msg.get("custom_scenario"))
        if custom_scenario is None:
            return "A custom scenario needs a short description.", None
    elif scenario_id not in SCENARIOS:
        return f"Unknown scenario '{scenario_id[:40]}'.", None

    # An unknown level falls back to the default rather than refusing the
    # session: a stale client shouldn't be locked out over a pacing hint.
    proficiency_id = start_msg.get("proficiency") or DEFAULT_PROFICIENCY
    if not isinstance(proficiency_id, str) or proficiency_id not in PROFICIENCY_LEVELS:
        proficiency_id = DEFAULT_PROFICIENCY

    return None, StartParams(
        language_id, dialect_id, scenario_id, proficiency_id, custom_scenario
    )


# ----------------------------------------------------------- WebSocket ----


@app.websocket("/ws/session")
async def ws_session(websocket: WebSocket):
    session_id = uuid.uuid4().hex[:8]
    origin = websocket.headers.get("origin")

    # Origin check happens before accept(), so a disallowed browser gets an
    # HTTP-level rejection and never reaches the Gemini code path.
    if not settings.origin_allowed(origin):
        log_event(
            logger, "session_rejected", session=session_id, reason="origin_not_allowed", origin=origin
        )
        await websocket.close(code=WS_CLOSE_POLICY_VIOLATION, reason="Origin not allowed")
        return

    await websocket.accept()
    ip = _client_ip(websocket)

    if not settings.gemini_api_key:
        log_event(logger, "session_rejected", session=session_id, reason="no_api_key", ip=ip)
        await _try_send(
            websocket,
            {
                "type": "error",
                "code": "server_misconfigured",
                "message": "Server misconfigured: GEMINI_API_KEY not set.",
            },
        )
        await _try_close(websocket, WS_CLOSE_INTERNAL_ERROR, "missing api key")
        return

    decision = limiter.acquire(ip)
    if not decision.allowed:
        log_event(
            logger,
            "session_rejected",
            session=session_id,
            reason=decision.reason,
            ip=ip,
            active_for_ip=limiter.active_for_ip(ip),
            active_total=limiter.active_total,
        )
        await _try_send(
            websocket,
            {
                "type": "error",
                "code": decision.reason,
                "message": decision.message,
                "retry_after_s": decision.retry_after_s,
            },
        )
        await _try_close(websocket, WS_CLOSE_TRY_AGAIN_LATER, decision.reason or "rate limited")
        return

    try:
        await _run_session(websocket, session_id, ip)
    finally:
        limiter.release(ip)


async def _run_session(websocket: WebSocket, session_id: str, ip: str) -> None:
    metrics = SessionMetrics(session_id)

    try:
        # A connection that says nothing still holds a session slot, so a few
        # silent sockets could lock everyone out. Give up on them quickly.
        raw = await asyncio.wait_for(
            websocket.receive_text(), timeout=settings.start_timeout_seconds or None
        )
        if len(raw) > MAX_FRAME_CHARS:
            raise ValueError("start message too large")
        start_msg = json.loads(raw)
    except asyncio.TimeoutError:
        log_event(logger, "session_rejected", session=session_id, reason="start_timeout", ip=ip)
        await _try_close(websocket, WS_CLOSE_POLICY_VIOLATION, "no start message")
        return
    except WebSocketDisconnect:
        log_event(logger, "session_abandoned", session=session_id, reason="disconnect_before_start")
        return
    except (ValueError, KeyError, RecursionError):  # bad JSON, oversized or binary frame
        await _try_send(
            websocket,
            {"type": "error", "code": "bad_start", "message": "Start message was not valid JSON."},
        )
        await _try_close(websocket, WS_CLOSE_POLICY_VIOLATION, "bad start message")
        return

    error_message, parsed = _validate_start(start_msg)
    if error_message or parsed is None:
        log_event(logger, "session_rejected", session=session_id, reason="invalid_start", ip=ip)
        await _try_send(
            websocket, {"type": "error", "code": "invalid_start", "message": error_message}
        )
        await _try_close(websocket, WS_CLOSE_POLICY_VIOLATION, "invalid start message")
        return

    try:
        user_id = await _authorise(start_msg.get("access_token"))
    except AuthError as exc:
        log_event(logger, "session_rejected", session=session_id, reason=exc.code, ip=ip)
        await _try_send(
            websocket,
            {
                "type": "error",
                "code": exc.code,
                "message": exc.message,
                "retry_after_s": exc.retry_after_s,
            },
        )
        await _try_close(websocket, WS_CLOSE_POLICY_VIOLATION, exc.code)
        return

    slot = LiveSlot()
    if user_id is not None:
        live_slots.setdefault(user_id, []).append(slot)
    try:
        await _run_conversation(websocket, session_id, ip, parsed, metrics, slot)
    finally:
        if user_id is not None:
            live_slots[user_id].remove(slot)
            if not live_slots[user_id]:
                del live_slots[user_id]
            user_limiter.release(user_id)
            slot.released.set()


async def _make_room(user_id: str) -> None:
    """End this user's oldest conversation if they are at their limit.

    Someone who opens a new conversation is done with the old one, which is
    often a tab they forgot or a connection that died without saying so.
    """
    limit = settings.max_sessions_per_user
    waiting = [s for s in live_slots.get(user_id, ()) if not s.replaced.is_set()]
    if not limit or user_limiter.active_for_ip(user_id) < limit or not waiting:
        return
    waiting[0].replaced.set()
    try:
        await asyncio.wait_for(waiting[0].released.wait(), REPLACE_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        pass  # the limiter below still refuses if the slot isn't free


async def _authorise(token: object) -> str | None:
    """Verify the user and reserve their session. Raises AuthError if refused.

    Returns the user id whose `user_limiter` slot the caller must release, or
    None when sign-in is switched off.
    """
    if not settings.require_auth:
        return None
    if auth_client is None:
        raise AuthError("server_misconfigured", "Sign-in isn't set up on this server yet.")

    user = await auth_client.verify(token)
    await _make_room(user.id)
    decision = user_limiter.acquire(user.id)
    if not decision.allowed:
        message = decision.message or ""
        if decision.reason == "ip_concurrent":
            message = "Your last conversation is still closing."
        raise AuthError("user_limit", message, decision.retry_after_s)
    try:
        await auth_client.claim_session(token)
    except BaseException:
        user_limiter.release(user.id)
        raise
    return user.id


async def _run_conversation(
    websocket: WebSocket,
    session_id: str,
    ip: str,
    parsed: StartParams,
    metrics: SessionMetrics,
    slot: LiveSlot,
) -> None:
    log_event(
        logger,
        "session_start",
        session=session_id,
        ip=ip,
        lang=parsed.language_id,
        dialect=parsed.dialect_id,
        scenario=parsed.scenario_id,
        proficiency=parsed.proficiency_id,
        # Logged as a length only: the description is the learner's own words.
        custom_scenario_chars=len(parsed.custom_scenario or ""),
        active_total=limiter.active_total,
    )

    end_reason = "unknown"
    try:
        async with LiveSession(
            api_key=settings.gemini_api_key,
            model=settings.gemini_live_model,
            language_id=parsed.language_id,
            dialect_id=parsed.dialect_id,
            scenario_id=parsed.scenario_id,
            proficiency_id=parsed.proficiency_id,
            custom_scenario=parsed.custom_scenario,
        ) as live:
            await _try_send(
                websocket,
                {
                    "type": "ready",
                    "session_id": session_id,
                    "max_session_seconds": settings.max_session_seconds,
                },
            )
            end_reason = await _pump(websocket, live, metrics, session_id, slot)
    except asyncio.CancelledError:
        end_reason = "cancelled"
        raise
    except Exception as exc:  # noqa: BLE001 — any upstream failure must be reported, not swallowed
        end_reason = "server_error"
        log_event(
            logger,
            "session_error",
            session=session_id,
            error=type(exc).__name__,
            detail=str(exc)[:200],
        )
        report_error(exc)
        await _try_send(
            websocket,
            {
                "type": "error",
                "code": "upstream_error",
                "message": "The language model connection failed. Try reconnecting.",
            },
        )
    finally:
        log_event(logger, "session_end", session=session_id, reason=end_reason, **metrics.summary())
        await _try_close(websocket, WS_CLOSE_NORMAL, end_reason)


def _clean_text(raw: object) -> str:
    """Typed text from the learner, unable to pose as a [DIRECTOR] note.

    The system prompt tells the model to obey messages with that prefix, so
    only this server may send one.
    """
    if not isinstance(raw, str):
        raise TypeError("text must be a string")
    text = " ".join(raw[:MAX_TEXT_CHARS].split())
    # Brackets carry no meaning in speech practice, and dropping them all can't
    # be tricked by nesting the way removing just the tag could.
    return text.translate(str.maketrans("", "", "[]")).strip()


async def _pump(
    websocket: WebSocket,
    live: LiveSession,
    metrics: SessionMetrics,
    session_id: str,
    slot: LiveSlot,
) -> str:
    """Run both directions until one finishes. Returns the end reason."""

    async def client_to_gemini() -> str:
        """Browser -> Gemini: mic audio, optional typed text, control messages."""
        # Generous for a real microphone (including catching up after a network
        # stall), but enough to stop someone pumping hours of audio through.
        messages = TokenBucket(rate=MESSAGES_PER_SECOND, burst=MESSAGES_PER_SECOND * 10)
        audio_bytes = TokenBucket(
            rate=AUDIO_BYTES_PER_SECOND * 1.5, burst=AUDIO_BYTES_PER_SECOND * 15
        )
        while True:
            try:
                # The page sends sound non-stop, even while nobody speaks. If that
                # stops, the page is gone or its microphone is, and waiting
                # longer would only keep the slot from someone else.
                raw = await asyncio.wait_for(
                    websocket.receive_text(), settings.idle_timeout_seconds or None
                )
            except asyncio.TimeoutError:
                return "idle"
            except WebSocketDisconnect:
                return "client_disconnect"
            except KeyError:  # a binary frame; the protocol is text only
                return "protocol_violation"

            if len(raw) > MAX_FRAME_CHARS or not messages.take():
                log_event(logger, "client_flood", session=session_id, chars=len(raw))
                return "protocol_violation"

            # A single malformed frame shouldn't end a conversation, so parse
            # failures are logged and skipped rather than raised.
            try:
                msg = json.loads(raw)
                if not isinstance(msg, dict):
                    raise TypeError("expected an object")
                kind = msg.get("type")

                if kind == "audio":
                    chunk = base64.b64decode(msg["data"], validate=True)
                    if not audio_bytes.take(len(chunk)):
                        continue  # faster than real time: drop it
                    await live.send_audio_chunk(chunk)
                    metrics.audio_chunks_in += 1
                elif kind == "text":
                    text = _clean_text(msg.get("text"))
                    if text:
                        await live.send_text(text)
                elif kind == "control":
                    # Mid-session pacing changes ("Slow down", "Explain that",
                    # proficiency switch). Delivered to the model as a
                    # [DIRECTOR] note — see LiveSession.send_director_note.
                    action, value = msg.get("action"), msg.get("value")
                    if not isinstance(action, str) or not isinstance(value, (str, type(None))):
                        raise TypeError("bad control message")
                    note = await live.send_director_note(action, value)
                    log_event(
                        logger,
                        "control",
                        session=session_id,
                        action=action,
                        value=value,
                        applied=note is not None,
                    )
                    if note is not None:
                        await _try_send(
                            websocket, {"type": "control_applied", "action": action, "value": value}
                        )
                elif kind == "stop":
                    return "client_stop"
                else:
                    log_event(logger, "unknown_client_message", session=session_id, kind=kind)
            except (
                ValueError,  # bad JSON, bad base64, bad text encoding
                KeyError,
                TypeError,
                RecursionError,
            ) as exc:
                log_event(
                    logger, "bad_client_message", session=session_id, error=type(exc).__name__
                )

    async def gemini_to_client() -> str:
        """Gemini -> browser: audio, transcripts, barge-in, feedback tool calls."""
        try:
            async for event in live.receive():
                kind = event["type"]

                if kind == "feedback":
                    # Answer the tool call so the Live API turn can proceed, and
                    # time that round trip — it sits directly in the turn's
                    # critical path, so a slow ack shows up as latency.
                    started = time.perf_counter()
                    await websocket.send_json(
                        {
                            "type": "feedback",
                            "corrected_text": event["corrected_text"],
                            "had_errors": event["had_errors"],
                            "error_notes": event["error_notes"],
                            "corrections": event["corrections"],
                            "slang_used": event["slang_used"],
                        }
                    )
                    await live.send_tool_response(
                        call_id=event["call_id"],
                        name="provide_feedback",
                        response={"status": "ok"},
                    )
                    latency_ms = (time.perf_counter() - started) * 1000
                    metrics.record_tool_call(latency_ms)
                    log_event(
                        logger,
                        "tool_call",
                        session=session_id,
                        name="provide_feedback",
                        latency_ms=latency_ms,
                        had_errors=event["had_errors"],
                    )
                    continue

                if kind == "audio":
                    metrics.audio_chunks_out += 1
                elif kind == "turn_complete":
                    metrics.record_turn()
                    log_event(logger, "turn_complete", session=session_id, turn=metrics.turns)
                elif kind == "interrupted":
                    metrics.record_interruption()
                    log_event(logger, "barge_in", session=session_id, count=metrics.interruptions)

                await websocket.send_json(event)
        except WebSocketDisconnect:
            return "client_disconnect"
        return "upstream_closed"

    to_gemini = asyncio.create_task(client_to_gemini(), name=f"{session_id}-to-gemini")
    to_client = asyncio.create_task(gemini_to_client(), name=f"{session_id}-to-client")

    replaced = asyncio.create_task(slot.replaced.wait(), name=f"{session_id}-replaced")

    done, pending = await asyncio.wait(
        {to_gemini, to_client, replaced},
        timeout=settings.max_session_seconds or None,
        return_when=asyncio.FIRST_COMPLETED,
    )

    # Cancel the surviving direction and *await* it, so neither task is
    # garbage-collected mid-flight ("Task was destroyed but it is pending!").
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)

    if not done:
        log_event(
            logger,
            "session_limit_reached",
            session=session_id,
            max_session_seconds=settings.max_session_seconds,
        )
        await _try_send(
            websocket,
            {
                "type": "session_limit",
                "message": (
                    f"Session reached the {settings.max_session_seconds // 60}-minute limit. "
                    "Start a new one to keep practising."
                ),
            },
        )
        return "duration_cap"

    if replaced in done:
        await _try_send(
            websocket,
            {
                "type": "error",
                "code": "replaced",
                "message": "This conversation ended because you started a new one.",
            },
        )
        return "replaced"

    for task in done:
        exception = task.exception()
        if exception is not None:
            raise exception
        reason = task.result() or "complete"
        if reason == "idle":
            await _try_send(
                websocket,
                {
                    "type": "error",
                    "code": "idle",
                    "message": "We stopped hearing your microphone. Reconnect to carry on.",
                },
            )
        return reason

    return "complete"
