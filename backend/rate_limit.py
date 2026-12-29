"""
In-process session rate limiting.

Each live conversation pins one Gemini Live socket open for its whole
duration, so the resource worth protecting is *concurrent sessions*, not
request throughput. This limiter therefore enforces three things:

  1. concurrent sessions per client IP      (MAX_SESSIONS_PER_IP)
  2. concurrent sessions across the process (MAX_CONCURRENT_SESSIONS)
  3. new sessions per IP in a rolling window (SESSION_STARTS_PER_WINDOW
     over RATE_LIMIT_WINDOW_SECONDS) — stops a reconnect loop from
     burning quota

Scope caveat: state lives in this process only. Behind multiple uvicorn
workers each worker enforces its own share, so the effective ceiling is
`workers x limit`. For a hard global cap, back this with Redis — the
`acquire`/`release` surface is deliberately small enough to swap out.
"""

from __future__ import annotations

import time
from collections import defaultdict, deque
from dataclasses import dataclass


@dataclass(frozen=True)
class Decision:
    allowed: bool
    reason: str | None = None
    message: str | None = None
    retry_after_s: int | None = None


class TokenBucket:
    """Allows `rate` units per second on average, with bursts up to `burst`."""

    def __init__(self, rate: float, burst: float, clock=time.monotonic) -> None:
        self._rate, self._burst, self._clock = rate, burst, clock
        self._tokens = burst
        self._updated = clock()

    def take(self, amount: float = 1) -> bool:
        now = self._clock()
        self._tokens = min(self._burst, self._tokens + (now - self._updated) * self._rate)
        self._updated = now
        if amount > self._tokens:
            return False
        self._tokens -= amount
        return True


class RateLimiter:
    def __init__(
        self,
        *,
        max_per_ip: int = 2,
        max_global: int = 50,
        starts_per_window: int = 10,
        window_seconds: int = 60,
        clock=time.monotonic,
    ) -> None:
        self._max_per_ip = max_per_ip
        self._max_global = max_global
        self._starts_per_window = starts_per_window
        self._window_seconds = window_seconds
        self._clock = clock

        self._active_per_ip: dict[str, int] = defaultdict(int)
        self._active_total = 0
        self._starts: dict[str, deque[float]] = defaultdict(deque)
        self._last_sweep = clock()

    @property
    def active_total(self) -> int:
        return self._active_total

    def active_for_ip(self, ip: str) -> int:
        return self._active_per_ip.get(ip, 0)

    def _prune(self, ip: str, now: float) -> deque[float]:
        stamps = self._starts[ip]
        cutoff = now - self._window_seconds
        while stamps and stamps[0] < cutoff:
            stamps.popleft()
        return stamps

    def _sweep(self, now: float) -> None:
        """Forget clients with no recent starts, so memory can't grow forever."""
        if now - self._last_sweep < self._window_seconds:
            return
        self._last_sweep = now
        cutoff = now - self._window_seconds
        for ip in [k for k, v in self._starts.items() if not v or v[-1] < cutoff]:
            del self._starts[ip]

    def acquire(self, ip: str) -> Decision:
        """Try to reserve a session slot for `ip`.

        On an allowed decision the caller MUST call `release(ip)` exactly once
        when the session ends — use a try/finally around the session body.
        """
        now = self._clock()
        self._sweep(now)

        if self._max_global and self._active_total >= self._max_global:
            return Decision(
                allowed=False,
                reason="global_concurrent",
                message="The server is at capacity. Please try again in a moment.",
                retry_after_s=30,
            )

        if self._max_per_ip and self._active_per_ip.get(ip, 0) >= self._max_per_ip:
            return Decision(
                allowed=False,
                reason="ip_concurrent",
                message=(
                    f"You already have {self._active_per_ip[ip]} practice session(s) open. "
                    "Close one before starting another."
                ),
                retry_after_s=5,
            )

        if self._starts_per_window:
            stamps = self._prune(ip, now)
            if len(stamps) >= self._starts_per_window:
                retry_after = int(max(1, self._window_seconds - (now - stamps[0])))
                return Decision(
                    allowed=False,
                    reason="ip_rate",
                    message="Too many sessions started recently. Please wait a moment.",
                    retry_after_s=retry_after,
                )
            stamps.append(now)

        self._active_per_ip[ip] += 1
        self._active_total += 1
        return Decision(allowed=True)

    def release(self, ip: str) -> None:
        if self._active_per_ip.get(ip):
            self._active_per_ip[ip] -= 1
            if self._active_per_ip[ip] == 0:
                self._active_per_ip.pop(ip, None)
        if self._active_total > 0:
            self._active_total -= 1
