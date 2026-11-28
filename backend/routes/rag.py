from typing import Any, Dict, Generator, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, model_validator

from routes import get_kb_manager
from services.auth.security import get_current_user
from services.knowledge_base.manager import KnowledgeBaseManager
from services.rag.config import (
    EMBEDDING_MODELS,
    ChunkingConfig,
    RetrievalConfig,
    RetrievalStrategy,
    SystemPromptConfig,
)
router = APIRouter(prefix="/api/rag", tags=["RAG & Chat"])


class RAGConfigUpdateRequest(BaseModel):
    chunking: Optional[ChunkingConfig] = None
    embedding_model: Optional[str] = None
    embedding_strategy: Optional[str] = None
    retrieval: Optional[RetrievalConfig] = None
    system_prompt: Optional[SystemPromptConfig] = None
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
            "default_model": "qwen/qwen3.8-27b",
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
    updates = body.model_dump(exclude={"embedding_strategy"}, exclude_none=True)
    try:
        cfg = manager.update_config(customer_id, updates)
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


@router.post("/chat")
def chat_with_kb(
    body: ChatRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    """Assemble system prompt + retrieved KB context for a customer chat turn."""
    customer_id = current_user["customer_id"]
    cfg = manager.get_config(customer_id)
    system_prompt = manager.get_resolved_system_prompt(customer_id)
    try:
        retrieval = manager.retrieve_context(
            customer_id=customer_id,
            query=body.message,
            retrieval_strategy=body.retrieval_strategy,
            top_k=body.top_k,
            top_p=body.top_p,
            max_candidates=body.max_candidates,
            score_threshold=body.score_threshold,
            folder_path=body.folder_path,
            tags=body.tags,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    context = retrieval["context"]

    # Build messages for the LLM
    user_content = (
        f"Context:\n{context}\n\nQuestion: {body.message}" if context else body.message
    )
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_content},
    ]

    # Call Groq LLM — degrade gracefully if not configured
    llm_model_used: str = cfg.llm_model
    llm_usage = None
    if manager.llm_service.is_configured():
        try:
            llm_result = manager.llm_service.chat(
                messages=messages,
                model=cfg.llm_model,
                temperature=cfg.temperature,
                max_tokens=cfg.max_tokens,
            )
            answer: str = llm_result["content"]
            llm_model_used = llm_result.get("model", cfg.llm_model)
            llm_usage = llm_result.get("usage")
        except Exception as exc:
            # Fallback: return context directly so the endpoint never fails
            if context:
                answer = (
                    f"[{cfg.system_prompt.name} | {cfg.system_prompt.tone}]\n"
                    f"Based on your knowledge base:\n\n{context}"
                )
            else:
                answer = (
                    f"[{cfg.system_prompt.name} | {cfg.system_prompt.tone}]\n"
                    "No matching information was found in the knowledge base for your query."
                )
            llm_usage = {"error": str(exc)}
    else:
        # LLM not configured — return context template
        if context:
            answer = (
                f"[{cfg.system_prompt.name} | {cfg.system_prompt.tone}]\n"
                f"Based on your knowledge base:\n\n{context}"
            )
        else:
            answer = (
                f"[{cfg.system_prompt.name} | {cfg.system_prompt.tone}]\n"
                "No matching information was found in the knowledge base for your query."
            )

    return {
        "customer_id": customer_id,
        "message": body.message,
        "system_prompt": system_prompt,
        "prompt_mode": cfg.system_prompt.mode,
        "answer": answer,
        "model": llm_model_used,
        "usage": llm_usage,
        "sources": retrieval["results"],
        "context": context,
        "messages": messages,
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
    const es = new EventSource("/api/rag/chat/stream", { /* POST not natively supported */ });
    // Use fetch with ReadableStream instead:
    const res = await fetch("/api/rag/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer <token>" },
        body: JSON.stringify({ message: "How do I authenticate?" }),
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = decoder.decode(value).split("\\n\\n");
        for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const payload = line.slice(6);
            if (payload === "[DONE]") break;
            const { delta, done: finished, model, usage } = JSON.parse(payload);
            if (delta) process.stdout.write(delta);   // stream token to UI
        }
    }
    ```

    **SSE event format:**
    - `data: {"delta": "<token>"}` — streamed token
    - `data: {"done": true, "model": "qwen/qwen3.8-27b", "usage": {...}}` — completion metadata
    - `data: [DONE]` — sentinel (stream closed)
    """
    customer_id = current_user["customer_id"]
    cfg = manager.get_config(customer_id)
    system_prompt = manager.get_resolved_system_prompt(customer_id)

    # Retrieve context (non-streaming, fast)
    try:
        retrieval = manager.retrieve_context(
            customer_id=customer_id,
            query=body.message,
            retrieval_strategy=body.retrieval_strategy,
            top_k=body.top_k,
            top_p=body.top_p,
            max_candidates=body.max_candidates,
            score_threshold=body.score_threshold,
            folder_path=body.folder_path,
            tags=body.tags,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    context = retrieval["context"]
    user_content = (
        f"Context:\n{context}\n\nQuestion: {body.message}" if context else body.message
    )
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_content},
    ]

    if not manager.llm_service.is_configured():
        # Groq not configured — emit a single non-streamed fallback event
        import json as _json

        def _fallback() -> Generator[str, None, None]:
            fallback_text = (
                f"[{cfg.system_prompt.name} | {cfg.system_prompt.tone}]\n"
                + (f"Based on your knowledge base:\n\n{context}" if context else
                   "No matching information was found in the knowledge base.")
            )
            yield f"data: {_json.dumps({'delta': fallback_text})}\n\n"
            yield f"data: {_json.dumps({'done': True, 'model': cfg.llm_model, 'usage': None})}\n\n"
            yield "data: [DONE]\n\n"

        return StreamingResponse(_fallback(), media_type="text/event-stream")

    def _stream() -> Generator[str, None, None]:
        yield from manager.llm_service.stream_chat(
            messages=messages,
            model=cfg.llm_model,
            temperature=cfg.temperature,
            max_tokens=cfg.max_tokens,
        )

    return StreamingResponse(
        _stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",   # disable nginx buffering
        },
    )
