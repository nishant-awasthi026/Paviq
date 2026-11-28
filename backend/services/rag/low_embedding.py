lazy from typing import Any, Dict, List, Optional, Sequence, Union

_MODEL_ALIASES: Dict[str, str] = {
    "all-minilm-l6-v2": "sentence-transformers/all-MiniLM-L6-v2",
    "sentence-transformers/all-minilm-l6-v2": "sentence-transformers/all-MiniLM-L6-v2",
    "all-minilm-l12-v2": "sentence-transformers/all-MiniLM-L12-v2",
    "sentence-transformers/all-minilm-l12-v2": "sentence-transformers/all-MiniLM-L12-v2",
    "all-mpnet-base-v2": "sentence-transformers/all-mpnet-base-v2",
    "sentence-transformers/all-mpnet-base-v2": "sentence-transformers/all-mpnet-base-v2",
    "paraphrase-minilm-l6-v2": "sentence-transformers/paraphrase-MiniLM-L6-v2",
    "bge-small-en-v1.5": "BAAI/bge-small-en-v1.5",
}

_MODEL_CACHE: Dict[tuple[str, Optional[str]], Any] = {}


class EmbeddingList(list):
    """List of embedding vectors with string-concatenation support like ChunkList."""

    @property
    def dim(self) -> int:
        return len(self[0]) if self else 0

    def __radd__(self, other: object) -> str:
        if isinstance(other, str):
            preview_lines = [
                f"--- Embedding {i + 1} (dim={len(vec)}) ---\n[{', '.join(f'{v:.6f}' for v in vec[:5])}, ...]"
                for i, vec in enumerate(self[:3])
            ]
            if len(self) > 3:
                preview_lines.append(f"... ({len(self) - 3} more)")
            formatted = "\n\n".join(preview_lines)
            return f"{other}(Total: {len(self)}, Dim: {self.dim})\n\n{formatted}"
        return NotImplemented

    def __add__(self, other: object) -> Union[str, "EmbeddingList"]:
        if isinstance(other, str):
            return str(self) + other
        if isinstance(other, list):
            return EmbeddingList(super().__add__(other))
        return NotImplemented


def _resolve_model_name(model_name: str) -> str:
    cleaned = model_name.strip()
    if not cleaned:
        return "sentence-transformers/all-MiniLM-L6-v2"
    return _MODEL_ALIASES.get(cleaned.lower(), cleaned)


def _get_model(model_name: str, device: Optional[str] = None) -> Any:
    resolved = _resolve_model_name(model_name)
    cache_key = (resolved, device)
    if cache_key not in _MODEL_CACHE:
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as exc:
            raise ImportError(
                "sentence-transformers is required for low_embedding. "
                "Install it with: uv pip install sentence-transformers"
            ) from exc

        kwargs: Dict[str, Any] = {}
        if device is not None:
            kwargs["device"] = device
        _MODEL_CACHE[cache_key] = SentenceTransformer(resolved, **kwargs)
    return _MODEL_CACHE[cache_key]


def low_embedding(
    chunks: Union[str, Sequence[str]],
    model_name: str = "all-MiniLM-L6-v2",
    normalize_embeddings: bool = True,
    batch_size: int = 32,
    device: Optional[str] = None,
) -> EmbeddingList:
    """Generate lightweight local embeddings for text chunks using SentenceTransformer."""
    if isinstance(chunks, str):
        texts: List[str] = [chunks] if chunks.strip() else []
    else:
        texts = [str(c) for c in chunks]

    if not texts:
        return EmbeddingList([])

    model = _get_model(model_name, device=device)
    vectors = model.encode(
        texts,
        batch_size=batch_size,
        normalize_embeddings=normalize_embeddings,
        convert_to_numpy=True,
        show_progress_bar=False,
    )
    return EmbeddingList(vectors.tolist())


low_embed = low_embedding

"""
from services.knowledge_base.load_info import load_info
from services.rag import recursive_chunking, low_embedding

doc = load_info("demo.docx")
chunks = recursive_chunking(doc.text, chunk_size=250, chunk_overlap=30)
embeddings = low_embedding(chunks, "all-miniLM-L6-V2")

print("embeddings: " + embeddings)
print(len(embeddings))
print(embeddings.dim)
print(embeddings[0][:5])
"""
