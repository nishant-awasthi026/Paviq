"""Tell a lost internet connection apart from a database that isn't answering.

Paviq uses two databases: MongoDB (accounts, widgets) and Qdrant (documents and their
vectors). Their errors carry the low-level cause in the message, ``__cause__`` or, for
Qdrant, ``source``. When the server can't resolve names or route anywhere, the machine is
offline. Any other connection failure means that database can't be reached: it is down,
slow to answer, the address is wrong, or it doesn't allow this machine's IP address.
"""
from __future__ import annotations

import re
from typing import Optional, Tuple

import httpx
from pymongo.errors import ConfigurationError, ConnectionFailure
from qdrant_client.http.exceptions import ResponseHandlingException, UnexpectedResponse

MONGODB = "mongodb"
QDRANT = "qdrant"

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


def classify_vector_store_error(exc: BaseException) -> Optional[str]:
    """OFFLINE or UNREACHABLE when Qdrant can't be reached; None for anything else."""
    if isinstance(exc, ResponseHandlingException):
        source = exc.source
        if not isinstance(source, httpx.TransportError):
            return None  # Qdrant answered, but with something unreadable: a bug, not the network
        return OFFLINE if _OFFLINE_PATTERNS.search(str(source)) else UNREACHABLE
    if isinstance(exc, UnexpectedResponse) and exc.status_code in (502, 503, 504):
        return UNREACHABLE  # Qdrant's own gateway says the cluster isn't answering
    return None


def classify_outage(exc: BaseException) -> Optional[Tuple[str, str]]:
    """(MONGODB or QDRANT, OFFLINE or UNREACHABLE) when a database can't be reached, else None."""
    reason = classify_db_error(exc)
    if reason:
        return MONGODB, reason
    reason = classify_vector_store_error(exc)
    if reason:
        return QDRANT, reason
    return None


def describe_db_error(exc: BaseException, limit: int = 300) -> str:
    """One readable line for logs: the error type and the start of its message."""
    if isinstance(exc, ResponseHandlingException):
        exc = exc.source  # the network error underneath says what actually happened
    text = " ".join(str(exc).split())
    text = text.split(", Timeout:")[0]  # drop pymongo's long topology description
    if len(text) > limit:
        text = text[: limit - 1] + "…"
    return f"{type(exc).__name__}: {text}"
