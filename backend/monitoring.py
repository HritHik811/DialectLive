"""
Optional error monitoring with Sentry. Does nothing unless SENTRY_DSN is set.

Conversations are personal, so the setup is deliberately strict: no request
bodies, no local variables, no log lines (they contain IP addresses) and no
user details are ever attached to an error report.
"""

from __future__ import annotations

import logging

logger = logging.getLogger("dialectlive")
_enabled = False


def _scrub(event: dict, _hint: dict) -> dict:
    for key in ("request", "user", "breadcrumbs", "extra", "server_name"):
        event.pop(key, None)
    # Stack traces can carry local variables, i.e. transcripts and tokens.
    for group in ("exception", "threads"):
        values = (event.get(group) or {}).get("values") or []
        for item in values:
            for frame in (item.get("stacktrace") or {}).get("frames") or []:
                frame.pop("vars", None)
    return event


def init_monitoring(dsn: str | None, environment: str) -> bool:
    global _enabled
    if not dsn:
        return False
    try:
        import sentry_sdk
    except ImportError:
        logger.warning("SENTRY_DSN is set but sentry-sdk is not installed.")
        return False
    sentry_sdk.init(
        dsn=dsn,
        environment=environment,
        max_request_body_size="never",
        max_breadcrumbs=0,
        traces_sample_rate=0,
        before_send=_scrub,
    )
    _enabled = True
    return True


def report_error(exc: BaseException) -> None:
    if _enabled:
        import sentry_sdk

        sentry_sdk.capture_exception(exc)
