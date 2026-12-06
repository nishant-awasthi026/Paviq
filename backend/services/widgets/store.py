"""Website widgets in MongoDB: one per customer for now, looked up by its public key."""
from __future__ import annotations

import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from pymongo.errors import DuplicateKeyError

from services.auth.db import get_mongo_client
from services.widgets.models import WidgetAppearance, WidgetScope

KEY_PREFIX = "pvq_live_"
PUBLIC_KEY_PATTERN = r"^pvq_live_[A-Za-z0-9]{8,64}$"
SEEN_WRITE_INTERVAL = timedelta(minutes=5)  # page views don't each cost a database write
MAX_BLOCKED_ORIGINS = 5


def new_public_key() -> str:
    """A publishable key: it sits in the customer's page source, so it is an ID, not a secret."""
    return f"{KEY_PREFIX}{secrets.token_hex(12)}"


def get_widgets_collection() -> Any:
    db_name = os.getenv("MONGODB_DB_NAME", "paviq_saas")
    collection = get_mongo_client()[db_name]["widgets"]
    collection.create_index("customer_id", unique=True)
    collection.create_index("public_key", unique=True)
    return collection


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_time(value: Any) -> Optional[datetime]:
    try:
        return datetime.fromisoformat(str(value))
    except (TypeError, ValueError):
        return None


def _recent(value: Any) -> bool:
    at = _parse_time(value)
    return at is not None and _now() - at < SEEN_WRITE_INTERVAL


class WidgetRepository:
    """Data access for website widgets."""

    def __init__(self, collection: Optional[Any] = None) -> None:
        self._collection = collection

    @property
    def collection(self) -> Any:
        if self._collection is None:
            self._collection = get_widgets_collection()
        return self._collection

    def get_by_customer(self, customer_id: str) -> Optional[Dict[str, Any]]:
        return self.collection.find_one({"customer_id": customer_id})

    def get_by_public_key(self, public_key: str) -> Optional[Dict[str, Any]]:
        return self.collection.find_one({"public_key": public_key})

    def get_or_create(self, customer_id: str, title: Optional[str] = None) -> Dict[str, Any]:
        """The customer's widget, created with safe defaults on first use.

        A new widget allows no websites, so it works nowhere until the customer adds one.
        """
        existing = self.get_by_customer(customer_id)
        if existing:
            return existing
        now = _now().isoformat()
        doc: Dict[str, Any] = {
            "_id": str(uuid.uuid4()),
            "customer_id": customer_id,
            "public_key": new_public_key(),
            "enabled": True,
            "allowed_domains": [],
            "appearance": WidgetAppearance(title=(title or "Assistant").strip()[:60] or "Assistant").model_dump(),
            "scope": WidgetScope().model_dump(),
            "last_seen": None,
            "blocked_origins": [],
            "created_at": now,
            "updated_at": now,
        }
        try:
            self.collection.insert_one(doc)
        except DuplicateKeyError:
            # Two requests raced to create it (say, two studio tabs): use the one that won
            existing = self.get_by_customer(customer_id)
            if existing:
                return existing
            raise
        return doc

    def update(self, customer_id: str, fields: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        self.collection.update_one(
            {"customer_id": customer_id},
            {"$set": {**fields, "updated_at": _now().isoformat()}},
        )
        return self.get_by_customer(customer_id)

    def rotate_key(self, customer_id: str) -> Optional[Dict[str, Any]]:
        """Issue a new key. Every site using the old snippet stops working at once."""
        return self.update(
            customer_id,
            {"public_key": new_public_key(), "last_seen": None, "blocked_origins": []},
        )

    def record_seen(self, widget: Dict[str, Any], origin: str) -> None:
        """Remember the site the widget last loaded on, so the studio can confirm the install."""
        last = widget.get("last_seen") or {}
        if last.get("origin") == origin and _recent(last.get("at")):
            return
        self.collection.update_one(
            {"_id": widget["_id"]},
            {"$set": {"last_seen": {"origin": origin, "at": _now().isoformat()}}},
        )

    def record_blocked(self, widget: Dict[str, Any], origin: str) -> None:
        """Keep the last few sites that were refused, so the studio can offer to allow them."""
        blocked = list(widget.get("blocked_origins") or [])
        prior = next((b for b in blocked if b.get("origin") == origin), None)
        if prior and _recent(prior.get("at")):
            return
        blocked = [b for b in blocked if b.get("origin") != origin]
        blocked.insert(0, {"origin": origin, "at": _now().isoformat()})
        self.collection.update_one(
            {"_id": widget["_id"]},
            {"$set": {"blocked_origins": blocked[:MAX_BLOCKED_ORIGINS]}},
        )


_default_widget_repo = WidgetRepository()


def get_widget_repository() -> WidgetRepository:
    """FastAPI dependency returning the WidgetRepository."""
    return _default_widget_repo
