"""One chat turn, shared by the studio Playground and the website widget.

Both entry points call these functions, so what a customer tests in the
Playground is exactly what visitors get from the widget on their website:
the same system prompt, retrieval settings and model.

    turn = prepare_chat_turn(manager, customer_id, "Do you ship to Canada?")
    answer = complete_chat_turn(manager, turn)          # whole answer at once
    events = stream_chat_turn(manager, turn)            # Server-Sent Events
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any, Dict, Iterator, List, Optional, Sequence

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
    **retrieval_options: Any,
) -> ChatTurn:
    """Retrieve context and build the LLM messages for one question.

    retrieval_options go to KnowledgeBaseManager.retrieve_context (folder_path, tags,
    top_k, ...). Raises ValueError when those options are invalid.
    """
    cfg = manager.get_config(customer_id)
    system_prompt = manager.get_resolved_system_prompt(customer_id)
    past = clean_history(history)
    retrieval = manager.retrieve_context(
        customer_id=customer_id,
        query=retrieval_query(message, past),
        **retrieval_options,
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


def complete_chat_turn(manager: Any, turn: ChatTurn) -> Dict[str, Any]:
    """Answer in one piece. Never raises: if the LLM fails, it returns the passages instead."""
    cfg = turn.config
    if not manager.llm_service.is_configured():
        return {"answer": fallback_answer(turn), "model": cfg.llm_model, "usage": None}
    try:
        result = manager.llm_service.chat(
            messages=turn.messages,
            model=cfg.llm_model,
            temperature=cfg.temperature,
            max_tokens=cfg.max_tokens,
        )
    except Exception as exc:
        logger.warning("LLM call failed for customer %s: %s", turn.customer_id, exc)
        return {"answer": fallback_answer(turn), "model": cfg.llm_model, "usage": {"error": str(exc)}}
    return {
        "answer": result["content"],
        "model": result.get("model", cfg.llm_model),
        "usage": result.get("usage"),
    }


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


def stream_chat_turn(
    manager: Any,
    turn: ChatTurn,
    *,
    public: bool = False,
    include_sources: bool = False,
) -> Iterator[str]:
    """Stream one answer as Server-Sent Events.

    Events: {"delta": "..."} for each piece of text, one closing event, then [DONE].
      studio:  {"done": true, "model": "...", "usage": {...}}
      public:  {"done": true, "sources": [{"title": "..."}]}   (empty unless include_sources)
    If the model fails part-way, an {"error": "..."} event comes before [DONE], so the
    reader gets a message instead of a dropped connection. Public errors stay generic.
    """
    cfg = turn.config

    def closing(model: Optional[str], usage: Any) -> Dict[str, Any]:
        if public:
            return {"done": True, "sources": public_sources(turn) if include_sources else []}
        return {"done": True, "model": model or cfg.llm_model, "usage": usage}

    if not manager.llm_service.is_configured():
        yield sse({"delta": fallback_answer(turn)})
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
                yield sse(closing(data.get("model"), data.get("usage")))
            elif data.get("error"):
                raise RuntimeError(str(data["error"]))
            elif data.get("delta"):
                yield sse({"delta": data["delta"]})
    except Exception as exc:
        logger.exception("LLM stream failed for customer %s", turn.customer_id)
        detail = str(exc).strip()[:300] or exc.__class__.__name__
        yield sse({"error": PUBLIC_ERROR_MESSAGE if public else f"The model stopped before finishing: {detail}"})
    yield SSE_DONE
