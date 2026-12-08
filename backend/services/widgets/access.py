"""Who may use a widget: browsers on its allowed websites, and its owner previewing it in the studio."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional

from services.widgets.domains import OPAQUE_ORIGIN, is_origin_allowed, parse_origin


class WidgetAccessError(Exception):
    """A refused request. code is stable for the widget script; message is for people."""

    def __init__(self, status_code: int, code: str, message: str, origin: Optional[str] = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.origin = origin

    def detail(self) -> Dict[str, str]:
        return {"code": self.code, "message": self.message}


@dataclass
class WidgetAccess:
    widget: Dict[str, Any]
    preview: bool          # the owner, testing from Paviq Studio
    origin: Optional[str]  # the website, as scheme://host[:port]; None in preview


def canonical_origin(origin_header: Optional[str]) -> Optional[str]:
    """'https://Shop.Acme.com:443' -> 'https://shop.acme.com'. None for missing or opaque origins."""
    parsed = parse_origin(origin_header)
    if parsed is None:
        return None
    host, port = parsed
    scheme = origin_header.strip().split("://", 1)[0].lower()  # type: ignore[union-attr]
    return f"{scheme}://{host}{f':{port}' if port else ''}"


def check_widget_access(
    widget: Dict[str, Any],
    origin_header: Optional[str],
    preview_customer_id: Optional[str] = None,
) -> WidgetAccess:
    """Decide whether this request may use the widget. Raises WidgetAccessError if not.

    The Origin header is set by the browser and can't be changed by page scripts, so it
    stops other websites from embedding a customer's widget. A non-browser client can
    fake it, which is why public traffic is also rate limited and scoped on the server.
    """
    if preview_customer_id is not None:
        if preview_customer_id != widget.get("customer_id"):
            raise WidgetAccessError(403, "not_owner", "This preview belongs to another workspace.")
        # The owner can preview a paused widget, or one with no websites allowed yet
        return WidgetAccess(widget=widget, preview=True, origin=None)

    if not widget.get("enabled", True):
        raise WidgetAccessError(403, "widget_paused", "This assistant is paused by its owner.")

    origin = canonical_origin(origin_header)
    if origin is None:
        opaque = (origin_header or "").strip().lower() == OPAQUE_ORIGIN
        raise WidgetAccessError(
            403,
            "origin_required",
            "The widget only works on websites (http or https). Pages opened from a file can't use it.",
            # A browser on a page opened from a file: the owner is shown how to fix it.
            # A client that sent no Origin at all isn't a page anyone can fix.
            origin=OPAQUE_ORIGIN if opaque else None,
        )
    if not is_origin_allowed(origin, widget.get("allowed_domains") or []):
        raise WidgetAccessError(
            403,
            "origin_not_allowed",
            f"{origin} isn't on this widget's list of allowed websites.",
            origin=origin,
        )
    return WidgetAccess(widget=widget, preview=False, origin=origin)
