"""RAG settings and the studio Playground's chat.

The Playground and the website widget answer through the same code (services/rag/chat.py),
so what the Playground shows is what visitors get.
"""
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError

from routes import get_kb_manager
from services.auth.security import get_current_user
from services.knowledge_base.manager import KnowledgeBaseManager
from services.llm.groq_client import get_default_groq_model
from services.metrics import PLAYGROUND, MetricsRepository, get_metrics_repository
from services.rag.chat import SSE_HEADERS, TurnOutcome, prepare_chat_turn, stream_chat_turn
from services.rag.config import (
    EMBEDDING_MODELS,
    ChunkingConfigUpdate,
    RetrievalConfigUpdate,
    SystemPromptConfigUpdate,
)

router = APIRouter(prefix="/api/rag", tags=["RAG & Chat"])


class RAGConfigUpdateRequest(BaseModel):
    """Partial update: fields left out, at any level, keep their saved values."""

    chunking: Optional[ChunkingConfigUpdate] = None
    embedding_model: Optional[str] = None
    retrieval: Optional[RetrievalConfigUpdate] = None
    system_prompt: Optional[SystemPromptConfigUpdate] = None
    llm_model: Optional[str] = None
    temperature: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    max_tokens: Optional[int] = Field(default=None, ge=64, le=8192)


class AutoPromptRequest(BaseModel):
    save: bool = True


class ChatRequest(BaseModel):
    """A Playground question. folder_path and tags narrow the search; the saved settings do the rest."""

    message: str = Field(..., min_length=1)
    folder_path: Optional[str] = None
    tags: Optional[List[str]] = None


@router.get("/options")
def get_rag_options() -> Dict[str, Any]:
    """List supported chunking, embedding, retrieval strategies, and system prompt options."""
    return {
        "chunking_strategies": [
            {"id": "fixed", "name": "Fixed-Size Chunking", "params": ["chunk_size", "chunk_overlap"]},
            {"id": "recursive", "name": "Recursive Character Chunking", "params": ["chunk_size", "chunk_overlap", "separators"]},
            {"id": "semantic", "name": "Semantic Chunking", "params": ["min_chunk_size", "max_chunk_size"]},
            {"id": "late", "name": "Late Chunking", "params": ["chunk_size", "chunk_overlap"]},
            {"id": "agentic", "name": "Agentic Chunking", "params": ["max_chunk_size"]},
        ],
        "embedding_models": list(EMBEDDING_MODELS.values()),
        "retrieval_strategies": [
            {"id": "top_k", "description": "Retrieve top K chunks by similarity score"},
            {"id": "top_p", "description": "Nucleus retrieval keeping cumulative normalized score up to P"},
            {"id": "both", "description": "Apply top_p filtering capped at top_k results"},
        ],
        "system_prompt_modes": ["auto", "custom"],
        "system_prompt_required_fields": ["name", "role", "tone"],
        "suggested_tones": ["professional", "friendly", "concise", "technical", "empathetic"],
        "llm": {
            "default_model": get_default_groq_model(),
            "provider": "groq",
            "configurable_params": ["llm_model", "temperature", "max_tokens"],
            "temperature_range": [0.0, 2.0],
            "max_tokens_range": [64, 8192],
        },
    }


@router.get("/config")
def get_config(
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    customer_id = current_user["customer_id"]
    cfg = manager.get_config(customer_id)
    return {**cfg.model_dump(), "resolved_system_prompt": manager.get_resolved_system_prompt(customer_id, cfg)}


@router.put("/config")
def update_config(
    body: RAGConfigUpdateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    customer_id = current_user["customer_id"]
    # exclude_unset keeps only what the client sent, so nested defaults can't overwrite saved values
    updates = body.model_dump(exclude_unset=True)
    try:
        cfg = manager.update_config(customer_id, updates)
    except ValidationError as exc:
        # The merged config broke a rule (a range, or overlap >= chunk_size): report it as a bad body
        raise RequestValidationError(
            [{**err, "loc": ("body", *err["loc"])} for err in exc.errors(include_url=False)]
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {**cfg.model_dump(), "resolved_system_prompt": manager.get_resolved_system_prompt(customer_id, cfg)}


@router.post("/system-prompt/auto-generate")
def auto_generate_system_prompt(
    body: AutoPromptRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    return manager.auto_generate_system_prompt(
        customer_id=current_user["customer_id"],
        save=body.save,
    )


@router.post("/chat/stream")
def stream_chat_with_kb(
    body: ChatRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
    metrics: MetricsRepository = Depends(get_metrics_repository),
) -> StreamingResponse:
    """Answer a Playground question as Server-Sent Events (read it with fetch; EventSource can't POST).

    data: {"sources": [...]}       the passages the answer is based on, with their scores
    data: {"delta": "..."}         the next piece of the answer
    data: {"done": true, "model": "...", "usage": {...}}
    data: {"error": "..."}         the model failed part-way (instead of a dropped connection)
    data: [DONE]
    """
    customer_id = current_user["customer_id"]
    try:
        turn = prepare_chat_turn(manager, customer_id, body.message, folder_path=body.folder_path, tags=body.tags)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    def record(outcome: TurnOutcome) -> None:
        metrics.record_tokens(customer_id, PLAYGROUND, outcome.usage)

    return StreamingResponse(
        stream_chat_turn(manager, turn, on_finish=record),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )
