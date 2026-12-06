"""A small in-memory rate limiter for public widget traffic.

Counts are kept per process. That is enough for one server process; before running
several workers or servers, move the counts to a shared store such as Redis.
"""
from __future__ import annotations

import math
import os
import threading
import time
from collections import deque
from typing import Callable, Deque, Dict, Iterable, Optional, Tuple

WINDOW_SECONDS = 60.0


def chat_limits() -> Tuple[int, int]:
    """Messages per minute: (per visitor, per widget). Override with environment variables."""

    def _read(name: str, default: int) -> int:
        try:
            return max(1, int(os.getenv(name, default)))
        except ValueError:
            return default

    return (
        _read("PAVIQ_WIDGET_VISITOR_MSGS_PER_MIN", 12),
        _read("PAVIQ_WIDGET_SITE_MSGS_PER_MIN", 120),
    )


class RateLimiter:
    """Sliding-window counter: at most `limit` hits per `window` seconds in each bucket."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._hits: Dict[str, Deque[float]] = {}
        self._lock = threading.Lock()
        self._calls = 0

    def hit(self, rules: Iterable[Tuple[str, int, float]]) -> Optional[int]:
        """Count one request against every (bucket, limit, window) rule.

        Returns None when all rules allow it (and records the hit), otherwise the whole
        seconds until it would be allowed (and records nothing).
        """
        rules = list(rules)
        now = self._clock()
        with self._lock:
            retry_after = 0.0
            for bucket, limit, window in rules:
                hits = self._hits.setdefault(bucket, deque())
                while hits and now - hits[0] >= window:
                    hits.popleft()
                if len(hits) >= limit:
                    retry_after = max(retry_after, window - (now - hits[0]))
            if retry_after > 0:
                return max(1, math.ceil(retry_after))
            for bucket, _, _ in rules:
                self._hits[bucket].append(now)
            self._prune(now)
        return None

    def _prune(self, now: float) -> None:
        self._calls += 1
        if self._calls % 500:
            return
        idle = [b for b, hits in self._hits.items() if not hits or now - hits[-1] >= WINDOW_SECONDS]
        for bucket in idle:
            del self._hits[bucket]


_default_limiter = RateLimiter()


def get_widget_rate_limiter() -> RateLimiter:
    """FastAPI dependency returning the shared limiter."""
    return _default_limiter
