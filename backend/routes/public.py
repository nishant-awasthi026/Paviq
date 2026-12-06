"""Public routes the website widget calls from visitors' browsers.

There is no login here. A request is allowed when it comes from a website on the
widget's allowed list, or from the widget's owner previewing it in Paviq Studio.
"""
import logging
from typing import Annotated, Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from fastapi.responses import StreamingResponse

from routes import get_kb_manager
from services.auth.db import UserRepository, get_user_repository
from services.auth.security import decode_access_token
from services.knowledge_base.manager import KnowledgeBaseManager
from services.rag.chat import SSE_HEADERS, prepare_chat_turn, stream_chat_turn
from services.widgets import (
    PUBLIC_KEY_PATTERN,
    PublicChatRequest,
    RateLimiter,
    WidgetAccess,
    WidgetAccessError,
    WidgetAppearance,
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
        if exc.code == "origin_not_allowed" and exc.origin:
            repo.record_blocked(widget, exc.origin)  # the studio offers to allow it
        raise HTTPException(status_code=exc.status_code, detail=exc.detail()) from exc


def _client_ip(request: Request) -> str:
    # Behind a proxy, run uvicorn with --proxy-headers so this is the visitor, not the proxy
    return request.client.host if request.client else "unknown"


@router.get("/widgets/{public_key}/config")
def get_widget_config(
    public_key: PublicKey,
    request: Request,
    repo: WidgetRepository = Depends(get_widget_repository),
    user_repo: UserRepository = Depends(get_user_repository),
) -> Dict[str, Any]:
    """How the widget looks. Called once per page view; contains nothing private."""
    access = _authorize(public_key, request, repo, user_repo)
    if not access.preview and access.origin:
        repo.record_seen(access.widget, access.origin)  # lets the studio confirm the install
    appearance = WidgetAppearance.model_validate(access.widget.get("appearance") or {})
    return {**appearance.model_dump(), "preview": access.preview}


@router.post("/widgets/{public_key}/chat")
def chat_with_widget(
    public_key: PublicKey,
    body: PublicChatRequest,
    request: Request,
    repo: WidgetRepository = Depends(get_widget_repository),
    user_repo: UserRepository = Depends(get_user_repository),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
    limiter: RateLimiter = Depends(get_widget_rate_limiter),
) -> StreamingResponse:
    """Answer a visitor's question as Server-Sent Events.

    - `data: {"delta": "<text>"}` — part of the answer
    - `data: {"done": true, "sources": [{"title": "..."}]}` — sources only if the widget shows them
    - `data: {"error": "<message>"}` — the answer failed part-way
    - `data: [DONE]` — end of stream

    Answers come only from the documents in the widget's scope. Visitors never receive
    the system prompt, the retrieved passages or anything about other documents.
    """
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
            folder_path=scope.folder_path,
            tags=scope.tags or None,
        )
    except ValueError as exc:
        logger.warning("Widget retrieval failed for %s: %s", widget["customer_id"], exc)
        raise HTTPException(
            status_code=400,
            detail={"code": "cannot_answer", "message": "This question couldn't be answered right now."},
        ) from exc

    return StreamingResponse(
        stream_chat_turn(manager, turn, public=True, include_sources=appearance.show_sources),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )
