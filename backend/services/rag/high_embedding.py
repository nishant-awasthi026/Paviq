lazy from typing import Any, Dict, List, Optional, Sequence, Union
lazy from services.rag.low_embedding import EmbeddingList

_DEFAULT_MODEL = "BAAI/bge-multilingual-gemma2"

_MODEL_ALIASES: Dict[str, str] = {
    "gemma-2": "BAAI/bge-multilingual-gemma2",
    "gemma2": "BAAI/bge-multilingual-gemma2",
    "bge-multilingual-gemma2": "BAAI/bge-multilingual-gemma2",
    "baai/bge-multilingual-gemma2": "BAAI/bge-multilingual-gemma2",
    "embeddinggemma": "google/embeddinggemma-300m",
    "embedding-gemma": "google/embeddinggemma-300m",
    "google/embeddinggemma-300m": "google/embeddinggemma-300m",
}

_MODEL_CACHE: Dict[tuple[str, Optional[str]], Any] = {}


def _resolve_model_name(model_name: str) -> str:
    cleaned = model_name.strip()
    if not cleaned:
        return _DEFAULT_MODEL
    return _MODEL_ALIASES.get(cleaned.lower(), cleaned)


def _get_model(model_name: str, device: Optional[str] = None) -> Any:
    resolved = _resolve_model_name(model_name)
    cache_key = (resolved, device)
    if cache_key not in _MODEL_CACHE:
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as exc:
            raise ImportError(
                "sentence-transformers is required for high_embedding. "
                "Install it with: uv pip install sentence-transformers"
            ) from exc

        kwargs: Dict[str, Any] = {"trust_remote_code": True}
        if device is not None:
            kwargs["device"] = device
        _MODEL_CACHE[cache_key] = SentenceTransformer(resolved, **kwargs)
    return _MODEL_CACHE[cache_key]


def high_embedding(
    chunks: Union[str, Sequence[str]],
    model_name: str = _DEFAULT_MODEL,
    normalize_embeddings: bool = True,
    batch_size: int = 8,
    device: Optional[str] = None,
) -> EmbeddingList:
    """Generate high-dimensional Gemma 2 embeddings for text chunks."""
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


high_embed = high_embedding

"""
from services.knowledge_base.load_info import load_info
from services.rag import recursive_chunking, high_embedding

doc = load_info("demo.docx")
chunks = recursive_chunking(doc.text, chunk_size=250, chunk_overlap=30)
embeddings = high_embedding(chunks, "gemma-2")

print("embeddings: " + embeddings)
print(len(embeddings))
print(embeddings.dim)
print(embeddings[0][:5])
"""
