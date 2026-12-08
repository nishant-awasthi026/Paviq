"""Sentence embeddings, computed on this machine with sentence-transformers.

Each model is loaded once per process, on first use. A visitor's question is embedded
again every time it is asked, and visitors ask the same questions, so the vectors of
recent single texts are kept in a small LRU cache.
"""
from __future__ import annotations

import threading
from collections import OrderedDict
from typing import Any, Dict, List, Sequence, Tuple

lazy import numpy as np

# Hugging Face ids of the models in config.EMBEDDING_MODELS
HF_MODELS: Dict[str, str] = {
    "all-MiniLM-L6-v2": "sentence-transformers/all-MiniLM-L6-v2",
    "all-MiniLM-L12-v2": "sentence-transformers/all-MiniLM-L12-v2",
    "all-mpnet-base-v2": "sentence-transformers/all-mpnet-base-v2",
    "paraphrase-MiniLM-L6-v2": "sentence-transformers/paraphrase-MiniLM-L6-v2",
    "bge-small-en-v1.5": "BAAI/bge-small-en-v1.5",
    "gemma-2": "BAAI/bge-multilingual-gemma2",
    "embeddinggemma": "google/embeddinggemma-300m",
}
LARGE_MODELS = {"gemma-2", "embeddinggemma"}  # ship their own code; smaller batches
CACHE_SIZE = 512

_models: Dict[str, Any] = {}
_load_lock = threading.Lock()
_cache: "OrderedDict[Tuple[str, str], Any]" = OrderedDict()
_cache_lock = threading.Lock()


def _model(name: str) -> Any:
    model = _models.get(name)
    if model is None:
        # One load at a time: two first requests at once must not load a model twice
        with _load_lock:
            model = _models.get(name)
            if model is None:
                from sentence_transformers import SentenceTransformer

                model = _models[name] = SentenceTransformer(
                    HF_MODELS.get(name, name), trust_remote_code=name in LARGE_MODELS
                )
    return model


def _encode(name: str, texts: Sequence[str]) -> Any:
    return _model(name).encode(
        list(texts),
        batch_size=8 if name in LARGE_MODELS else 32,
        normalize_embeddings=True,
        convert_to_numpy=True,
        show_progress_bar=False,
    ).astype(np.float32, copy=False)


def embed(texts: Sequence[str], model: str) -> List[List[float]]:
    """Unit-length vectors for the texts. A single text (a question) is served from the cache."""
    if not texts:
        return []
    if len(texts) > 1:
        return _encode(model, texts).tolist()
    key = (model, str(texts[0]))
    with _cache_lock:
        vector = _cache.get(key)
        if vector is not None:
            _cache.move_to_end(key)
    if vector is None:
        vector = _encode(model, texts)[0]
        with _cache_lock:
            _cache[key] = vector
            if len(_cache) > CACHE_SIZE:
                _cache.popitem(last=False)
    return [vector.tolist()]
