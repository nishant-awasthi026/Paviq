"""Usage metrics in MongoDB: counters per 15 minutes, and visitors' conversations.

usage_slots    One document per customer per 15 minutes that had activity (UTC). Counters
               only, never visitor text. 15 minutes because every time zone's offset is a
               multiple of it, so the studio can group by any local hour exactly.
               Kept 400 days.
conversations  One document per widget conversation: the visitor's questions and the
               answers with the visitor's ratings, the page it started on, topic keywords
               and the questions it couldn't answer. Kept 90 days after its last message;
               the owner can delete one sooner.
metrics_settings  One document per customer: the owner's own figures for estimates, like
               the minutes their team spends answering a question.

Recording never breaks a chat: every write is wrapped, and a failure is only logged.
"""
from __future__ import annotations

import logging
import os
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional
from urllib.parse import urlparse

from pymongo import ASCENDING, DESCENDING
from pymongo.errors import DuplicateKeyError

from services.auth.db import get_mongo_client
from services.metrics.keywords import extract_keywords

logger = logging.getLogger("paviq.metrics")

SLOT_MINUTES = 15
SLOT_RETENTION = timedelta(days=400)
CONVERSATION_RETENTION_DAYS = 90
CONVERSATION_RETENTION = timedelta(days=CONVERSATION_RETENTION_DAYS)
MAX_QUESTIONS_PER_CONVERSATION = 100   # later questions still count, but aren't stored
MAX_QUESTION_CHARS = 1000
MAX_ANSWER_CHARS = 4000
CONVERSATION_ID_PATTERN = r"^[A-Za-z0-9-]{8,64}$"   # also the shape of a question's message id
MAX_PAGE_CHARS = 200
MAX_GAP_CHARS = 200
FAST_ANSWER_MS = 3000   # an answer whose first words come within 3 seconds counts as fast
RATINGS = {"up": "helpful", "down": "not_helpful"}   # a visitor's rating -> its counter
# Conversation filters in the studio -> the conversation counter they need above zero
SHOW_FILTERS = {"unanswered": "unanswered", "not_helpful": "not_helpful", "asked_for_person": "person_requests"}

# Who spent the tokens: website visitors, or the owner testing in the studio
VISITORS = "visitors"
PREVIEW = "preview"         # the Embed tab's preview of the widget
PLAYGROUND = "playground"   # the Playground tab
TOKEN_SOURCES = (VISITORS, PREVIEW, PLAYGROUND)

WIDGET_EVENTS = {"load": "loads", "open": "opens"}   # event type -> counter


def iso(at: datetime) -> str:
    """The one time format stored, so times compare correctly as strings."""
    return at.astimezone(timezone.utc).isoformat(timespec="milliseconds")


def slot_start(at: datetime) -> datetime:
    at = at.astimezone(timezone.utc)
    return at.replace(minute=at.minute - at.minute % SLOT_MINUTES, second=0, microsecond=0)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _db() -> Any:
    return get_mongo_client()[os.getenv("MONGODB_DB_NAME", "paviq_saas")]


def get_slots_collection() -> Any:
    collection = _db()["usage_slots"]
    collection.create_index([("customer_id", ASCENDING), ("slot", ASCENDING)])
    collection.create_index("expires_at", expireAfterSeconds=0)
    return collection


def get_conversations_collection() -> Any:
    collection = _db()["conversations"]
    collection.create_index([("customer_id", ASCENDING), ("last_at", DESCENDING)])
    collection.create_index("expires_at", expireAfterSeconds=0)
    return collection


def get_settings_collection() -> Any:
    return _db()["metrics_settings"]


def page_key(origin: Optional[str], path: Optional[str]) -> Optional[str]:
    """Where a conversation started, like "acme.com/pricing": the website's host and the page's path."""
    if not path:
        return None
    host = urlparse(origin).netloc if origin else ""
    return f"{host}{path}"


def token_counts(usage: Any) -> Dict[str, int]:
    """prompt/completion token counts from a model's usage report (zero when there is none)."""
    usage = usage if isinstance(usage, dict) else {}

    def _count(name: str) -> int:
        try:
            return max(0, int(usage.get(name) or 0))
        except (TypeError, ValueError):
            return 0

    return {"prompt": _count("prompt_tokens"), "completion": _count("completion_tokens")}


@dataclass
class VisitorTurn:
    """One question a website visitor asked, and how it was answered."""

    customer_id: str
    widget_id: str
    conversation_id: Optional[str]   # random, from the visitor's browser; None from old widgets
    origin: Optional[str]            # the website, like https://acme.com
    question: str
    answer: str
    matched: int                     # passages found in the widget's documents
    usage: Optional[Dict[str, Any]]
    wait_ms: Optional[int]           # until the first words appeared
    error: bool
    declined: bool = False           # the answer said it didn't have the information
    at: Optional[datetime] = None
    message_id: Optional[str] = None  # random, from the visitor's browser: lets the visitor rate the answer
    page: Optional[str] = None       # the page's path, like /pricing
    asked_for_person: bool = False   # the visitor asked to reach a person

    @property
    def answered(self) -> bool:
        """Answered from the documents: passages were found, and the answer used them."""
        return not self.error and self.matched > 0 and not self.declined


class MetricsRepository:
    """Data access for usage metrics and visitors' conversations."""

    def __init__(
        self, slots: Optional[Any] = None, conversations: Optional[Any] = None, settings: Optional[Any] = None
    ) -> None:
        self._slots = slots
        self._conversations = conversations
        self._settings = settings

    @property
    def slots(self) -> Any:
        if self._slots is None:
            self._slots = get_slots_collection()
        return self._slots

    @property
    def conversations(self) -> Any:
        if self._conversations is None:
            self._conversations = get_conversations_collection()
        return self._conversations

    @property
    def settings(self) -> Any:
        if self._settings is None:
            self._settings = get_settings_collection()
        return self._settings

    # ---- Recording ------------------------------------------------------------------
    def count(self, customer_id: str, counters: Dict[str, int], at: Optional[datetime] = None) -> None:
        """Add to the counters of the 15 minutes that contain `at` (default: now)."""
        counters = {k: v for k, v in counters.items() if v}
        if not counters:
            return
        start = slot_start(at or _now())
        self.slots.update_one(
            {"_id": f"{customer_id}|{iso(start)}"},
            {
                "$setOnInsert": {
                    "customer_id": customer_id,
                    "slot": iso(start),
                    "expires_at": start + SLOT_RETENTION,
                },
                "$inc": counters,
            },
            upsert=True,
        )

    def record_widget_event(self, widget: Dict[str, Any], kind: str) -> None:
        """The widget loaded on a page ("load") or a visitor opened the chat ("open")."""
        try:
            self.count(widget["customer_id"], {WIDGET_EVENTS[kind]: 1})
        except Exception:
            logger.warning("Couldn't record a widget %s for %s", kind, widget.get("customer_id"), exc_info=True)

    def record_tokens(self, customer_id: str, source: str, usage: Any, at: Optional[datetime] = None) -> None:
        """Tokens spent by the owner's own tests (the preview and the Playground)."""
        tokens = token_counts(usage)
        try:
            self.count(
                customer_id,
                {f"tokens.{source}.prompt": tokens["prompt"], f"tokens.{source}.completion": tokens["completion"]},
                at,
            )
        except Exception:
            logger.warning("Couldn't record token usage for %s", customer_id, exc_info=True)

    def record_visitor_turn(self, turn: VisitorTurn) -> None:
        """Count one visitor question, and add it with its answer to the conversation."""
        at = turn.at or _now()
        at = at.replace(microsecond=at.microsecond // 1000 * 1000)  # as precise as the stored times
        tokens = token_counts(turn.usage)
        try:
            started = self._add_to_conversation(turn, at, tokens)
        except Exception:
            logger.warning("Couldn't store a conversation for %s", turn.customer_id, exc_info=True)
            started = False
        answered = turn.answered
        counters = {
            "questions": 1,
            "conversations": 1 if started else 0,
            "answered": 1 if answered else 0,
            "unanswered": 1 if not turn.error and not answered else 0,
            "errors": 1 if turn.error else 0,
            "tokens.visitors.prompt": tokens["prompt"],
            "tokens.visitors.completion": tokens["completion"],
            "person_requests": 1 if turn.asked_for_person else 0,
            # Answers the visitor could rate: the widget sends a message id with each question
            # (older copies of the widget and other API callers don't, so theirs get no thumbs)
            "rateable": 1 if turn.message_id and not turn.error else 0,
        }
        if turn.wait_ms is not None and not turn.error:
            counters["wait_ms"] = max(0, int(turn.wait_ms))
            counters["waits"] = 1
            # Both counted (and named apart from any earlier counter), so answers timed before
            # this existed stay out of the share that started fast
            counters["started_fast" if turn.wait_ms <= FAST_ANSWER_MS else "started_slow"] = 1
        try:
            self.count(turn.customer_id, counters, at)
        except Exception:
            logger.warning("Couldn't record a visitor question for %s", turn.customer_id, exc_info=True)

    def _add_to_conversation(self, turn: VisitorTurn, at: datetime, tokens: Dict[str, int]) -> bool:
        """Append the question and answer. True when this question started the conversation."""
        conversation_id = turn.conversation_id or uuid.uuid4().hex  # old widgets: one per question
        keywords = extract_keywords(turn.question)
        answered = turn.answered
        unanswered = not answered and not turn.error
        question = {
            "role": "user",
            "text": turn.question[:MAX_QUESTION_CHARS],
            "at": iso(at),
            "asked_for_person": turn.asked_for_person,
        }
        answer = {
            "role": "assistant",
            "text": turn.answer[:MAX_ANSWER_CHARS],
            "at": iso(at),
            "id": turn.message_id,
            "matched": turn.matched,
            "answered": answered,
            "error": turn.error,
            "wait_ms": turn.wait_ms,
            "tokens": tokens["prompt"] + tokens["completion"],
            "rating": None,
        }
        push: Dict[str, Any] = {"messages": {"$each": [question, answer]}}
        if unanswered:
            push["gaps"] = turn.question[:MAX_GAP_CHARS]  # what the documents should cover
        update: Dict[str, Any] = {
            "$setOnInsert": {
                "customer_id": turn.customer_id,
                "widget_id": turn.widget_id,
                "origin": turn.origin,
                "page": page_key(turn.origin, turn.page),
                "started_at": iso(at),
                "first_question": turn.question[:200],
            },
            "$set": {"last_at": iso(at), "expires_at": at + CONVERSATION_RETENTION},
            "$push": push,
            "$inc": {
                "questions": 1,
                "unanswered": 1 if unanswered else 0,
                "errors": 1 if turn.error else 0,
                "tokens": tokens["prompt"] + tokens["completion"],
                "person_requests": 1 if turn.asked_for_person else 0,
                "helpful": 0,
                "not_helpful": 0,
            },
        }
        if keywords:
            update["$addToSet"] = {"keywords": {"$each": [key for key, _ in keywords]}}
            update["$set"].update({f"labels.{key}": label for key, label in keywords})
        try:
            result = self.conversations.update_one(
                # A full conversation doesn't match, so the upsert collides with it: see below
                {"_id": f"{turn.widget_id}:{conversation_id}", "questions": {"$lt": MAX_QUESTIONS_PER_CONVERSATION}},
                update,
                upsert=True,
            )
        except DuplicateKeyError:
            return False  # already holds the most questions kept; still counted in the totals
        return result.upserted_id is not None

    def record_rating(
        self, widget: Dict[str, Any], conversation_id: str, message_id: str, rating: Optional[str]
    ) -> bool:
        """A visitor rated an answer helpful ("up") or not ("down"), or took the rating back (None).

        Counted in the 15 minutes of the answer, so changing a rating moves it, never doubles it.
        """
        try:
            return self._rate(widget["customer_id"], f"{widget['_id']}:{conversation_id}", message_id, rating)
        except Exception:
            logger.warning("Couldn't record a rating for %s", widget.get("customer_id"), exc_info=True)
            return False

    def _rate(self, customer_id: str, key: str, message_id: str, rating: Optional[str]) -> bool:
        for _ in range(3):  # another rating of the same answer may land in between: read again
            doc = self.conversations.find_one({"_id": key, "customer_id": customer_id}, {"messages": 1})
            messages = (doc or {}).get("messages") or []
            index = next(
                (i for i, m in enumerate(messages) if m.get("role") == "assistant" and m.get("id") == message_id),
                None,
            )
            if index is None or messages[index].get("error"):
                return False  # unknown answer, or one that failed: nothing to rate
            old = messages[index].get("rating")
            if old == rating:
                return True
            change = {"helpful": 0, "not_helpful": 0}
            if old in RATINGS:
                change[RATINGS[old]] -= 1
            if rating in RATINGS:
                change[RATINGS[rating]] += 1
            result = self.conversations.update_one(
                {"_id": key, f"messages.{index}.id": message_id, f"messages.{index}.rating": old},
                {"$set": {f"messages.{index}.rating": rating}, "$inc": change},
            )
            if result.matched_count:
                self.count(customer_id, change, datetime.fromisoformat(messages[index]["at"]))
                return True
        return False

    # ---- The owner's figures ----------------------------------------------------------
    def get_settings(self, customer_id: str) -> Dict[str, Any]:
        doc = self.settings.find_one({"_id": customer_id}) or {}
        return {"minutes_per_question": doc.get("minutes_per_question")}

    def save_settings(self, customer_id: str, minutes_per_question: Optional[float]) -> Dict[str, Any]:
        self.settings.update_one(
            {"_id": customer_id},
            {"$set": {"minutes_per_question": minutes_per_question, "updated_at": iso(_now())}},
            upsert=True,
        )
        return self.get_settings(customer_id)

    # ---- Reading --------------------------------------------------------------------
    def slots_between(self, customer_id: str, start: datetime, end: datetime) -> List[Dict[str, Any]]:
        return list(
            self.slots.find({"customer_id": customer_id, "slot": {"$gte": iso(slot_start(start)), "$lt": iso(end)}})
        )

    def conversation_insights(self, customer_id: str, since: datetime, limit: int) -> List[Dict[str, Any]]:
        """Topics, starting page and unanswered questions of the latest conversations active since `since`."""
        cursor = self.conversations.find(
            {"customer_id": customer_id, "last_at": {"$gte": iso(since)}},
            {"keywords": 1, "labels": 1, "page": 1, "gaps": 1},
        )
        return list(cursor.sort("last_at", DESCENDING).limit(limit))

    def list_conversations(
        self,
        customer_id: str,
        since: datetime,
        before: Optional[str] = None,
        keyword: Optional[str] = None,
        show: str = "all",
        page: Optional[str] = None,
        limit: int = 20,
    ) -> List[Dict[str, Any]]:
        """Newest first, without the messages. `before` is the last_at of the previous page's end.

        show: "all", or only conversations with a question it couldn't answer ("unanswered"),
        an answer rated not helpful ("not_helpful") or a request for a person ("asked_for_person").
        """
        last_at: Dict[str, str] = {"$gte": iso(since)}
        if before:
            last_at["$lt"] = before
        query: Dict[str, Any] = {"customer_id": customer_id, "last_at": last_at}
        if keyword:
            query["keywords"] = keyword
        if page:
            query["page"] = page
        if show in SHOW_FILTERS:
            query[SHOW_FILTERS[show]] = {"$gt": 0}
        cursor = self.conversations.find(query, {"messages": 0})
        return list(cursor.sort("last_at", DESCENDING).limit(limit))

    def get_conversation(self, customer_id: str, conversation_id: str) -> Optional[Dict[str, Any]]:
        return self.conversations.find_one({"_id": conversation_id, "customer_id": customer_id})

    def delete_conversation(self, customer_id: str, conversation_id: str) -> bool:
        result = self.conversations.delete_one({"_id": conversation_id, "customer_id": customer_id})
        return bool(result.deleted_count)


def sum_counters(docs: Iterable[Dict[str, Any]]) -> Dict[str, Any]:
    """Add up slot documents into flat totals: loads, ..., tokens_visitors, tokens_preview, ..."""
    totals: Dict[str, int] = {}
    for doc in docs:
        for name, value in flatten_counters(doc).items():
            totals[name] = totals.get(name, 0) + value
    return totals


COUNTERS = (
    "loads", "opens", "conversations", "questions", "answered", "unanswered", "errors",
    "wait_ms", "waits", "started_fast", "started_slow", "rateable", "helpful", "not_helpful", "person_requests",
)


def flatten_counters(doc: Dict[str, Any]) -> Dict[str, int]:
    flat = {name: int(doc.get(name) or 0) for name in COUNTERS}
    tokens = doc.get("tokens") or {}
    for source in TOKEN_SOURCES:
        counts = tokens.get(source) or {}
        flat[f"tokens_{source}"] = int(counts.get("prompt") or 0) + int(counts.get("completion") or 0)
    return flat


_default_metrics_repo = MetricsRepository()


def get_metrics_repository() -> MetricsRepository:
    """FastAPI dependency returning the MetricsRepository."""
    return _default_metrics_repo
