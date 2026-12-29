"""
Structured logging helpers.

Log lines are emitted as `event=<name> key=value key=value`, which greps
cleanly in a terminal and parses cleanly in log aggregators (Loki, CloudWatch
Insights, Datadog) without committing to a JSON formatter.

    event=session_start session=1f3a9c20 lang=de dialect=bavarian scenario=street_food ip=127.0.0.1
    event=tool_call session=1f3a9c20 name=provide_feedback latency_ms=41.2 had_errors=true
    event=session_end session=1f3a9c20 reason=client_stop duration_s=86.4 turns=12 tool_calls=12 tool_latency_p50_ms=38.9 interruptions=3
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field


def configure_logging(level: str = "INFO") -> None:
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="%(asctime)s %(levelname)-7s %(message)s",
        datefmt="%H:%M:%S",
    )


def _render(value: object) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        return f"{value:.1f}"
    if value is None:
        return "-"
    # Some values come from the client, so keep one event on one line and stop
    # a huge value from filling the logs.
    text = "".join(ch if ch.isprintable() else " " for ch in str(value)[:200])
    # Quote anything that would break `key=value` splitting.
    return f'"{text}"' if (" " in text or "=" in text) else text


def log_event(logger: logging.Logger, event: str, **fields: object) -> None:
    parts = [f"event={event}"]
    parts.extend(f"{key}={_render(value)}" for key, value in fields.items())
    logger.info(" ".join(parts))


def _percentile(samples: list[float], pct: float) -> float:
    """Nearest-rank percentile. Good enough for a handful of samples per
    session, and avoids pulling in numpy for four numbers."""
    if not samples:
        return 0.0
    ordered = sorted(samples)
    index = min(len(ordered) - 1, int(round(pct / 100 * (len(ordered) - 1))))
    return ordered[index]


@dataclass
class SessionMetrics:
    """Counters for one live conversation, summarised in the session_end line."""

    session_id: str
    started_at: float = field(default_factory=time.perf_counter)
    turns: int = 0
    tool_calls: int = 0
    interruptions: int = 0
    audio_chunks_in: int = 0
    audio_chunks_out: int = 0
    tool_latencies_ms: list[float] = field(default_factory=list)

    def record_turn(self) -> None:
        self.turns += 1

    def record_interruption(self) -> None:
        self.interruptions += 1

    def record_tool_call(self, latency_ms: float) -> None:
        self.tool_calls += 1
        self.tool_latencies_ms.append(latency_ms)

    @property
    def duration_s(self) -> float:
        return time.perf_counter() - self.started_at

    def summary(self) -> dict[str, object]:
        return {
            "duration_s": round(self.duration_s, 1),
            "turns": self.turns,
            "tool_calls": self.tool_calls,
            "interruptions": self.interruptions,
            "audio_chunks_in": self.audio_chunks_in,
            "audio_chunks_out": self.audio_chunks_out,
            "tool_latency_p50_ms": round(_percentile(self.tool_latencies_ms, 50), 1),
            "tool_latency_p95_ms": round(_percentile(self.tool_latencies_ms, 95), 1),
        }
