"""Documents' chunks in Qdrant: the collection, its indexes, filters, writes and searches.

Each customer has one collection per embedding size. A point is one chunk of one document;
its payload holds the chunk's text and where the document sits (folder, tags). Point ids
come from the document id and the chunk's position, so writing a document again
overwrites its chunks in place.
"""
from __future__ import annotations

import math
import os
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any, Dict, Iterator, List, Optional, Sequence

import httpx
from qdrant_client import QdrantClient, models

# Qdrant Cloud refuses to filter on a field without an index
KEYWORD_FIELDS = ("doc_id", "folder_path", "folder_parts", "folder_ancestors", "tags", "embedding_model")
INTEGER_FIELDS = ("chunk_index",)
BATCH = 100        # points per upsert request
IDS_PER_UPDATE = 1000


def get_qdrant_client() -> QdrantClient:
    """A client for Qdrant_Cluster_Endpoint (or QDRANT_URL), with Qdrant_API (or QDRANT_API_KEY)."""
    url = os.getenv("Qdrant_Cluster_Endpoint") or os.getenv("QDRANT_URL")
    if not url:
        raise ValueError("Qdrant_Cluster_Endpoint is missing in .env")
    return QdrantClient(
        url=url,
        api_key=os.getenv("Qdrant_API") or os.getenv("QDRANT_API_KEY"),
        # A connection that fails to open (a slow TLS handshake, say) is tried once more.
        # Safe for every request: nothing has reached Qdrant yet.
        transport=httpx.HTTPTransport(retries=1),
    )


@lru_cache(maxsize=1)
def get_shared_qdrant_client() -> QdrantClient:
    """One client for the whole server process.

    It keeps its connections to Qdrant open, so a request doesn't pay for a new TCP and
    TLS handshake (and the client's version check) every time, as a fresh client would.
    """
    return get_qdrant_client()


# ---- Folders, tags and ids ------------------------------------------------------------
def clean_folder(path: Optional[str]) -> str:
    """'./hr\\policies/' -> 'hr/policies'."""
    text = str(path or "").replace("\\", "/").strip()
    while text.startswith("./"):
        text = text[2:]
    return "/".join(part for part in text.split("/") if part)


def folder_fields(path: Optional[str]) -> Dict[str, Any]:
    """The payload fields that place a chunk in a folder.

    folder_ancestors lists every prefix of the path ("hr", "hr/policies"), so a filter on it
    matches a folder and everything below it without catching same-named folders elsewhere.
    """
    folder = clean_folder(path)
    parts = folder.split("/") if folder else []
    return {
        "folder_path": folder,
        "folder_parts": parts,
        "folder_ancestors": ["/".join(parts[: i + 1]) for i in range(len(parts))],
    }


def clean_tags(tags: Optional[Sequence[str]]) -> List[str]:
    """Stripped, without blanks or repeats, in the order given."""
    return list(dict.fromkeys(tag for tag in (str(t).strip() for t in tags or ()) if tag))


def make_doc_id(source: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, source))


def _point_id(doc_id: str, chunk_index: int) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"{doc_id}:{chunk_index}"))


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def build_filter(
    doc_id: Optional[str] = None,
    folder_path: Optional[str] = None,
    include_subfolders: bool = True,
    tags: Optional[Sequence[str]] = None,
    embedding_model: Optional[str] = None,
    first_chunk: bool = False,
) -> Optional[models.Filter]:
    """Every condition given must hold; tags match when a chunk has any of them."""
    must: List[models.FieldCondition] = []

    def match(key: str, value: Any) -> None:
        must.append(models.FieldCondition(key=key, match=models.MatchValue(value=value)))

    if doc_id:
        match("doc_id", doc_id)
    folder = clean_folder(folder_path)
    if folder:
        match("folder_ancestors" if include_subfolders else "folder_path", folder)
    wanted = clean_tags(tags)
    if wanted:
        must.append(models.FieldCondition(key="tags", match=models.MatchAny(any=wanted)))
    if embedding_model:
        match("embedding_model", embedding_model)
    if first_chunk:
        match("chunk_index", 0)  # one point per document
    return models.Filter(must=must) if must else None


# ---- The collection ---------------------------------------------------------------------
def create_collection(client: Any, name: str, dimension: int) -> None:
    client.create_collection(
        collection_name=name,
        vectors_config=models.VectorParams(size=dimension, distance=models.Distance.COSINE),
    )
    add_missing_indexes(client, name, existing=())


def add_missing_indexes(client: Any, name: str, existing: Optional[Sequence[str]] = None) -> List[str]:
    """Create the payload indexes a collection lacks (one made by an older version). Returns them."""
    if existing is None:
        existing = list((client.get_collection(name).payload_schema or {}).keys())
    added = [field for field in KEYWORD_FIELDS + INTEGER_FIELDS if field not in existing]
    for field in added:
        client.create_payload_index(
            collection_name=name,
            field_name=field,
            field_schema=models.PayloadSchemaType.INTEGER if field in INTEGER_FIELDS else models.PayloadSchemaType.KEYWORD,
        )
    return added


# ---- Reading ------------------------------------------------------------------------------
def scroll(client: Any, name: str, flt: Optional[models.Filter] = None, payload: Any = True) -> Iterator[Any]:
    """Every matching point, page by page, without vectors."""
    offset = None
    while True:
        page, offset = client.scroll(
            collection_name=name, scroll_filter=flt, limit=256, offset=offset, with_payload=payload, with_vectors=False
        )
        yield from page
        if offset is None:
            return


def ids_by_folder(client: Any, name: str, flt: models.Filter) -> Dict[str, List[Any]]:
    """Matching point ids grouped by folder_path, all read before anything changes them."""
    groups: Dict[str, List[Any]] = defaultdict(list)
    for point in scroll(client, name, flt, payload=["folder_path"]):
        groups[(point.payload or {}).get("folder_path", "")].append(point.id)
    return groups


def set_payload_by_ids(client: Any, name: str, payload: Dict[str, Any], ids: Sequence[Any]) -> None:
    for start in range(0, len(ids), IDS_PER_UPDATE):
        client.set_payload(collection_name=name, payload=payload, points=list(ids[start : start + IDS_PER_UPDATE]))


def get_points(client: Any, name: str, doc_id: str, limit: int = 500) -> List[Any]:
    points, _ = client.scroll(
        collection_name=name, scroll_filter=build_filter(doc_id=doc_id), limit=limit, with_payload=True, with_vectors=False
    )
    return points


def _apply_top_p(results: List[Dict[str, Any]], top_p: float) -> List[Dict[str, Any]]:
    """The best results whose softmax-normalised scores add up to top_p."""
    if not results or top_p >= 1.0:
        return results
    best = max(r["score"] for r in results)
    weights = [math.exp(r["score"] - best) for r in results]
    total = sum(weights)
    cumulative = 0.0
    for count, weight in enumerate(weights, start=1):
        cumulative += weight / total
        if cumulative >= top_p:
            return results[:count]
    return results


def search(
    client: Any,
    name: str,
    vector: Sequence[float],
    *,
    top_k: Optional[int],
    top_p: Optional[float],
    max_candidates: int,
    score_threshold: Optional[float],
    flt: Optional[models.Filter],
    deduplicate: bool,
) -> List[Dict[str, Any]]:
    """The chunks closest to the vector: the top_k, or the top_p share of the score mass, or both."""
    # Fetch extra candidates when top_p or de-duplication may trim the list
    if top_k is None:
        limit = max(max_candidates, 20)
    elif top_p is not None or deduplicate:
        limit = max(top_k * 3, 20)
    else:
        limit = top_k
    response = client.query_points(
        collection_name=name,
        query=list(vector),
        query_filter=flt,
        limit=limit,
        score_threshold=score_threshold,
        with_payload=True,
        with_vectors=False,
    )
    results: List[Dict[str, Any]] = []
    seen: set = set()
    for point in response.points:
        payload = point.payload or {}
        text = payload.get("text", "")
        if deduplicate and text in seen:
            continue
        seen.add(text)
        results.append({
            "id": str(point.id),
            "score": float(point.score),
            "text": text,
            "doc_id": payload.get("doc_id"),
            "folder_path": payload.get("folder_path", ""),
            "tags": payload.get("tags", []),
            "file_name": payload.get("file_name"),
            "chunk_index": payload.get("chunk_index"),
        })
    if top_p is not None:
        results = _apply_top_p(results, top_p)
    return results[:top_k] if top_k is not None else results


# ---- Writing ------------------------------------------------------------------------------
def create_points(
    chunks: Sequence[str],
    vectors: Sequence[Sequence[float]],
    doc_id: Optional[str] = None,
    folder_path: str = "",
    tags: Optional[Sequence[str]] = None,
    metadata: Optional[Dict[str, Any]] = None,
    source_type: str = "text_dump",
) -> List[models.PointStruct]:
    if len(chunks) != len(vectors):
        raise ValueError(f"chunks ({len(chunks)}) and vectors ({len(vectors)}) differ in length")
    if not chunks:
        return []
    doc_id = doc_id or make_doc_id(f"{folder_path}:{chunks[0][:64]}")
    stamp = now_iso()
    base = {
        "created_at": stamp,
        **(metadata or {}),
        **folder_fields(folder_path),
        "doc_id": doc_id,
        "source_type": source_type,
        "total_chunks": len(chunks),
        "tags": clean_tags(tags),
        "updated_at": stamp,
    }
    return [
        models.PointStruct(id=_point_id(doc_id, i), vector=list(vector), payload={**base, "chunk_index": i, "text": chunk})
        for i, (chunk, vector) in enumerate(zip(chunks, vectors))
    ]


def upsert_points(client: Any, name: str, points: Sequence[Any]) -> int:
    for start in range(0, len(points), BATCH):
        client.upsert(collection_name=name, points=list(points[start : start + BATCH]))
    return len(points)


def write_document(client: Any, name: str, doc_id: str, points: Sequence[Any]) -> int:
    """Store a document's chunks in place of what was stored for doc_id.

    The new chunks overwrite the old ones (same ids), then old chunks past the new count are
    removed. The document stays searchable while it is rewritten.
    """
    count = upsert_points(client, name, points)
    stale = models.Filter(must=[
        models.FieldCondition(key="doc_id", match=models.MatchValue(value=doc_id)),
        models.FieldCondition(key="chunk_index", range=models.Range(gte=count)),
    ])
    client.delete(collection_name=name, points_selector=models.FilterSelector(filter=stale))
    return count


def delete_matching(client: Any, name: str, flt: models.Filter) -> None:
    client.delete(collection_name=name, points_selector=models.FilterSelector(filter=flt))


def backfill_folder_ancestors(client: Any, name: str) -> int:
    """Add folder_ancestors to points stored before that field existed. Returns how many changed.

    Folder filters match on folder_ancestors, so points without it are invisible to them.
    Safe to re-run: once every point has the field, it finds nothing to do.
    """
    missing = models.Filter(
        must=[models.IsEmptyCondition(is_empty=models.PayloadField(key="folder_ancestors"))],
        must_not=[models.IsEmptyCondition(is_empty=models.PayloadField(key="folder_parts"))],
    )
    groups = ids_by_folder(client, name, missing)
    for folder, ids in groups.items():
        set_payload_by_ids(client, name, {"folder_ancestors": folder_fields(folder)["folder_ancestors"]}, ids)
    return sum(len(ids) for ids in groups.values())
