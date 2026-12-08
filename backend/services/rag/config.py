import json
import re
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Literal, Optional, Sequence, Tuple
from pydantic import BaseModel, Field, field_validator, model_validator

from services.knowledge_base.vectors import clean_folder
from services.llm.groq_client import get_default_groq_model
from services.rag.chunking import (
    agentic_chunking,
    fixed_chunking,
    late_chunking,
    recursive_chunking,
    semantic_chunking,
)
from services.rag.embedding import embed

ChunkingStrategy = Literal["fixed", "recursive", "semantic", "late", "agentic"]
RetrievalStrategy = Literal["top_k", "top_p", "both"]
PromptMode = Literal["auto", "custom"]

EMBEDDING_MODELS: Dict[str, Dict[str, Any]] = {
    "all-MiniLM-L6-v2": {
        "canonical": "all-MiniLM-L6-v2",
        "tier": "low",
        "dimension": 384,
        "description": "Fast lightweight 384-dim sentence-transformers model",
    },
    "all-MiniLM-L12-v2": {
        "canonical": "all-MiniLM-L12-v2",
        "tier": "low",
        "dimension": 384,
        "description": "Balanced 384-dim sentence-transformers model",
    },
    "all-mpnet-base-v2": {
        "canonical": "all-mpnet-base-v2",
        "tier": "low",
        "dimension": 768,
        "description": "High-quality 768-dim sentence-transformers model",
    },
    "paraphrase-MiniLM-L6-v2": {
        "canonical": "paraphrase-MiniLM-L6-v2",
        "tier": "low",
        "dimension": 384,
        "description": "Paraphrase-optimized 384-dim model",
    },
    "bge-small-en-v1.5": {
        "canonical": "bge-small-en-v1.5",
        "tier": "low",
        "dimension": 384,
        "description": "BAAI BGE small English 384-dim model",
    },
    "gemma-2": {
        "canonical": "gemma-2",
        "tier": "high",
        "dimension": 3584,
        "description": "BAAI/bge-multilingual-gemma2 high-dimensional 3584-dim model",
    },
    "embeddinggemma": {
        "canonical": "embeddinggemma",
        "tier": "high",
        "dimension": 768,
        "description": "Google EmbeddingGemma 300M 768-dim model",
    },
}

_EMBEDDING_ALIASES: Dict[str, str] = {
    "all-minilm-l6-v2": "all-MiniLM-L6-v2",
    "all-minilm": "all-MiniLM-L6-v2",
    "minilm": "all-MiniLM-L6-v2",
    "sentence-transformers/all-minilm-l6-v2": "all-MiniLM-L6-v2",
    "all-minilm-l12-v2": "all-MiniLM-L12-v2",
    "all-mpnet-base-v2": "all-mpnet-base-v2",
    "paraphrase-minilm-l6-v2": "paraphrase-MiniLM-L6-v2",
    "bge-small-en-v1.5": "bge-small-en-v1.5",
    "gemma-2": "gemma-2",
    "gemma2": "gemma-2",
    "gamma-2": "gemma-2",
    "gamma2": "gemma-2",
    "baai/bge-multilingual-gemma2": "gemma-2",
    "bge-multilingual-gemma2": "gemma-2",
    "embeddinggemma": "embeddinggemma",
    "embedding-gemma": "embeddinggemma",
    "google/embeddinggemma-300m": "embeddinggemma",
}


class ChunkingConfig(BaseModel):
    strategy: ChunkingStrategy = "recursive"
    chunk_size: int = Field(default=500, ge=50, le=8000)
    chunk_overlap: int = Field(default=50, ge=0, le=2000)
    min_chunk_size: int = Field(default=150, ge=20, le=4000)
    max_chunk_size: int = Field(default=600, ge=50, le=8000)
    separators: Optional[List[str]] = None

    @field_validator("chunk_overlap")
    @classmethod
    def validate_overlap(cls, v: int, info: Any) -> int:
        chunk_size = info.data.get("chunk_size", 500)
        if v >= chunk_size:
            raise ValueError("chunk_overlap must be smaller than chunk_size")
        return v


class RetrievalConfig(BaseModel):
    strategy: Optional[RetrievalStrategy] = None
    top_k: Optional[int] = Field(default=None, ge=1, le=100)
    top_p: Optional[float] = Field(default=None, gt=0.0, le=1.0)
    max_candidates: int = Field(default=50, ge=1, le=500)
    score_threshold: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    deduplicate: bool = True
    include_subfolders: bool = True

    @model_validator(mode="after")
    def validate_strategy(self) -> "RetrievalConfig":
        if self.strategy is None:
            if self.top_k is not None and self.top_p is not None:
                self.strategy = "both"
            elif self.top_p is not None:
                self.strategy = "top_p"
            elif self.top_k is not None:
                self.strategy = "top_k"
            else:
                self.strategy = "top_k"
                self.top_k = 5

        if self.strategy == "top_k":
            if self.top_k is None:
                raise ValueError("top_k is required when retrieval strategy is 'top_k'")
            self.top_p = None
        elif self.strategy == "top_p":
            if self.top_p is None:
                raise ValueError("top_p is required when retrieval strategy is 'top_p'")
            self.top_k = None
        elif self.strategy == "both":
            if self.top_k is None or self.top_p is None:
                raise ValueError("Both top_k and top_p are required when retrieval strategy is 'both'")
        return self


class SystemPromptConfig(BaseModel):
    mode: PromptMode = "auto"
    name: str = Field(..., min_length=1, max_length=120)
    role: str = Field(..., min_length=1, max_length=200)
    tone: str = Field(..., min_length=1, max_length=100)
    custom_instructions: Optional[str] = None
    generated_prompt: Optional[str] = None

    @field_validator("name", "role", "tone")
    @classmethod
    def validate_required_text(cls, v: str, info: Any) -> str:
        cleaned = (v or "").strip()
        if not cleaned:
            raise ValueError(f"{info.field_name} is required and cannot be empty")
        return cleaned


# Partial updates for PUT /api/rag/config: only the fields a client sends are changed.
# They carry no ranges or cross-field rules on purpose; the merged RAGConfig is validated instead,
# so a rule like "overlap < chunk_size" is checked against the saved chunk_size.
class ChunkingConfigUpdate(BaseModel):
    strategy: Optional[ChunkingStrategy] = None
    chunk_size: Optional[int] = None
    chunk_overlap: Optional[int] = None
    min_chunk_size: Optional[int] = None
    max_chunk_size: Optional[int] = None
    separators: Optional[List[str]] = None


class RetrievalConfigUpdate(BaseModel):
    strategy: Optional[RetrievalStrategy] = None
    top_k: Optional[int] = None
    top_p: Optional[float] = None
    max_candidates: Optional[int] = None
    score_threshold: Optional[float] = None
    deduplicate: Optional[bool] = None
    include_subfolders: Optional[bool] = None


class SystemPromptConfigUpdate(BaseModel):
    mode: Optional[PromptMode] = None
    name: Optional[str] = None
    role: Optional[str] = None
    tone: Optional[str] = None
    custom_instructions: Optional[str] = None
    generated_prompt: Optional[str] = None


def _default_retrieval_config() -> RetrievalConfig:
    return RetrievalConfig(strategy="top_k", top_k=5)


def _default_system_prompt_config() -> SystemPromptConfig:
    return SystemPromptConfig(
        mode="auto",
        name="PAVIQ Assistant",
        role="Knowledge Base Assistant",
        tone="professional",
    )


class RAGConfig(BaseModel):
    customer_id: str = "default"
    chunking: ChunkingConfig = Field(default_factory=ChunkingConfig)
    embedding_model: str = "all-MiniLM-L6-v2"
    retrieval: RetrievalConfig = Field(default_factory=_default_retrieval_config)
    system_prompt: SystemPromptConfig = Field(default_factory=_default_system_prompt_config)
    # GROQ_MODEL in .env sets the model for customers who haven't saved one of their own
    llm_model: str = Field(default_factory=get_default_groq_model)
    temperature: float = Field(default=0.3, ge=0.0, le=2.0)
    max_tokens: int = Field(default=1024, ge=64, le=8192)
    updated_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    @field_validator("embedding_model")
    @classmethod
    def validate_embedding_model(cls, v: str) -> str:
        return resolve_embedding_model_name(v)


def resolve_embedding_model_name(model_name: str) -> str:
    cleaned = (model_name or "").strip()
    if not cleaned:
        return "all-MiniLM-L6-v2"
    canonical = _EMBEDDING_ALIASES.get(cleaned.lower())
    if canonical is None:
        supported = ", ".join(EMBEDDING_MODELS.keys())
        raise ValueError(f"Unsupported embedding model '{model_name}'. Supported: {supported}")
    return canonical


def get_embedding_model_info(model_name: str) -> Dict[str, Any]:
    canonical = resolve_embedding_model_name(model_name)
    return EMBEDDING_MODELS[canonical]


def get_chunker(
    cfg: ChunkingConfig, llm_caller: Optional[Callable[[str], str]] = None
) -> Callable[[str], List[str]]:
    """The configured chunking strategy, as a function of the text."""
    strategies: Dict[str, Callable[[str], List[str]]] = {
        "fixed": lambda text: fixed_chunking(text, cfg.chunk_size, cfg.chunk_overlap),
        "recursive": lambda text: recursive_chunking(text, cfg.chunk_size, cfg.chunk_overlap, cfg.separators),
        "semantic": lambda text: semantic_chunking(text, cfg.max_chunk_size, cfg.min_chunk_size),
        "late": lambda text: late_chunking(text, cfg.chunk_size, cfg.chunk_overlap),
        "agentic": lambda text: agentic_chunking(text, cfg.max_chunk_size, llm_caller),
    }
    return strategies[cfg.strategy]


def get_embedder(model_name: str) -> Tuple[Callable[[Sequence[str]], List[List[float]]], int, str]:
    """(embed function, vector size, canonical model name) for a model name or alias."""
    canonical = resolve_embedding_model_name(model_name)
    return (lambda texts: embed(texts, canonical)), int(EMBEDDING_MODELS[canonical]["dimension"]), canonical


def safe_id(customer_id: str) -> str:
    """A customer id fit for file and collection names."""
    return re.sub(r"[^a-zA-Z0-9_-]", "_", customer_id.strip() or "default")


def get_collection_name(customer_id: str, model_name: str) -> str:
    """One collection per customer and vector size: models of the same size share it."""
    return f"paviq_kb_{safe_id(customer_id)}_{get_embedding_model_info(model_name)['dimension']}"


def _with_ancestors(folders: Iterable[str]) -> List[str]:
    """The folders and every folder above them, sorted: "hr/policies" brings "hr"."""
    found = set()
    for folder in folders:
        parts = clean_folder(folder).split("/")
        found.update("/".join(parts[:i]) for i in range(1, len(parts) + 1))
    found.discard("")
    return sorted(found)


def _under(folder: str, root: str) -> bool:
    return folder == root or folder.startswith(f"{root}/")


class CustomerStore:
    """Each customer's RAG settings and folder list, one JSON file per customer."""

    def __init__(self, data_dir: Optional[Path] = None) -> None:
        self._dir = Path(data_dir or Path(__file__).resolve().parents[2] / "data" / "customers")
        self._dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def _path(self, customer_id: str) -> Path:
        return self._dir / f"{safe_id(customer_id)}.json"

    def _read(self, customer_id: str) -> Dict[str, Any]:
        path = self._path(customer_id)
        if not path.exists():
            return {"config": RAGConfig(customer_id=customer_id).model_dump(), "folders": []}
        return json.loads(path.read_text(encoding="utf-8"))

    def _write(self, customer_id: str, data: Dict[str, Any]) -> None:
        self._path(customer_id).write_text(json.dumps(data, indent=2), encoding="utf-8")

    def get_config(self, customer_id: str = "default") -> RAGConfig:
        with self._lock:
            raw = self._read(customer_id)
        return RAGConfig.model_validate(raw.get("config", {"customer_id": customer_id}))

    def save_config(self, config: RAGConfig) -> RAGConfig:
        updated = config.model_copy(update={"updated_at": datetime.now(timezone.utc).isoformat()})
        with self._lock:
            raw = self._read(config.customer_id)
            raw["config"] = updated.model_dump()
            self._write(config.customer_id, raw)
        return updated

    def _change_folders(self, customer_id: str, change: Callable[[List[str]], Iterable[str]]) -> List[str]:
        with self._lock:
            raw = self._read(customer_id)
            raw["folders"] = _with_ancestors(change(raw.get("folders", [])))
            self._write(customer_id, raw)
            return raw["folders"]

    def get_folders(self, customer_id: str = "default") -> List[str]:
        with self._lock:
            return sorted(set(self._read(customer_id).get("folders", [])))

    def add_folder(self, customer_id: str, folder_path: str) -> List[str]:
        folder = clean_folder(folder_path)
        if not folder:
            return self.get_folders(customer_id)
        return self._change_folders(customer_id, lambda folders: [*folders, folder])

    def remove_folder(self, customer_id: str, folder_path: str) -> List[str]:
        """Forget a folder and everything below it."""
        folder = clean_folder(folder_path)
        return self._change_folders(customer_id, lambda folders: [f for f in folders if not _under(f, folder)])

    def rename_folder(self, customer_id: str, old: str, new: str) -> List[str]:
        """Move a folder, with everything below it, to a new path."""
        return self._change_folders(
            customer_id,
            lambda folders: [f"{new}{f[len(old):]}" if _under(f, old) else f for f in folders] + [new],
        )
