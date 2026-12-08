"""Public routes the website widget calls from visitors' browsers.

There is no login here. A request is allowed when it comes from a website on the
widget's allowed list, or from the widget's owner previewing it in Paviq Studio.
"""
import logging
import time
from typing import Annotated, Any, Dict, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Path, Request, Response
from fastapi.responses import StreamingResponse

from routes import get_kb_manager
from services.auth.db import UserRepository, get_user_repository
from services.auth.security import decode_access_token
from services.knowledge_base.manager import KnowledgeBaseManager
from services.metrics import (
    PREVIEW,
    MetricsRepository,
    VisitorTurn,
    answer_declined,
    asked_for_person,
    get_metrics_repository,
)
from services.rag.chat import SSE_HEADERS, TurnOutcome, prepare_chat_turn, stream_chat_turn
from services.widgets import (
    PUBLIC_KEY_PATTERN,
    PublicChatRequest,
    RateLimiter,
    WidgetAccess,
    WidgetAccessError,
    WidgetAppearance,
    WidgetEvent,
    WidgetFeedback,
    WidgetRepository,
    WidgetScope,
    chat_limits,
    check_widget_access,
    get_widget_rate_limiter,
    get_widget_repository,
)
from services.widgets.rate_limit import WINDOW_SECONDS

logger = logging.getLogger("paviq.widget")
router = APIRouter(prefix="/api/public/v1", tags=["Public widget"])

EVENTS_PER_VISITOR = 30    # per minute, chat opens and answer ratings together
EVENTS_PER_SITE = 1200

PublicKey = Annotated[
    str, Path(pattern=PUBLIC_KEY_PATTERN, description="The widget's public key (pvq_live_…)")
]


def _preview_customer_id(request: Request, user_repo: UserRepository) -> Optional[str]:
    """The studio preview sends the owner's login token. Websites never send one."""
    header = request.headers.get("authorization")
    if not header:
        return None
    expired = HTTPException(
        status_code=401,
        detail={"code": "preview_expired", "message": "Sign in to Paviq Studio again to use the preview."},
    )
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise expired
    try:
        payload = decode_access_token(token.strip())
    except HTTPException as exc:
        raise expired from exc
    user = user_repo.get_by_id(str(payload.get("sub") or ""))
    if not user or not user.get("is_active", True):
        raise expired
    return user["customer_id"]


def _authorize(
    public_key: str,
    request: Request,
    repo: WidgetRepository,
    user_repo: UserRepository,
) -> WidgetAccess:
    widget = repo.get_by_public_key(public_key)
    if widget is None:
        raise HTTPException(
            status_code=404,
            detail={
                "code": "unknown_widget",
                "message": "No widget has this key. Copy the snippet again from Paviq Studio → Embed.",
            },
        )
    try:
        return check_widget_access(
            widget, request.headers.get("origin"), _preview_customer_id(request, user_repo)
        )
    except WidgetAccessError as exc:
        if exc.code in ("origin_not_allowed", "origin_required") and exc.origin:
            # The studio offers to allow a refused website, or explains how to serve a file page
            repo.record_blocked(widget, exc.origin)
        raise HTTPException(status_code=exc.status_code, detail=exc.detail()) from exc


def _client_ip(request: Request) -> str:
    # Behind a proxy, run uvicorn with --proxy-headers so this is the visitor, not the proxy
    return request.client.host if request.client else "unknown"


def _elapsed_ms(start: float, at: Optional[float]) -> Optional[int]:
    return round((at - start) * 1000) if at is not None else None


def _limit_events(limiter: RateLimiter, widget: Dict[str, Any], request: Request) -> None:
    """Chat opens and ratings share one budget per visitor and per website."""
    retry_after = limiter.hit([
        (f"event:{widget['_id']}:{_client_ip(request)}", EVENTS_PER_VISITOR, WINDOW_SECONDS),
        (f"event-site:{widget['_id']}", EVENTS_PER_SITE, WINDOW_SECONDS),
    ])
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail={"code": "rate_limited", "message": "Too many events. Please wait a moment."},
            headers={"Retry-After": str(retry_after)},
        )


@router.get("/widgets/{public_key}/config")
def get_widget_config(
    public_key: PublicKey,
    request: Request,
    background_tasks: BackgroundTasks,
    repo: WidgetRepository = Depends(get_widget_repository),
    user_repo: UserRepository = Depends(get_user_repository),
    metrics: MetricsRepository = Depends(get_metrics_repository),
) -> Dict[str, Any]:
    """How the widget looks. Called once per page view; contains nothing private."""
    access = _authorize(public_key, request, repo, user_repo)
    if not access.preview and access.origin:
        repo.record_seen(access.widget, access.origin)  # lets the studio confirm the install
        # One page view with the widget, counted after the response so it costs visitors nothing
        background_tasks.add_task(metrics.record_widget_event, access.widget, "load")
    appearance = WidgetAppearance.model_validate(access.widget.get("appearance") or {})
    return {
        **appearance.model_dump(),
        "preview": access.preview,
        # Changes when the owner changes which documents the widget answers from, so a
        # conversation kept in the visitor's browser from before is started afresh.
        # A random tag: it says nothing about the folder or tags themselves.
        "scope_version": access.widget.get("scope_version") or "",
    }


@router.post("/widgets/{public_key}/events", status_code=204)
def record_widget_event(
    public_key: PublicKey,
    body: WidgetEvent,
    request: Request,
    background_tasks: BackgroundTasks,
    repo: WidgetRepository = Depends(get_widget_repository),
    user_repo: UserRepository = Depends(get_user_repository),
    limiter: RateLimiter = Depends(get_widget_rate_limiter),
    metrics: MetricsRepository = Depends(get_metrics_repository),
) -> Response:
    """Count something a visitor did, for the owner's Metrics tab: {"type": "open"}.

    The owner's own preview in the studio isn't counted.
    """
    access = _authorize(public_key, request, repo, user_repo)
    if access.preview:
        return Response(status_code=204)
    _limit_events(limiter, access.widget, request)
    background_tasks.add_task(metrics.record_widget_event, access.widget, body.type)
    return Response(status_code=204)


@router.post("/widgets/{public_key}/feedback", status_code=204)
def rate_answer(
    public_key: PublicKey,
    body: WidgetFeedback,
    request: Request,
    background_tasks: BackgroundTasks,
    repo: WidgetRepository = Depends(get_widget_repository),
    user_repo: UserRepository = Depends(get_user_repository),
    limiter: RateLimiter = Depends(get_widget_rate_limiter),
    metrics: MetricsRepository = Depends(get_metrics_repository),
) -> Response:
    """A visitor rated an answer: {"conversation_id", "message_id", "rating": "up" | "down" | null}.

    message_id is the one the widget sent with the question. Ratings from the owner's
    preview aren't kept, and a rating of an unknown answer is ignored.
    """
    access = _authorize(public_key, request, repo, user_repo)
    if access.preview:
        return Response(status_code=204)
    _limit_events(limiter, access.widget, request)
    background_tasks.add_task(
        metrics.record_rating, access.widget, body.conversation_id, body.message_id, body.rating
    )
    return Response(status_code=204)


@router.post("/widgets/{public_key}/chat")
def chat_with_widget(
    public_key: PublicKey,
    body: PublicChatRequest,
    request: Request,
    repo: WidgetRepository = Depends(get_widget_repository),
    user_repo: UserRepository = Depends(get_user_repository),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
    limiter: RateLimiter = Depends(get_widget_rate_limiter),
    metrics: MetricsRepository = Depends(get_metrics_repository),
) -> StreamingResponse:
    """Answer a visitor's question as Server-Sent Events.

    - `data: {"delta": "<text>"}` — part of the answer
    - `data: {"done": true, "sources": [{"title": "..."}]}` — sources only if the widget shows them
    - `data: {"error": "<message>"}` — the answer failed part-way
    - `data: [DONE]` — end of stream

    Answers come only from the documents in the widget's scope. Visitors never receive
    the system prompt, the retrieved passages or anything about other documents.

    Each question is recorded for the owner's Metrics tab once its answer ends: in the
    visitor's conversation (by conversation_id) and in the usage counts. Questions from
    the owner's preview count only toward tokens.
    """
    started = time.monotonic()
    access = _authorize(public_key, request, repo, user_repo)
    widget = access.widget

    per_visitor, per_site = chat_limits()
    retry_after = limiter.hit([
        (f"visitor:{widget['_id']}:{_client_ip(request)}", per_visitor, WINDOW_SECONDS),
        (f"site:{widget['_id']}", per_site, WINDOW_SECONDS),
    ])
    if retry_after is not None:
        raise HTTPException(
            status_code=429,
            detail={"code": "rate_limited", "message": "Too many messages. Please wait a moment and try again."},
            headers={"Retry-After": str(retry_after)},
        )

    # Scope comes from the saved widget, never from the request
    scope = WidgetScope.model_validate(widget.get("scope") or {})
    appearance = WidgetAppearance.model_validate(widget.get("appearance") or {})
    try:
        turn = prepare_chat_turn(
            manager,
            widget["customer_id"],
            body.message,
            history=body.history,
            public=True,  # the system prompt says nothing about documents outside the scope
            folder_path=scope.folder_path,
            tags=scope.tags or None,
        )
    except ValueError as exc:
        logger.warning("Widget retrieval failed for %s: %s", widget["customer_id"], exc)
        raise HTTPException(
            status_code=400,
            detail={"code": "cannot_answer", "message": "This question couldn't be answered right now."},
        ) from exc

    def record(outcome: TurnOutcome) -> None:
        if access.preview:
            metrics.record_tokens(widget["customer_id"], PREVIEW, outcome.usage)
            return
        metrics.record_visitor_turn(
            VisitorTurn(
                customer_id=widget["customer_id"],
                widget_id=widget["_id"],
                conversation_id=body.conversation_id,
                origin=access.origin,
                question=body.message,
                answer=outcome.answer,
                matched=len(turn.sources),
                usage=outcome.usage,
                wait_ms=_elapsed_ms(started, outcome.first_text_at),
                error=outcome.error,
                declined=answer_declined(outcome.answer),
                message_id=body.message_id,
                page=body.page,
                asked_for_person=asked_for_person(body.message),
            )
        )

    return StreamingResponse(
        stream_chat_turn(
            manager, turn, public=True, include_sources=appearance.show_sources, on_finish=record
        ),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )
