"""Tell a lost internet connection apart from a database that isn't answering.

MongoDB errors carry the low-level cause in their message or in ``__cause__``. When the
server can't resolve names or route anywhere, the machine is offline. Any other connection
failure means MongoDB itself can't be reached: it is down, the address is wrong, or Atlas
doesn't allow this machine's IP address.
"""
from __future__ import annotations

import re
from typing import Optional

from pymongo.errors import ConfigurationError, ConnectionFailure

OFFLINE = "offline"  # no working network or DNS on the server's machine
UNREACHABLE = "unreachable"  # the network may work, but MongoDB doesn't answer

# What operating systems say when there is no working network or DNS
_OFFLINE_PATTERNS = re.compile(
    r"getaddrinfo failed"  # Windows: name lookup failed (Errno 11001 / 11002)
    r"|WinError 10051|WinError 10065"  # Windows: network / host unreachable
    r"|Network is unreachable|No route to host"
    r"|Temporary failure in name resolution"  # Linux: DNS unavailable
    r"|nodename nor servname provided"  # macOS: name lookup failed
    r"|Name or service not known",
    re.IGNORECASE,
)
# dnspython errors that pymongo wraps when an SRV lookup gets no answer at all
_DNS_OFFLINE_ERRORS = {"NoNameservers", "LifetimeTimeout", "Timeout"}


def classify_db_error(exc: BaseException) -> Optional[str]:
    """OFFLINE or UNREACHABLE for a connection problem; None for anything else."""
    if isinstance(exc, ConfigurationError):
        cause = exc.__cause__
        if cause is None or not type(cause).__module__.startswith("dns"):
            return None  # a genuinely wrong setting (bad URI or option), not the network
        return OFFLINE if type(cause).__name__ in _DNS_OFFLINE_ERRORS else UNREACHABLE
    if isinstance(exc, ConnectionFailure):
        return OFFLINE if _OFFLINE_PATTERNS.search(str(exc)) else UNREACHABLE
    return None


def describe_db_error(exc: BaseException, limit: int = 300) -> str:
    """One readable line for logs: the error type and the start of its message."""
    text = " ".join(str(exc).split())
    text = text.split(", Timeout:")[0]  # drop pymongo's long topology description
    if len(text) > limit:
        text = text[: limit - 1] + "…"
    return f"{type(exc).__name__}: {text}"
