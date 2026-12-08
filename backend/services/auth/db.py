"""User accounts in MongoDB."""
import os
import re
import threading
import time
import uuid
from collections import OrderedDict
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any, Dict, Optional, Tuple

from pymongo import MongoClient
from pymongo.errors import DuplicateKeyError

from services.auth.models import UserDocument, UserResponse

USER_CACHE_SECONDS = 30   # how long a signed-in user's profile is reused before reading it again
USER_CACHE_SIZE = 1024    # profiles kept; the least recently used goes first


@lru_cache(maxsize=1)
def get_mongo_client() -> MongoClient:
    """Create a cached MongoClient from MONGODB_URI."""
    uri = os.getenv("MONGODB_URI")
    if not uri:
        raise ValueError("MONGODB_URI is not set (backend/.env or the environment)")
    return MongoClient(uri, serverSelectionTimeoutMS=5000)


def ping_database() -> None:
    """Raise a pymongo error unless MongoDB answers within the selection timeout."""
    get_mongo_client().admin.command("ping")


def get_users_collection():
    """Return the MongoDB `users` collection and ensure indexes."""
    db_name = os.getenv("MONGODB_DB_NAME", "paviq_saas")
    db = get_mongo_client()[db_name]
    collection = db["users"]
    collection.create_index("email", unique=True)
    collection.create_index("customer_id", unique=True)
    return collection


def _to_user_response(doc: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not doc:
        return None
    name = doc.get("name") or doc.get("full_name") or ""
    resp = UserResponse(
        id=str(doc.get("_id", doc.get("id", ""))),
        email=doc["email"],
        name=name,
        business_name=doc.get("business_name"),
        business_niche=doc.get("business_niche"),
        country=doc.get("country", ""),
        customer_id=doc["customer_id"],
        is_active=doc.get("is_active", True),
        created_at=doc.get("created_at"),
        updated_at=doc.get("updated_at"),
    )
    return resp.model_dump()


class UserRepository:
    """Data access layer for user accounts backed by MongoDB."""

    def __init__(self, collection: Optional[Any] = None) -> None:
        self._collection = collection
        # Every signed-in request looks its user up. A short-lived LRU cache saves a database
        # round trip on almost all of them; a profile change clears the entry at once.
        self._cache: "OrderedDict[str, Tuple[float, Dict[str, Any]]]" = OrderedDict()
        self._cache_lock = threading.Lock()

    @property
    def collection(self) -> Any:
        if self._collection is None:
            self._collection = get_users_collection()
        return self._collection

    def create_user(
        self,
        email: str,
        hashed_password: str,
        name: str,
        country: str,
        business_name: Optional[str] = None,
        business_niche: Optional[str] = None,
        customer_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        clean_email = email.strip().lower()
        user_id = str(uuid.uuid4())
        resolved_customer = (
            re.sub(r"[^a-zA-Z0-9_-]", "_", customer_id.strip())
            if customer_id and customer_id.strip()
            else f"cust_{user_id[:8]}"
        )
        now = datetime.now(timezone.utc).isoformat()
        user_doc = UserDocument(
            _id=user_id,
            email=clean_email,
            hashed_password=hashed_password,
            name=name.strip(),
            business_name=business_name.strip() if business_name and business_name.strip() else None,
            business_niche=business_niche.strip() if business_niche and business_niche.strip() else None,
            country=country.strip(),
            customer_id=resolved_customer,
            is_active=True,
            created_at=now,
            updated_at=now,
        )
        try:
            self.collection.insert_one(user_doc.model_dump(by_alias=True))
        except DuplicateKeyError as exc:
            raise ValueError(f"User with email '{clean_email}' already exists") from exc
        return _to_user_response(user_doc.model_dump(by_alias=True))  # type: ignore[return-value]

    def get_raw_by_email(self, email: str) -> Optional[Dict[str, Any]]:
        return self.collection.find_one({"email": email.strip().lower()})

    def get_by_id(self, user_id: str) -> Optional[Dict[str, Any]]:
        now = time.monotonic()
        with self._cache_lock:
            hit = self._cache.get(user_id)
            if hit and hit[0] > now:
                self._cache.move_to_end(user_id)
                return dict(hit[1])
        user = _to_user_response(self.collection.find_one({"_id": user_id}))
        if user:
            with self._cache_lock:
                self._cache[user_id] = (now + USER_CACHE_SECONDS, user)
                self._cache.move_to_end(user_id)
                while len(self._cache) > USER_CACHE_SIZE:
                    self._cache.popitem(last=False)
        return dict(user) if user else None

    def update_user(self, user_id: str, updates: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        clean_updates = {
            k: v for k, v in updates.items() if k in {"name", "business_name", "business_niche", "country"}
        }
        clean_updates["updated_at"] = datetime.now(timezone.utc).isoformat()
        self.collection.update_one({"_id": user_id}, {"$set": clean_updates})
        with self._cache_lock:
            self._cache.pop(user_id, None)
        return self.get_by_id(user_id)


_default_user_repo = UserRepository()


def get_user_repository() -> UserRepository:
    """FastAPI dependency returning the UserRepository."""
    return _default_user_repo
