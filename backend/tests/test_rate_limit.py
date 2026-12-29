"""Session limiting: concurrency per IP, global concurrency, and start rate."""

import pytest

from rate_limit import RateLimiter


class FakeClock:
    """Monotonic clock the test advances by hand, so window expiry is testable
    without sleeping."""

    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


def limiter(**overrides):
    options = {
        "max_per_ip": 2,
        "max_global": 5,
        "starts_per_window": 3,
        "window_seconds": 60,
    }
    options.update(overrides)
    return RateLimiter(**options)


class TestPerIpConcurrency:
    def test_allows_up_to_the_limit(self):
        rl = limiter(starts_per_window=0)
        assert [rl.acquire("1.1.1.1").allowed for _ in range(2)] == [True, True]
        assert rl.active_for_ip("1.1.1.1") == 2

    def test_rejects_beyond_the_limit(self):
        rl = limiter(starts_per_window=0)
        rl.acquire("1.1.1.1")
        rl.acquire("1.1.1.1")
        decision = rl.acquire("1.1.1.1")
        assert decision.allowed is False
        assert decision.reason == "ip_concurrent"
        assert decision.message and decision.retry_after_s

    def test_release_frees_a_slot(self):
        rl = limiter(starts_per_window=0)
        rl.acquire("1.1.1.1")
        rl.acquire("1.1.1.1")
        rl.release("1.1.1.1")
        assert rl.acquire("1.1.1.1").allowed is True

    def test_other_ips_are_unaffected(self):
        rl = limiter(starts_per_window=0)
        rl.acquire("1.1.1.1")
        rl.acquire("1.1.1.1")
        assert rl.acquire("2.2.2.2").allowed is True

    def test_release_of_an_unknown_ip_is_harmless(self):
        rl = limiter()
        rl.release("never-seen")
        assert rl.active_total == 0

    def test_counters_do_not_go_negative(self):
        rl = limiter(starts_per_window=0)
        rl.acquire("1.1.1.1")
        for _ in range(5):
            rl.release("1.1.1.1")
        assert rl.active_total == 0
        assert rl.active_for_ip("1.1.1.1") == 0


class TestGlobalConcurrency:
    def test_global_cap_applies_across_ips(self):
        rl = limiter(max_per_ip=0, max_global=2, starts_per_window=0)
        assert rl.acquire("1.1.1.1").allowed is True
        assert rl.acquire("2.2.2.2").allowed is True
        decision = rl.acquire("3.3.3.3")
        assert decision.allowed is False
        assert decision.reason == "global_concurrent"

    def test_global_is_checked_before_per_ip(self):
        # At capacity, the honest answer is "the server is full", not "you have
        # too many sessions" — the latter would send the user looking for their
        # own stray tabs.
        rl = limiter(max_per_ip=1, max_global=1, starts_per_window=0)
        rl.acquire("1.1.1.1")
        assert rl.acquire("1.1.1.1").reason == "global_concurrent"


class TestStartRate:
    def test_rejects_too_many_starts_in_the_window(self):
        rl = limiter(max_per_ip=0, max_global=0, starts_per_window=3)
        for _ in range(3):
            assert rl.acquire("1.1.1.1").allowed is True
            rl.release("1.1.1.1")

        decision = rl.acquire("1.1.1.1")
        assert decision.allowed is False
        assert decision.reason == "ip_rate"
        assert 0 < decision.retry_after_s <= 60

    def test_window_expires(self):
        clock = FakeClock()
        rl = RateLimiter(
            max_per_ip=0, max_global=0, starts_per_window=2, window_seconds=60, clock=clock
        )
        rl.acquire("1.1.1.1")
        rl.acquire("1.1.1.1")
        assert rl.acquire("1.1.1.1").allowed is False

        clock.advance(61)
        assert rl.acquire("1.1.1.1").allowed is True

    def test_rejected_starts_do_not_consume_a_session_slot(self):
        rl = limiter(max_per_ip=1, max_global=5, starts_per_window=0)
        rl.acquire("1.1.1.1")
        rl.acquire("1.1.1.1")  # rejected
        assert rl.active_total == 1


@pytest.mark.parametrize("field", ["max_per_ip", "max_global", "starts_per_window"])
def test_zero_means_unlimited(field):
    """`0` disables one limit without disabling the others."""
    options = {
        "max_per_ip": 1000,
        "max_global": 1000,
        "starts_per_window": 1000,
        "window_seconds": 60,
        field: 0,
    }
    rl = RateLimiter(**options)
    assert all(rl.acquire("1.1.1.1").allowed for _ in range(50))
