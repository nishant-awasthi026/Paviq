from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError, model_validator

from routes import get_kb_manager
from services.auth.security import get_current_user
from services.knowledge_base.manager import KnowledgeBaseManager
from services.llm.groq_client import get_default_groq_model
from services.rag.chat import SSE_HEADERS, complete_chat_turn, prepare_chat_turn, stream_chat_turn
from services.rag.config import (
    EMBEDDING_MODELS,
    ChunkingConfigUpdate,
    RetrievalConfigUpdate,
    RetrievalStrategy,
    SystemPromptConfigUpdate,
)
router = APIRouter(prefix="/api/rag", tags=["RAG & Chat"])


class RAGConfigUpdateRequest(BaseModel):
    """Partial update: fields left out, at any level, keep their saved values."""

    chunking: Optional[ChunkingConfigUpdate] = None
    embedding_model: Optional[str] = None
    embedding_strategy: Optional[str] = None
    retrieval: Optional[RetrievalConfigUpdate] = None
    system_prompt: Optional[SystemPromptConfigUpdate] = None
    llm_model: Optional[str] = None
    temperature: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    max_tokens: Optional[int] = Field(default=None, ge=64, le=8192)

    @model_validator(mode="after")
    def resolve_embedding_alias(self) -> "RAGConfigUpdateRequest":
        if self.embedding_model is None and self.embedding_strategy is not None:
            self.embedding_model = self.embedding_strategy
        return self


class AutoPromptRequest(BaseModel):
    save: bool = True


class RetrieveRequest(BaseModel):
    query: str = Field(..., min_length=1)
    retrieval_strategy: Optional[RetrievalStrategy] = None
    top_k: Optional[int] = Field(default=None, ge=1, le=100)
    top_p: Optional[float] = Field(default=None, gt=0.0, le=1.0)
    max_candidates: Optional[int] = Field(default=None, ge=1, le=500)
    score_threshold: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    folder_path: Optional[str] = None
    include_subfolders: Optional[bool] = None
    tags: Optional[List[str]] = None
    doc_id: Optional[str] = None
    deduplicate: Optional[bool] = None


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1)
    retrieval_strategy: Optional[RetrievalStrategy] = None
    top_k: Optional[int] = Field(default=None, ge=1, le=100)
    top_p: Optional[float] = Field(default=None, gt=0.0, le=1.0)
    max_candidates: Optional[int] = Field(default=None, ge=1, le=500)
    score_threshold: Optional[float] = Field(default=None, ge=0.0, le=1.0)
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
    return {
        **cfg.model_dump(),
        "resolved_system_prompt": manager.get_resolved_system_prompt(customer_id),
    }


@router.put("/config")
def update_config(
    body: RAGConfigUpdateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    customer_id = current_user["customer_id"]
    # exclude_unset keeps only what the client sent, so nested defaults can't overwrite saved values
    updates = body.model_dump(exclude={"embedding_strategy"}, exclude_unset=True)
    try:
        cfg = manager.update_config(customer_id, updates)
    except ValidationError as exc:
        # The merged config broke a rule (a range, or overlap >= chunk_size): report it as a bad body
        raise RequestValidationError(
            [{**err, "loc": ("body", *err["loc"])} for err in exc.errors(include_url=False)]
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        **cfg.model_dump(),
        "resolved_system_prompt": manager.get_resolved_system_prompt(customer_id),
    }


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


@router.post("/retrieve")
def retrieve_chunks(
    body: RetrieveRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    try:
        return manager.retrieve_context(
            customer_id=current_user["customer_id"],
            query=body.query,
            retrieval_strategy=body.retrieval_strategy,
            top_k=body.top_k,
            top_p=body.top_p,
            max_candidates=body.max_candidates,
            score_threshold=body.score_threshold,
            folder_path=body.folder_path,
            include_subfolders=body.include_subfolders,
            tags=body.tags,
            doc_id=body.doc_id,
            deduplicate=body.deduplicate,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _retrieval_options(body: ChatRequest) -> Dict[str, Any]:
    return {
        "retrieval_strategy": body.retrieval_strategy,
        "top_k": body.top_k,
        "top_p": body.top_p,
        "max_candidates": body.max_candidates,
        "score_threshold": body.score_threshold,
        "folder_path": body.folder_path,
        "tags": body.tags,
    }


@router.post("/chat")
def chat_with_kb(
    body: ChatRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    """Assemble system prompt + retrieved KB context for a customer chat turn."""
    customer_id = current_user["customer_id"]
    try:
        turn = prepare_chat_turn(manager, customer_id, body.message, **_retrieval_options(body))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Never fails: without a working LLM the answer is the retrieved passages
    result = complete_chat_turn(manager, turn)
    return {
        "customer_id": customer_id,
        "message": body.message,
        "system_prompt": turn.system_prompt,
        "prompt_mode": turn.config.system_prompt.mode,
        "answer": result["answer"],
        "model": result["model"],
        "usage": result["usage"],
        "sources": turn.sources,
        "context": turn.context,
        "messages": turn.messages,
    }


@router.post("/chat/stream")
def stream_chat_with_kb(
    body: ChatRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> StreamingResponse:
    """Stream a Groq LLM response as Server-Sent Events (SSE).

    **Client usage example (JavaScript):**
    ```js
    // EventSource can't POST, so read the stream with fetch:
    const res = await fetch("/api/rag/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer <token>" },
        body: JSON.stringify({ message: "How do I authenticate?" }),
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\\n\\n");
        buffer = events.pop();                       // keep a half-received event for later
        for (const evt of events) {
            if (!evt.startsWith("data: ")) continue;
            const payload = evt.slice(6);
            if (payload === "[DONE]") break;
            const { delta, error } = JSON.parse(payload);
            if (error) throw new Error(error);
            if (delta) output.textContent += delta;   // stream token to UI
        }
    }
    ```

    **SSE event format:**
    - `data: {"delta": "<token>"}` — streamed token
    - `data: {"done": true, "model": "qwen/qwen3.8-27b", "usage": {...}}` — completion metadata
    - `data: {"error": "<message>"}` — the model failed part-way (sent instead of dropping the connection)
    - `data: [DONE]` — sentinel (stream closed)
    """
    try:
        turn = prepare_chat_turn(
            manager, current_user["customer_id"], body.message, **_retrieval_options(body)
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return StreamingResponse(
        stream_chat_turn(manager, turn),
        media_type="text/event-stream",
        headers=SSE_HEADERS,
    )
