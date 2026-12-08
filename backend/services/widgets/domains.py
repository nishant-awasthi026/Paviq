"""Allowed-websites list: turning what a customer types into entries, and matching browsers against them.

Entries are hosts, optionally with a port or a leading wildcard:

    acme.com          acme.com and www.acme.com, on any port
    www.acme.com      the same two hosts
    *.acme.com        acme.com and every subdomain (shop.acme.com, eu.shop.acme.com)
    localhost:3000    only that port: handy for local testing

The scheme is ignored (http and https both match), because only a page served
from the host itself can send that host as its Origin.
"""
from __future__ import annotations

import ipaddress
import re
from typing import Iterable, List, Optional, Tuple
from urllib.parse import urlsplit

MAX_DOMAINS = 20
# What browsers send as the Origin of a page with no web address: one opened from a file
# (file://), or one inside a sandboxed frame
OPAQUE_ORIGIN = "null"
_LABEL_RE = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")
_DEFAULT_PORTS = {"http": 80, "https": 443}


class DomainError(ValueError):
    """A domain the customer typed that can't be used as an allowed website."""


def _split_port(host_port: str) -> Tuple[str, Optional[int]]:
    if ":" not in host_port:
        return host_port, None
    host, _, port_text = host_port.rpartition(":")
    if not port_text.isdigit() or not 0 < int(port_text) < 65536:
        raise DomainError(f"'{port_text}' isn't a valid port")
    port = int(port_text)
    return host, None if port in _DEFAULT_PORTS.values() else port


def _is_ipv4(host: str) -> bool:
    try:
        return isinstance(ipaddress.ip_address(host), ipaddress.IPv4Address)
    except ValueError:
        return False


def normalize_domain(raw: str) -> str:
    """Clean up one typed entry ("https://Shop.Acme.com/cart" -> "shop.acme.com").

    Raises DomainError with a message meant for the customer.
    """
    text = str(raw or "").strip().lower()
    if not text:
        raise DomainError("Enter a domain, for example acme.com")
    shown = text[:80]

    if "://" in text:
        scheme, _, text = text.partition("://")
        if scheme not in _DEFAULT_PORTS:
            raise DomainError(f"'{shown}' must be a website address (http or https)")
    text = re.split(r"[/?#]", text, maxsplit=1)[0]
    if "@" in text or not text:
        raise DomainError(f"'{shown}' isn't a valid domain")

    wildcard = text.startswith("*.")
    host, port = _split_port(text[2:] if wildcard else text)
    host = host.rstrip(".")
    if "*" in host:
        raise DomainError("Use a wildcard only at the start, like *.acme.com")
    try:
        host = host.encode("idna").decode("ascii")  # international domains, as browsers send them
    except UnicodeError as exc:
        raise DomainError(f"'{shown}' isn't a valid domain") from exc

    if host == "0.0.0.0":
        # Servers print it ("running on 0.0.0.0:8000"), and it looks like "allow everything"
        raise DomainError(
            "0.0.0.0 isn't a website address, and it doesn't allow every site. Add the address "
            "shown in your browser's address bar, like localhost:5500 or acme.com"
        )
    if host == "localhost" or _is_ipv4(host):
        if wildcard:
            raise DomainError("Wildcards work with domain names only, like *.acme.com")
    else:
        labels = host.split(".")
        if len(labels) < 2 or not all(_LABEL_RE.match(label) for label in labels):
            raise DomainError(f"'{shown}' isn't a valid domain. Use something like acme.com")
        if labels[-1].isdigit():
            raise DomainError(f"'{shown}' isn't a valid domain. Use something like acme.com")

    return f"{'*.' if wildcard else ''}{host}{f':{port}' if port else ''}"


def normalize_domains(raw_entries: Iterable[str], saved: Iterable[str] = ()) -> List[str]:
    """Clean a whole list, dropping duplicates and keeping the customer's order.

    Entries in `saved` (the list as stored) are kept as they are: when a rule gets stricter,
    an entry saved before still lets the customer edit the rest of the list.
    """
    kept = set(saved)
    entries: List[str] = []
    for raw in raw_entries:
        entry = raw if raw in kept else normalize_domain(raw)
        if entry not in entries:
            entries.append(entry)
    if len(entries) > MAX_DOMAINS:
        raise DomainError(f"You can allow up to {MAX_DOMAINS} websites")
    return entries


def parse_origin(origin: Optional[str]) -> Optional[Tuple[str, Optional[int]]]:
    """Split a browser Origin header into (host, port). None if missing, opaque ("null") or not http(s)."""
    if not origin or origin.strip().lower() == OPAQUE_ORIGIN:
        return None
    try:
        parts = urlsplit(origin.strip())
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in _DEFAULT_PORTS or not parts.hostname:
        return None
    if port == _DEFAULT_PORTS[parts.scheme]:
        port = None
    return parts.hostname.lower().rstrip("."), port


def entry_matches(entry: str, host: str, port: Optional[int]) -> bool:
    """Does one allowed-websites entry cover this host and port?"""
    wildcard = entry.startswith("*.")
    entry_host, entry_port = _split_port(entry[2:] if wildcard else entry)
    if entry_port is not None and entry_port != port:
        return False
    if wildcard:
        return host == entry_host or host.endswith(f".{entry_host}")
    if host == entry_host:
        return True
    # acme.com and www.acme.com are the same site to almost everyone
    if entry_host.startswith("www."):
        return host == entry_host[4:]
    return host == f"www.{entry_host}"


def is_origin_allowed(origin: Optional[str], entries: Iterable[str]) -> bool:
    parsed = parse_origin(origin)
    if parsed is None:
        return False
    host, port = parsed
    return any(entry_matches(entry, host, port) for entry in entries)


def entry_for_origin(origin: str) -> Optional[str]:
    """The entry that allows exactly this origin, for one-click "Allow" in the studio."""
    parsed = parse_origin(origin)
    if parsed is None:
        return None
    host, port = parsed
    try:
        return normalize_domain(f"{host}:{port}" if port else host)
    except DomainError:
        return None
