"""One chat turn, shared by the studio Playground and the website widget.

Both entry points call these functions, so the Playground and the widget use
the same retrieval settings and model. The widget's system prompt is different:
it never describes the knowledge base (see build_public_system_prompt). The
preview in the studio's Embed tab shows exactly what visitors get.

    turn = prepare_chat_turn(manager, customer_id, "Do you ship to Canada?")
    events = stream_chat_turn(manager, turn)            # Server-Sent Events

stream_chat_turn takes an on_finish callback that receives a TurnOutcome (the answer,
token usage, timings) once the stream ends; the routes use it to record usage metrics.
"""
from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence

from services.rag.system_prompt import build_public_system_prompt

logger = logging.getLogger("paviq.chat")

MAX_HISTORY_MESSAGES = 6     # earlier messages sent to the model with each question
MAX_HISTORY_CHARS = 1500     # per earlier message: long answers are cut, not dropped
FOLLOW_UP_MAX_CHARS = 80     # questions this short are searched together with the previous one
MAX_PUBLIC_SOURCES = 5

PUBLIC_ERROR_MESSAGE = "Sorry, something went wrong while answering. Please try again."
SSE_DONE = "data: [DONE]\n\n"
SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",  # stop nginx from buffering the stream
}


def sse(payload: Dict[str, Any]) -> str:
    """Format one Server-Sent Event."""
    return f"data: {json.dumps(payload)}\n\n"


@dataclass
class ChatTurn:
    """Everything needed to answer one question: config, prompt, retrieved context, messages."""

    customer_id: str
    message: str
    config: Any  # RAGConfig
    system_prompt: str
    retrieval: Dict[str, Any]
    messages: List[Dict[str, str]]

    @property
    def context(self) -> str:
        return self.retrieval.get("context") or ""

    @property
    def sources(self) -> List[Dict[str, Any]]:
        return list(self.retrieval.get("results") or [])


def clean_history(history: Optional[Sequence[Any]]) -> List[Dict[str, str]]:
    """Keep the last few user/assistant messages, trimmed, in the shape the LLM expects."""
    cleaned: List[Dict[str, str]] = []
    for item in history or []:
        role = item.get("role") if isinstance(item, dict) else getattr(item, "role", None)
        content = item.get("content") if isinstance(item, dict) else getattr(item, "content", None)
        text = str(content or "").strip()
        if role in ("user", "assistant") and text:
            cleaned.append({"role": role, "content": text[:MAX_HISTORY_CHARS]})
    return cleaned[-MAX_HISTORY_MESSAGES:]


def retrieval_query(message: str, history: Sequence[Dict[str, str]]) -> str:
    """Search short follow-ups ("and on weekends?") together with the previous question.

    On its own, a follow-up rarely matches any passage; with the question it follows,
    it finds the same documents the conversation is about.
    """
    if len(message) > FOLLOW_UP_MAX_CHARS:
        return message
    previous = next((m["content"] for m in reversed(history) if m["role"] == "user"), None)
    return f"{previous}\n{message}" if previous else message


def prepare_chat_turn(
    manager: Any,
    customer_id: str,
    message: str,
    history: Optional[Sequence[Any]] = None,
    public: bool = False,
    folder_path: Optional[str] = None,
    tags: Optional[Sequence[str]] = None,
) -> ChatTurn:
    """Retrieve context and build the LLM messages for one question.

    public: a website visitor is asking. The model then gets a system prompt that says
    nothing about the knowledge base (see build_public_system_prompt), so a widget limited
    to one folder can't reveal what the others hold.
    folder_path and tags narrow the search. The settings are read once and shared by the
    prompt and the search.
    """
    cfg = manager.get_config(customer_id)
    system_prompt = (
        build_public_system_prompt(cfg.system_prompt)
        if public
        else manager.get_resolved_system_prompt(customer_id, cfg)
    )
    past = clean_history(history)
    retrieval = manager.retrieve_context(
        customer_id, retrieval_query(message, past), cfg=cfg, folder_path=folder_path, tags=tags
    )
    context = retrieval.get("context") or ""
    user_content = f"Context:\n{context}\n\nQuestion: {message}" if context else message
    messages = [
        {"role": "system", "content": system_prompt},
        *past,
        {"role": "user", "content": user_content},
    ]
    return ChatTurn(
        customer_id=customer_id,
        message=message,
        config=cfg,
        system_prompt=system_prompt,
        retrieval=retrieval,
        messages=messages,
    )


def fallback_answer(turn: ChatTurn) -> str:
    """The reply when no LLM is configured, or it fails: the matching passages themselves."""
    head = f"[{turn.config.system_prompt.name} | {turn.config.system_prompt.tone}]\n"
    if turn.context:
        return f"{head}Based on your knowledge base:\n\n{turn.context}"
    return f"{head}No matching information was found in the knowledge base for your query."


def public_sources(turn: ChatTurn) -> List[Dict[str, str]]:
    """Document names only, once each. Visitors never see passages, scores or folder names."""
    seen: set[str] = set()
    titles: List[Dict[str, str]] = []
    for source in turn.sources:
        title = str(source.get("file_name") or "").strip() or "Knowledge base note"
        if title not in seen:
            seen.add(title)
            titles.append({"title": title})
    return titles[:MAX_PUBLIC_SOURCES]


def _event_data(event: str) -> Any:
    """Read the payload of one SSE line produced by GroqLLMService.stream_chat."""
    text = event.strip()
    if not text.startswith("data:"):
        return None
    payload = text[len("data:"):].strip()
    if payload == "[DONE]":
        return payload
    try:
        return json.loads(payload)
    except json.JSONDecodeError:
        return None


@dataclass
class TurnOutcome:
    """How one streamed answer went. Handed to stream_chat_turn's on_finish callback."""

    model: Optional[str] = None
    usage: Optional[Dict[str, Any]] = None   # prompt_tokens / completion_tokens, when the model reports them
    error: bool = False                      # the answer failed part-way
    completed: bool = False                  # False when the reader left before the end
    first_text_at: Optional[float] = None    # time.monotonic() when the first words were sent
    finished_at: Optional[float] = None
    parts: List[str] = field(default_factory=list)

    @property
    def answer(self) -> str:
        return "".join(self.parts)

    def add_text(self, text: str) -> None:
        if self.first_text_at is None:
            self.first_text_at = time.monotonic()
        self.parts.append(text)


def _answer_events(
    manager: Any,
    turn: ChatTurn,
    outcome: TurnOutcome,
    *,
    public: bool,
    include_sources: bool,
) -> Iterator[str]:
    cfg = turn.config

    def closing(model: Optional[str], usage: Any) -> Dict[str, Any]:
        if public:
            return {"done": True, "sources": public_sources(turn) if include_sources else []}
        return {"done": True, "model": model or cfg.llm_model, "usage": usage}

    if not public:
        # The studio's Playground lists the passages the answer is based on, before it arrives
        yield sse({"sources": turn.sources})

    if not manager.llm_service.is_configured():
        answer = fallback_answer(turn)
        outcome.add_text(answer)
        yield sse({"delta": answer})
        yield sse(closing(cfg.llm_model, None))
        yield SSE_DONE
        return

    try:
        for event in manager.llm_service.stream_chat(
            messages=turn.messages,
            model=cfg.llm_model,
            temperature=cfg.temperature,
            max_tokens=cfg.max_tokens,
        ):
            data = _event_data(event)
            if not isinstance(data, dict):
                continue  # [DONE] (sent once, below) or anything unreadable
            if data.get("done"):
                outcome.model = data.get("model") or outcome.model
                outcome.usage = data.get("usage") if isinstance(data.get("usage"), dict) else None
                yield sse(closing(data.get("model"), data.get("usage")))
            elif data.get("error"):
                raise RuntimeError(str(data["error"]))
            elif data.get("delta"):
                outcome.add_text(str(data["delta"]))
                yield sse({"delta": data["delta"]})
    except Exception as exc:
        outcome.error = True
        logger.exception("LLM stream failed for customer %s", turn.customer_id)
        detail = str(exc).strip()[:300] or exc.__class__.__name__
        yield sse({"error": PUBLIC_ERROR_MESSAGE if public else f"The model stopped before finishing: {detail}"})
    yield SSE_DONE


def stream_chat_turn(
    manager: Any,
    turn: ChatTurn,
    *,
    public: bool = False,
    include_sources: bool = False,
    on_finish: Optional[Callable[[TurnOutcome], None]] = None,
) -> Iterator[str]:
    """Stream one answer as Server-Sent Events.

    Events: {"delta": "..."} for each piece of text, one closing event, then [DONE].
      studio:  first {"sources": [passages with scores]}, last {"done": true, "model": "...", "usage": {...}}
      public:  last {"done": true, "sources": [{"title": "..."}]}   (empty unless include_sources)
    If the model fails part-way, an {"error": "..."} event comes before [DONE], so the
    reader gets a message instead of a dropped connection. Public errors stay generic.

    on_finish(outcome) runs once the stream ends, also when the reader leaves early.
    It runs after the last event is sent, so it never delays the answer, and an error
    in it is logged, never passed to the reader.
    """
    outcome = TurnOutcome(model=turn.config.llm_model)
    try:
        yield from _answer_events(manager, turn, outcome, public=public, include_sources=include_sources)
        outcome.completed = True
    finally:
        outcome.finished_at = time.monotonic()
        if on_finish is not None:
            try:
                on_finish(outcome)
            except Exception:
                logger.exception("Recording chat usage failed for customer %s", turn.customer_id)
