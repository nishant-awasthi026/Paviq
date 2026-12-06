lazy import math
lazy from typing import Any, Callable, Dict, List, Optional, Sequence, Union

lazy from services.knowledge_base.upsert import (
    _normalize_tags,
    _parse_folder_hierarchy,
    _qdrant_models,
    get_qdrant_client,
)


class RetrievalList(list):
    """List of retrieved results with pretty-print and context helpers."""

    @property
    def texts(self) -> List[str]:
        return [item["text"] for item in self]

    def context(self, separator: str = "\n\n") -> str:
        return separator.join(t for t in self.texts if t)

    def __radd__(self, other: object) -> str:
        if isinstance(other, str):
            blocks = [
                (
                    f"--- Result {i + 1} (score={r['score']:.4f}, "
                    f"folder='{r['folder_path']}', file='{r.get('file_name') or 'text_dump'}') ---\n"
                    f"{r['text']}"
                )
                for i, r in enumerate(self)
            ]
            return f"{other}(Total: {len(self)})\n\n" + "\n\n".join(blocks)
        return NotImplemented


def _build_search_filter(
    folder_path: Optional[str] = None,
    include_subfolders: bool = True,
    tags: Optional[Sequence[str]] = None,
    doc_id: Optional[str] = None,
    custom_filters: Optional[Dict[str, Any]] = None,
):
    models = _qdrant_models()
    conditions = []

    if doc_id:
        conditions.append(
            models.FieldCondition(key="doc_id", match=models.MatchValue(value=doc_id))
        )

    if folder_path:
        hierarchy = _parse_folder_hierarchy(folder_path)
        if include_subfolders and hierarchy["folder_parts"]:
            # folder_ancestors lists every prefix of a point's folder path, so this
            # matches the folder and its subfolders but not same-named folders elsewhere
            conditions.append(
                models.FieldCondition(
                    key="folder_ancestors",
                    match=models.MatchValue(value=hierarchy["folder_path"]),
                )
            )
        else:
            conditions.append(
                models.FieldCondition(
                    key="folder_path",
                    match=models.MatchValue(value=hierarchy["folder_path"]),
                )
            )

    clean_tags = _normalize_tags(tags)
    if clean_tags:
        conditions.append(
            models.FieldCondition(key="tags", match=models.MatchAny(any=clean_tags))
        )

    if custom_filters:
        for key, value in custom_filters.items():
            conditions.append(
                models.FieldCondition(key=key, match=models.MatchValue(value=value))
            )

    return models.Filter(must=conditions) if conditions else None


def _apply_top_p(results: List[Dict[str, Any]], top_p: float) -> List[Dict[str, Any]]:
    """Keep top-ranked results whose softmax-normalized cumulative score reaches top_p."""
    if not results or top_p >= 1.0:
        return results
    if top_p <= 0.0:
        raise ValueError("top_p must be between 0.0 (exclusive) and 1.0 (inclusive)")

    max_score = max(r["score"] for r in results)
    exp_scores = [math.exp(r["score"] - max_score) for r in results]
    total = sum(exp_scores)

    kept: List[Dict[str, Any]] = []
    cumulative = 0.0
    for item, weight in zip(results, exp_scores):
        kept.append(item)
        cumulative += weight / total
        if cumulative >= top_p:
            break
    return kept


def _default_embedder(texts: Sequence[str]) -> Sequence[Sequence[float]]:
    from services.rag.low_embedding import low_embedding

    return low_embedding(texts, "all-miniLM-L6-V2")


def retrieve(
    query: str,
    collection_name: str = "paviq_kb",
    top_k: Optional[int] = 5,
    top_p: Optional[float] = None,
    max_candidates: int = 50,
    score_threshold: Optional[float] = None,
    folder_path: Optional[str] = None,
    include_subfolders: bool = True,
    tags: Optional[Sequence[str]] = None,
    doc_id: Optional[str] = None,
    custom_filters: Optional[Dict[str, Any]] = None,
    embedder: Optional[Callable[[Sequence[str]], Sequence[Sequence[float]]]] = None,
    client: Optional[Any] = None,
    with_payload: bool = True,
    with_vectors: bool = False,
    deduplicate: bool = False,
) -> RetrievalList:
    """Search Qdrant for relevant chunks with top_k, top_p (or both), folder, and tag filters."""
    if not query or not query.strip():
        return RetrievalList([])
    if top_k is None and top_p is None:
        raise ValueError("Provide at least one of top_k or top_p")
    if top_k is not None and top_k <= 0:
        raise ValueError("top_k must be greater than 0")
    if top_p is not None and (top_p <= 0.0 or top_p > 1.0):
        raise ValueError("top_p must be between 0.0 (exclusive) and 1.0 (inclusive)")

    qdrant = client if client is not None else get_qdrant_client()
    embed_fn = embedder or _default_embedder
    query_vector = list(embed_fn([query])[0])

    search_filter = _build_search_filter(
        folder_path=folder_path,
        include_subfolders=include_subfolders,
        tags=tags,
        doc_id=doc_id,
        custom_filters=custom_filters,
    )

    # Fetch extra candidates when top_k is omitted (pure top_p mode), or when top_p/deduplicate may trim results
    if top_k is None:
        fetch_limit = max(max_candidates, 20)
    elif top_p is not None or deduplicate:
        fetch_limit = max(top_k * 3, 20)
    else:
        fetch_limit = top_k

    response = qdrant.query_points(
        collection_name=collection_name,
        query=query_vector,
        query_filter=search_filter,
        limit=fetch_limit,
        score_threshold=score_threshold,
        with_payload=with_payload,
        with_vectors=with_vectors,
    )

    results: List[Dict[str, Any]] = []
    seen_texts = set()
    for point in response.points:
        payload = dict(point.payload or {})
        text = payload.get("text", "")
        if deduplicate and text in seen_texts:
            continue
        seen_texts.add(text)

        entry: Dict[str, Any] = {
            "id": point.id,
            "score": float(point.score),
            "text": text,
            "doc_id": payload.get("doc_id"),
            "folder_path": payload.get("folder_path", ""),
            "tags": payload.get("tags", []),
            "file_name": payload.get("file_name"),
            "chunk_index": payload.get("chunk_index"),
            "metadata": payload,
        }
        if with_vectors:
            entry["vector"] = point.vector
        results.append(entry)

    if top_p is not None:
        results = _apply_top_p(results, top_p)

    return RetrievalList(results[:top_k] if top_k is not None else results)


"""
from services.knowledge_base.retrieve import retrieve
from services.rag import high_embedding

# 1. Basic search (uses .env Qdrant client + default low_embedding)
results = retrieve("What is the refund policy?", top_k=5)
print("results: " + results)

# 2. With top_p nucleus filtering, minimum score, and folder/tag filters
results = retrieve(
    query="leave policy",
    collection_name="paviq_kb",
    top_k=5,
    top_p=0.85,
    score_threshold=0.35,
    folder_path="./demo",
    include_subfolders=True,
    tags=["hr", "policy"],
    deduplicate=True,
)
print(results.context())  # Ready-to-use LLM context string

# 3. With a custom embedder (e.g. Gemma 2 high_embedding)
results = retrieve(
    "enterprise security",
    top_k=3,
    embedder=lambda q: high_embedding(q, "gemma-2"),
)
"""
