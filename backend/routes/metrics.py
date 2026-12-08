"""Studio routes for the Metrics tab: usage numbers and visitors' conversations."""
from datetime import datetime, timezone, tzinfo
from typing import Annotated, Any, Dict, Literal, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from pydantic import BaseModel, Field

from services.auth.security import get_current_user
from services.metrics import (
    CONVERSATION_RETENTION_DAYS,
    RANGES,
    MetricsRepository,
    build_report,
    get_metrics_repository,
    iso,
    resolve_timezone,
)
from services.metrics.report import MAX_OFFSET_MINUTES, make_window

router = APIRouter(prefix="/api/metrics", tags=["Metrics"])

ConversationId = Annotated[
    str, Path(pattern=r"^[A-Za-z0-9-]{8,64}:[A-Za-z0-9-]{8,64}$", description="A conversation's id")
]
Days = Annotated[int, Query(description="The last 7, 30 or 90 days, today included")]
TimeZone = Annotated[Optional[str], Query(max_length=64, description="IANA time zone, like Asia/Kolkata")]
Offset = Annotated[
    int,
    Query(
        ge=-MAX_OFFSET_MINUTES,
        le=MAX_OFFSET_MINUTES,
        description="Minutes ahead of UTC; used when the server doesn't know the time zone",
    ),
]
NOT_FOUND = f"This conversation was deleted, or is more than {CONVERSATION_RETENTION_DAYS} days old."


class MetricsSettings(BaseModel):
    """The owner's own figures for the Metrics tab's estimates."""

    minutes_per_question: Optional[float] = Field(
        default=None,
        gt=0,
        le=480,
        description="Minutes your team spends answering one question; null removes the time-saved estimate",
    )


def _time_zone(days: int, tz: Optional[str], offset: int) -> Tuple[tzinfo, str]:
    if days not in RANGES:
        raise HTTPException(status_code=422, detail=f"days must be {', '.join(map(str, RANGES[:-1]))} or {RANGES[-1]}")
    return resolve_timezone(tz, offset)


def _summary(doc: Dict[str, Any]) -> Dict[str, Any]:
    labels = doc.get("labels") or {}
    keys = doc.get("keywords") or []
    phrases = [labels.get(k) or k for k in keys if " " in k]
    words = [labels.get(k) or k for k in keys if " " not in k]
    return {
        "id": doc["_id"],
        "origin": doc.get("origin"),
        "page": doc.get("page"),
        "started_at": doc.get("started_at"),
        "last_at": doc.get("last_at"),
        "questions": int(doc.get("questions") or 0),
        "unanswered": int(doc.get("unanswered") or 0),
        "errors": int(doc.get("errors") or 0),
        "helpful": int(doc.get("helpful") or 0),
        "not_helpful": int(doc.get("not_helpful") or 0),
        "person_requests": int(doc.get("person_requests") or 0),
        "tokens": int(doc.get("tokens") or 0),
        "first_question": doc.get("first_question") or "",
        "topics": (phrases + words)[:3],
    }


def _message(item: Dict[str, Any]) -> Dict[str, Any]:
    message = {"role": item.get("role"), "text": item.get("text") or "", "at": item.get("at")}
    if item.get("role") == "assistant":
        matched = int(item.get("matched") or 0)
        message.update(
            matched=matched,
            # Stored since answers are read for "I don't have that information"; older ones by matches
            answered=bool(item.get("answered", matched > 0 and not item.get("error"))),
            error=bool(item.get("error")),
            wait_ms=item.get("wait_ms"),
            tokens=int(item.get("tokens") or 0),
            rating=item.get("rating"),   # "up", "down", or None when the visitor didn't rate it
        )
    else:
        message["asked_for_person"] = bool(item.get("asked_for_person"))
    return message


@router.get("")
def get_metrics(
    days: Days = 7,
    tz: TimeZone = None,
    offset: Offset = 0,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: MetricsRepository = Depends(get_metrics_repository),
) -> Dict[str, Any]:
    """Usage for the Metrics tab, grouped by the owner's local days and hours.

    Visitor numbers (loads, opens, conversations, questions) come only from websites.
    Tokens also include the owner's tests in the Embed preview and the Playground,
    reported separately.
    """
    zone, label = _time_zone(days, tz, offset)
    return build_report(repo, current_user["customer_id"], days, zone, label)


@router.get("/conversations")
def list_conversations(
    days: Days = 7,
    tz: TimeZone = None,
    offset: Offset = 0,
    before: Annotated[Optional[str], Query(max_length=40, description="The `next` value of the previous page")] = None,
    keyword: Annotated[Optional[str], Query(max_length=60, description="A keyword's key, from the metrics")] = None,
    page: Annotated[Optional[str], Query(max_length=400, description="A page, from the metrics' top pages")] = None,
    show: Annotated[
        Literal["all", "unanswered", "not_helpful", "asked_for_person"],
        Query(
            description="Only conversations with a question it couldn't answer, an answer rated not "
            "helpful, or a request to reach a person"
        ),
    ] = "all",
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: MetricsRepository = Depends(get_metrics_repository),
) -> Dict[str, Any]:
    """Visitors' conversations active in the range, newest first, without their messages."""
    zone, _ = _time_zone(days, tz, offset)
    window = make_window(days, zone, datetime.now(timezone.utc))
    cursor = None
    if before:
        try:
            parsed = datetime.fromisoformat(before.replace(" ", "+"))  # a "+" sent unencoded arrives as a space
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="before must be the `next` value of the previous page") from exc
        cursor = iso(parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc))
    docs = repo.list_conversations(
        current_user["customer_id"],
        window.start,
        before=cursor,
        keyword=keyword.strip().lower() if keyword and keyword.strip() else None,
        show=show,
        page=page or None,
        limit=limit + 1,
    )
    items = [_summary(doc) for doc in docs[:limit]]
    return {"items": items, "next": items[-1]["last_at"] if len(docs) > limit else None}


@router.get("/conversations/{conversation_id}")
def get_conversation(
    conversation_id: ConversationId,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: MetricsRepository = Depends(get_metrics_repository),
) -> Dict[str, Any]:
    """One conversation with every question and answer kept."""
    doc = repo.get_conversation(current_user["customer_id"], conversation_id)
    if doc is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return {**_summary(doc), "messages": [_message(m) for m in doc.get("messages") or []]}


@router.delete("/conversations/{conversation_id}", status_code=204)
def delete_conversation(
    conversation_id: ConversationId,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: MetricsRepository = Depends(get_metrics_repository),
) -> Response:
    """Delete a conversation's messages for good. It still counts in the totals."""
    if not repo.delete_conversation(current_user["customer_id"], conversation_id):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return Response(status_code=204)


@router.put("/settings")
def save_metrics_settings(
    body: MetricsSettings,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: MetricsRepository = Depends(get_metrics_repository),
) -> Dict[str, Any]:
    """Save the owner's figures, like the minutes their team spends answering a question."""
    return repo.save_settings(current_user["customer_id"], body.minutes_per_question)
