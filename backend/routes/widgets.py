"""Studio routes for the website widget: allowed websites, appearance, scope and key."""
import os
import secrets
from datetime import datetime
from typing import Any, Dict, List

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import ValidationError

from services.auth.security import get_current_user
from services.widgets import (
    OPAQUE_ORIGIN,
    DomainError,
    WidgetAppearance,
    WidgetRepository,
    WidgetScope,
    WidgetUpdateRequest,
    entry_for_origin,
    get_widget_repository,
    is_origin_allowed,
    normalize_domains,
)

router = APIRouter(prefix="/api/widget", tags=["Website widget"])


def _script_url(request: Request) -> str:
    """Where snippets load widget.js from. Set PAVIQ_WIDGET_SCRIPT_URL once it's on a CDN."""
    configured = os.getenv("PAVIQ_WIDGET_SCRIPT_URL", "").strip()
    return configured or f"{str(request.base_url).rstrip('/')}/static/widget.js"


def _api_base(request: Request) -> str:
    """Where the widget sends questions. Set PAVIQ_PUBLIC_API_URL behind a proxy or CDN."""
    configured = os.getenv("PAVIQ_PUBLIC_API_URL", "").strip().rstrip("/")
    return configured or str(request.base_url).rstrip("/")


def _status(widget: Dict[str, Any]) -> str:
    if not widget.get("enabled", True):
        return "paused"
    if not widget.get("allowed_domains"):
        return "needs_website"
    return "live"


def _loaded_since(widget: Dict[str, Any], at: Any) -> bool:
    """Has the widget loaded on a website at or after this time?"""
    seen_at = (widget.get("last_seen") or {}).get("at")
    try:
        return bool(seen_at and at) and datetime.fromisoformat(seen_at) >= datetime.fromisoformat(at)
    except (TypeError, ValueError):
        return False


def _still_refused(widget: Dict[str, Any], item: Dict[str, Any], allowed: List[str]) -> bool:
    origin = item.get("origin")
    if not origin:
        return False
    if origin == OPAQUE_ORIGIN:
        # A page opened from a file can't be allowed. Once the widget has loaded on a
        # website since, the owner has served the page properly.
        return not _loaded_since(widget, item.get("at"))
    return not is_origin_allowed(origin, allowed)  # once a refused site is added, stop listing it


def _studio_view(widget: Dict[str, Any], request: Request) -> Dict[str, Any]:
    allowed = widget.get("allowed_domains") or []
    blocked = [
        {**item, "suggested_entry": entry_for_origin(item["origin"])}
        for item in widget.get("blocked_origins") or []
        if _still_refused(widget, item, allowed)
    ]
    return {
        "public_key": widget["public_key"],
        "status": _status(widget),
        "enabled": widget.get("enabled", True),
        "allowed_domains": allowed,
        "appearance": WidgetAppearance.model_validate(widget.get("appearance") or {}).model_dump(),
        "scope": WidgetScope.model_validate(widget.get("scope") or {}).model_dump(),
        "last_seen": widget.get("last_seen"),
        "blocked_origins": blocked,
        "script_url": _script_url(request),
        "api_base": _api_base(request),
        "created_at": widget.get("created_at"),
        "updated_at": widget.get("updated_at"),
    }


def _first_error(exc: ValidationError) -> str:
    err = exc.errors(include_url=False)[0]
    field = ".".join(str(p) for p in err.get("loc", ()) if p != "body")
    return f"{field}: {err.get('msg')}" if field else str(err.get("msg"))


@router.get("")
def get_widget(
    request: Request,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: WidgetRepository = Depends(get_widget_repository),
) -> Dict[str, Any]:
    """The customer's widget, created on first visit. A new widget allows no websites yet."""
    widget = repo.get_or_create(current_user["customer_id"], title=current_user.get("business_name"))
    return _studio_view(widget, request)


@router.patch("")
def update_widget(
    body: WidgetUpdateRequest,
    request: Request,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: WidgetRepository = Depends(get_widget_repository),
) -> Dict[str, Any]:
    """Change what was sent. allowed_domains replaces the whole list; appearance and scope merge."""
    customer_id = current_user["customer_id"]
    widget = repo.get_or_create(customer_id, title=current_user.get("business_name"))
    fields: Dict[str, Any] = {}

    if body.enabled is not None:
        fields["enabled"] = body.enabled
    if body.allowed_domains is not None:
        try:
            fields["allowed_domains"] = normalize_domains(
                body.allowed_domains, saved=widget.get("allowed_domains") or []
            )
        except DomainError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    try:
        if body.appearance is not None:
            merged = {**(widget.get("appearance") or {}), **body.appearance.model_dump(exclude_unset=True)}
            fields["appearance"] = WidgetAppearance.model_validate(merged).model_dump()
        if body.scope is not None:
            merged = {**(widget.get("scope") or {}), **body.scope.model_dump(exclude_unset=True)}
            fields["scope"] = WidgetScope.model_validate(merged).model_dump()
            saved = WidgetScope.model_validate(widget.get("scope") or {}).model_dump()
            if fields["scope"] != saved:
                # Widgets drop conversations kept from the old scope: their answers came from
                # documents the widget no longer answers from
                fields["scope_version"] = secrets.token_hex(6)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=_first_error(exc)) from exc

    updated = repo.update(customer_id, fields) if fields else widget
    return _studio_view(updated or widget, request)


@router.post("/rotate-key")
def rotate_widget_key(
    request: Request,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: WidgetRepository = Depends(get_widget_repository),
) -> Dict[str, Any]:
    """Replace the public key. Sites using the old snippet stop working until it's replaced."""
    customer_id = current_user["customer_id"]
    repo.get_or_create(customer_id, title=current_user.get("business_name"))
    return _studio_view(repo.rotate_key(customer_id), request)
