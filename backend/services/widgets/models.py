"""Shapes of a website widget: how it looks, what it may answer from, and what visitors send."""
from __future__ import annotations

from typing import List, Literal, Optional

from pydantic import BaseModel, Field, field_validator

from services.metrics.store import CONVERSATION_ID_PATTERN, MAX_PAGE_CHARS

HEX_COLOR = r"^#[0-9a-fA-F]{6}$"
DEFAULT_ACCENT = "#00d4b1"
DEFAULT_GREETING = "Hi! How can I help you today?"
MAX_SUGGESTIONS = 3


def _clean_suggestions(values: Optional[List[str]]) -> Optional[List[str]]:
    if values is None:
        return None
    cleaned = [str(v).strip() for v in values if str(v).strip()]
    if len(cleaned) > MAX_SUGGESTIONS:
        raise ValueError(f"Add up to {MAX_SUGGESTIONS} suggested questions")
    if any(len(v) > 80 for v in cleaned):
        raise ValueError("Keep each suggested question under 80 characters")
    return cleaned


def _clean_folder(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    parts = [p for p in str(value).replace("\\", "/").strip().split("/") if p.strip()]
    return "/".join(p.strip() for p in parts) or None


class WidgetAppearance(BaseModel):
    title: str = Field(default="Assistant", min_length=1, max_length=60)
    greeting: str = Field(default=DEFAULT_GREETING, max_length=300)
    accent_color: str = Field(default=DEFAULT_ACCENT, pattern=HEX_COLOR)
    position: Literal["right", "left"] = "right"
    theme: Literal["light", "dark", "auto"] = "light"
    show_sources: bool = False
    suggestions: List[str] = Field(default_factory=list)

    @field_validator("title", "greeting", mode="before")
    @classmethod
    def strip_text(cls, v: str) -> str:
        return str(v or "").strip()

    @field_validator("suggestions")
    @classmethod
    def check_suggestions(cls, v: List[str]) -> List[str]:
        return _clean_suggestions(v) or []


class WidgetAppearanceUpdate(BaseModel):
    """Partial update: fields left out keep their saved values."""

    title: Optional[str] = Field(default=None, min_length=1, max_length=60)
    greeting: Optional[str] = Field(default=None, max_length=300)
    accent_color: Optional[str] = Field(default=None, pattern=HEX_COLOR)
    position: Optional[Literal["right", "left"]] = None
    theme: Optional[Literal["light", "dark", "auto"]] = None
    show_sources: Optional[bool] = None
    suggestions: Optional[List[str]] = None

    @field_validator("title", "greeting", mode="before")
    @classmethod
    def strip_text(cls, v: Optional[str]) -> Optional[str]:
        return None if v is None else str(v).strip()

    @field_validator("suggestions")
    @classmethod
    def check_suggestions(cls, v: Optional[List[str]]) -> Optional[List[str]]:
        return _clean_suggestions(v)


class WidgetScope(BaseModel):
    """Which documents the widget answers from. folder_path None means every document."""

    folder_path: Optional[str] = None
    tags: List[str] = Field(default_factory=list)

    @field_validator("folder_path")
    @classmethod
    def clean_folder(cls, v: Optional[str]) -> Optional[str]:
        return _clean_folder(v)

    @field_validator("tags")
    @classmethod
    def clean_tags(cls, v: List[str]) -> List[str]:
        return [t.strip() for t in v if t and t.strip()][:10]


class WidgetScopeUpdate(BaseModel):
    folder_path: Optional[str] = None
    tags: Optional[List[str]] = None

    @field_validator("folder_path")
    @classmethod
    def clean_folder(cls, v: Optional[str]) -> Optional[str]:
        return _clean_folder(v)


class WidgetUpdateRequest(BaseModel):
    """PATCH /api/widget. Send only what changed. allowed_domains replaces the whole list."""

    enabled: Optional[bool] = None
    allowed_domains: Optional[List[str]] = Field(default=None, max_length=50)
    appearance: Optional[WidgetAppearanceUpdate] = None
    scope: Optional[WidgetScopeUpdate] = None


class ChatHistoryItem(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., max_length=4000)


class PublicChatRequest(BaseModel):
    """What the widget sends for each visitor question."""

    message: str = Field(..., min_length=1, max_length=1000)
    history: List[ChatHistoryItem] = Field(default_factory=list, max_length=20)
    # Random, made by the visitor's browser for each conversation: groups its questions
    # in the owner's Metrics tab. Says nothing about who the visitor is.
    conversation_id: Optional[str] = Field(default=None, pattern=CONVERSATION_ID_PATTERN)
    # Random, made by the browser for each question: the visitor rates the answer by it
    message_id: Optional[str] = Field(default=None, pattern=CONVERSATION_ID_PATTERN)
    # The path of the page the visitor is on, like /pricing: the Metrics tab's top pages
    page: Optional[str] = None

    @field_validator("message")
    @classmethod
    def message_not_blank(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Message can't be empty")
        return cleaned

    @field_validator("page", mode="before")
    @classmethod
    def path_only(cls, v: object) -> Optional[str]:
        """Keep only the path: a query string or fragment can hold a visitor's details.

        Anything else becomes None rather than refusing the question over it.
        """
        if not isinstance(v, str):
            return None
        path = v.strip().split("?", 1)[0].split("#", 1)[0]
        if not path.startswith("/") or any(c.isspace() or ord(c) < 32 for c in path):
            return None
        return path[:MAX_PAGE_CHARS]


class WidgetEvent(BaseModel):
    """Something a visitor did that the widget reports for the Metrics tab."""

    type: Literal["open"]  # opened the chat window (page views are counted from config requests)


class WidgetFeedback(BaseModel):
    """A visitor's rating of one answer; a null rating takes it back."""

    conversation_id: str = Field(..., pattern=CONVERSATION_ID_PATTERN)
    message_id: str = Field(..., pattern=CONVERSATION_ID_PATTERN)
    rating: Optional[Literal["up", "down"]] = None
