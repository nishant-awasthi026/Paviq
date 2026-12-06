lazy import os
lazy import uuid
lazy from datetime import datetime, timezone
lazy from pathlib import Path
lazy from typing import Any, Callable, Dict, List, Optional, Sequence, Union

lazy from services.knowledge_base.load_info import load_info

_DEFAULT_ENV_PATH = Path(__file__).resolve().parents[2] / ".env"


def _load_env(env_path: Optional[Union[str, Path]] = None) -> None:
    """Load key=value pairs from .env into os.environ without external dependencies."""
    target = Path(env_path) if env_path else _DEFAULT_ENV_PATH
    if not target.is_file():
        return
    for raw_line in target.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key:
            os.environ.setdefault(key, value)


def get_qdrant_client(
    url: Optional[str] = None,
    api_key: Optional[str] = None,
    env_path: Optional[Union[str, Path]] = None,
) -> Any:
    """Create a QdrantClient using .env (Qdrant_Cluster_Endpoint, Qdrant_API)."""
    _load_env(env_path)
    resolved_url = url or os.getenv("Qdrant_Cluster_Endpoint") or os.getenv("QDRANT_URL")
    resolved_key = api_key or os.getenv("Qdrant_API") or os.getenv("QDRANT_API_KEY")
    if not resolved_url:
        raise ValueError("Qdrant_Cluster_Endpoint is missing in .env")

    try:
        from qdrant_client import QdrantClient
    except ImportError as exc:
        raise ImportError(
            "qdrant-client is required for upsert. Install with: uv pip install qdrant-client"
        ) from exc

    return QdrantClient(url=resolved_url, api_key=resolved_key)


def _resolve_client(client: Optional[Any]) -> Any:
    return client if client is not None else get_qdrant_client()


def _qdrant_models():
    try:
        from qdrant_client import models
    except ImportError as exc:
        raise ImportError(
            "qdrant-client is required for upsert. Install with: uv pip install qdrant-client"
        ) from exc
    return models


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_tags(tags: Optional[Sequence[str]]) -> List[str]:
    if not tags:
        return []
    seen = set()
    result: List[str] = []
    for tag in tags:
        clean = str(tag).strip()
        if clean and clean not in seen:
            seen.add(clean)
            result.append(clean)
    return result


def _parse_folder_hierarchy(folder_path: str = "") -> Dict[str, Any]:
    """Normalize nested folder paths into Qdrant-filterable hierarchy fields."""
    clean = str(folder_path or "").replace("\\", "/").strip()
    while clean.startswith("./"):
        clean = clean[2:]
    clean = clean.strip("/")
    parts = [p for p in clean.split("/") if p]
    return {
        "folder_path": "/".join(parts),
        "folder_parts": parts,
        # Every prefix of the path ("hr", "hr/policies", ...), so a folder filter can
        # match the folder and everything below it without catching same-named folders elsewhere.
        "folder_ancestors": ["/".join(parts[: i + 1]) for i in range(len(parts))],
        "root_folder": parts[0] if parts else "",
        "parent_folder": parts[-2] if len(parts) >= 2 else "",
        "folder_depth": len(parts),
    }


def _make_doc_id(source: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, source))


def _make_point_id(doc_id: str, chunk_index: int) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"{doc_id}:{chunk_index}"))


def _build_filter(
    doc_id: Optional[str] = None,
    file_path: Optional[str] = None,
    folder_path: Optional[str] = None,
    include_subfolders: bool = True,
):
    models = _qdrant_models()
    conditions = []

    if doc_id:
        conditions.append(
            models.FieldCondition(key="doc_id", match=models.MatchValue(value=doc_id))
        )
    if file_path:
        conditions.append(
            models.FieldCondition(
                key="file_path", match=models.MatchValue(value=str(Path(file_path)))
            )
        )
    if folder_path:
        hierarchy = _parse_folder_hierarchy(folder_path)
        if include_subfolders and hierarchy["folder_parts"]:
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

    if not conditions:
        raise ValueError("Provide at least one filter: doc_id, file_path, or folder_path")
    return models.Filter(must=conditions)


def create_points(
    chunks: Sequence[str],
    embeddings: Sequence[Sequence[float]],
    doc_id: Optional[str] = None,
    folder_path: str = "",
    tags: Optional[Sequence[str]] = None,
    custom_metadata: Optional[Dict[str, Any]] = None,
    source_type: str = "text_dump",
) -> List[Any]:
    """Build Qdrant PointStruct objects with folder hierarchy and metadata payload."""
    if len(chunks) != len(embeddings):
        raise ValueError(
            f"chunks ({len(chunks)}) and embeddings ({len(embeddings)}) length mismatch"
        )
    if not chunks:
        return []

    models = _qdrant_models()
    resolved_doc_id = doc_id or _make_doc_id(f"{folder_path}:{chunks[0][:64]}")
    hierarchy = _parse_folder_hierarchy(folder_path)
    clean_tags = _normalize_tags(tags)
    timestamp = _now_iso()
    extra = dict(custom_metadata or {})
    total = len(chunks)

    points = []
    for idx, (chunk, vector) in enumerate(zip(chunks, embeddings)):
        payload: Dict[str, Any] = {
            **extra,
            **hierarchy,
            "doc_id": resolved_doc_id,
            "source_type": source_type,
            "chunk_index": idx,
            "total_chunks": total,
            "text": chunk,
            "tags": clean_tags,
            "updated_at": timestamp,
        }
        payload.setdefault("created_at", timestamp)

        points.append(
            models.PointStruct(
                id=_make_point_id(resolved_doc_id, idx),
                vector=list(vector),
                payload=payload,
            )
        )
    return points


def upsert_points(
    client: Optional[Any],
    collection_name: str,
    points: Sequence[Any],
    batch_size: int = 100,
) -> int:
    """Upsert pre-built points to Qdrant in batches."""
    if not points:
        return 0
    qdrant = _resolve_client(client)
    for start in range(0, len(points), batch_size):
        qdrant.upsert(
            collection_name=collection_name,
            points=list(points[start : start + batch_size]),
        )
    return len(points)


def upsert_text_dumps(
    client: Any,
    collection_name: str,
    dumps: Sequence[Union[str, Dict[str, Any]]],
    chunker: Callable[[str], Sequence[str]],
    embedder: Callable[[Sequence[str]], Sequence[Sequence[float]]],
    folder_path: str = "",
    tags: Optional[Sequence[str]] = None,
    custom_metadata: Optional[Dict[str, Any]] = None,
    batch_size: int = 100,
) -> Dict[str, Any]:
    """Bulk-upsert raw text dumps or dict records ({text, doc_id, folder_path, tags, metadata}).

    Sending a doc_id that is already stored replaces that document's chunks.
    """
    total_points = 0
    doc_ids: List[str] = []

    for item in dumps:
        if isinstance(item, str):
            text = item
            item_doc_id = _make_doc_id(text[:128])
            item_folder = folder_path
            item_tags = tags
            item_meta = custom_metadata
        else:
            text = item["text"]
            item_doc_id = item.get("doc_id") or _make_doc_id(text[:128])
            item_folder = item.get("folder_path", folder_path)
            item_tags = item.get("tags", tags)
            item_meta = {**(custom_metadata or {}), **item.get("metadata", {})}

        chunks = list(chunker(text))
        if not chunks:
            continue
        vectors = embedder(chunks)
        points = create_points(
            chunks=chunks,
            embeddings=vectors,
            doc_id=item_doc_id,
            folder_path=item_folder,
            tags=item_tags,
            custom_metadata=item_meta,
            source_type="text_dump",
        )
        # Replace what was stored for this doc_id instead of adding to it: if the text now makes
        # fewer chunks (say, after a chunking change), the extra old chunks would stay searchable.
        # Deleting after embedding means a failed embed leaves the old version in place.
        delete_file(client, collection_name, doc_id=item_doc_id)
        total_points += upsert_points(client, collection_name, points, batch_size=batch_size)
        doc_ids.append(item_doc_id)

    return {"documents": len(doc_ids), "points": total_points, "doc_ids": doc_ids}


def upsert_file(
    client: Any,
    collection_name: str,
    file_path: Union[str, Path],
    chunker: Callable[[str], Sequence[str]],
    embedder: Callable[[Sequence[str]], Sequence[Sequence[float]]],
    doc_id: Optional[str] = None,
    folder_path: str = "",
    base_folder: Optional[Union[str, Path]] = None,
    tags: Optional[Sequence[str]] = None,
    custom_metadata: Optional[Dict[str, Any]] = None,
    batch_size: int = 100,
) -> Dict[str, Any]:
    """Load, chunk, embed, and upsert a single document file."""
    doc = load_info(file_path)
    resolved_path = Path(doc.metadata["file_path"])
    resolved_doc_id = doc_id or _make_doc_id(str(resolved_path))

    # Derive nested folder_path relative to base_folder when not explicitly set
    resolved_folder = folder_path
    if not resolved_folder and base_folder is not None:
        try:
            rel_parent = resolved_path.parent.relative_to(Path(base_folder).resolve())
            resolved_folder = "" if str(rel_parent) == "." else str(rel_parent)
        except ValueError:
            resolved_folder = ""

    chunks = list(chunker(doc.text))
    if not chunks:
        return {"doc_id": resolved_doc_id, "points": 0, "file": doc.metadata["file_name"]}

    vectors = embedder(chunks)
    merged_meta = {**doc.metadata, **(custom_metadata or {})}
    points = create_points(
        chunks=chunks,
        embeddings=vectors,
        doc_id=resolved_doc_id,
        folder_path=resolved_folder,
        tags=tags,
        custom_metadata=merged_meta,
        source_type="file",
    )
    count = upsert_points(client, collection_name, points, batch_size=batch_size)
    return {"doc_id": resolved_doc_id, "points": count, "file": doc.metadata["file_name"]}


def upsert_files(
    client: Any,
    collection_name: str,
    file_paths: Sequence[Union[str, Path]],
    chunker: Callable[[str], Sequence[str]],
    embedder: Callable[[Sequence[str]], Sequence[Sequence[float]]],
    base_folder: Optional[Union[str, Path]] = None,
    folder_path: str = "",
    tags: Optional[Sequence[str]] = None,
    custom_metadata: Optional[Dict[str, Any]] = None,
    batch_size: int = 100,
) -> Dict[str, Any]:
    """Bulk-upsert multiple files while preserving multi-folder hierarchy."""
    results = [
        upsert_file(
            client=client,
            collection_name=collection_name,
            file_path=fp,
            chunker=chunker,
            embedder=embedder,
            folder_path=folder_path,
            base_folder=base_folder,
            tags=tags,
            custom_metadata=custom_metadata,
            batch_size=batch_size,
        )
        for fp in file_paths
    ]
    return {
        "files": len(results),
        "points": sum(r["points"] for r in results),
        "results": results,
    }


def get_file_points(
    client: Optional[Any],
    collection_name: str,
    doc_id: Optional[str] = None,
    file_path: Optional[str] = None,
    folder_path: Optional[str] = None,
    include_subfolders: bool = True,
    limit: int = 100,
) -> List[Any]:
    """Read stored points matching a doc_id, file_path, or folder_path."""
    qdrant = _resolve_client(client)
    scroll_filter = _build_filter(doc_id, file_path, folder_path, include_subfolders)
    records, _ = qdrant.scroll(
        collection_name=collection_name,
        scroll_filter=scroll_filter,
        limit=limit,
        with_payload=True,
        with_vectors=False,
    )
    return records


def update_file_metadata(
    client: Optional[Any],
    collection_name: str,
    doc_id: str,
    tags: Optional[Sequence[str]] = None,
    folder_path: Optional[str] = None,
    custom_metadata: Optional[Dict[str, Any]] = None,
) -> None:
    """Update tags, folder hierarchy, or metadata on existing points without re-embedding."""
    qdrant = _resolve_client(client)
    payload: Dict[str, Any] = {"updated_at": _now_iso()}
    if tags is not None:
        payload["tags"] = _normalize_tags(tags)
    if folder_path is not None:
        payload.update(_parse_folder_hierarchy(folder_path))
    if custom_metadata:
        payload.update(custom_metadata)

    qdrant.set_payload(
        collection_name=collection_name,
        payload=payload,
        points=_build_filter(doc_id=doc_id),
    )


def update_file(
    client: Optional[Any],
    collection_name: str,
    file_path: Union[str, Path],
    chunker: Callable[[str], Sequence[str]],
    embedder: Callable[[Sequence[str]], Sequence[Sequence[float]]],
    doc_id: Optional[str] = None,
    folder_path: str = "",
    base_folder: Optional[Union[str, Path]] = None,
    tags: Optional[Sequence[str]] = None,
    custom_metadata: Optional[Dict[str, Any]] = None,
    batch_size: int = 100,
) -> Dict[str, Any]:
    """Replace an existing file's points cleanly (deletes old chunks before re-upserting)."""
    qdrant = _resolve_client(client)
    resolved_doc_id = doc_id or _make_doc_id(str(Path(file_path).resolve()))
    delete_file(qdrant, collection_name, doc_id=resolved_doc_id)
    return upsert_file(
        client=qdrant,
        collection_name=collection_name,
        file_path=file_path,
        chunker=chunker,
        embedder=embedder,
        doc_id=resolved_doc_id,
        folder_path=folder_path,
        base_folder=base_folder,
        tags=tags,
        custom_metadata=custom_metadata,
        batch_size=batch_size,
    )


def delete_file(
    client: Optional[Any],
    collection_name: str,
    doc_id: Optional[str] = None,
    file_path: Optional[str] = None,
) -> None:
    """Delete all points belonging to a file by doc_id or file_path."""
    models = _qdrant_models()
    _resolve_client(client).delete(
        collection_name=collection_name,
        points_selector=models.FilterSelector(
            filter=_build_filter(doc_id=doc_id, file_path=file_path)
        ),
    )


def backfill_folder_ancestors(
    client: Optional[Any],
    collection_name: str,
    page_size: int = 256,
) -> int:
    """Add folder_ancestors to points stored before that field existed. Returns how many were updated.

    Folder filters with include_subfolders match on folder_ancestors, so points without it are
    invisible to them. Safe to re-run: once every point has the field, it finds nothing to do.
    """
    models = _qdrant_models()
    qdrant = _resolve_client(client)
    # Points that sit in a folder (folder_parts not empty) but have no folder_ancestors yet
    missing_filter = models.Filter(
        must=[models.IsEmptyCondition(is_empty=models.PayloadField(key="folder_ancestors"))],
        must_not=[models.IsEmptyCondition(is_empty=models.PayloadField(key="folder_parts"))],
    )

    # Collect first, then update, so set_payload doesn't shift the pages being scrolled
    ids_by_folder: Dict[str, List[Any]] = {}
    offset = None
    while True:
        page, offset = qdrant.scroll(
            collection_name=collection_name,
            scroll_filter=missing_filter,
            limit=page_size,
            offset=offset,
            with_payload=["folder_path"],
            with_vectors=False,
        )
        for point in page:
            folder_path = (point.payload or {}).get("folder_path", "")
            ids_by_folder.setdefault(folder_path, []).append(point.id)
        if offset is None:
            break

    for folder_path, point_ids in ids_by_folder.items():
        qdrant.set_payload(
            collection_name=collection_name,
            payload={"folder_ancestors": _parse_folder_hierarchy(folder_path)["folder_ancestors"]},
            points=point_ids,
        )
    return sum(len(ids) for ids in ids_by_folder.values())


def delete_folder(
    client: Optional[Any],
    collection_name: str,
    folder_path: str,
    include_subfolders: bool = True,
) -> None:
    """Delete all points inside a folder (and optionally its subfolders)."""
    models = _qdrant_models()
    _resolve_client(client).delete(
        collection_name=collection_name,
        points_selector=models.FilterSelector(
            filter=_build_filter(
                folder_path=folder_path, include_subfolders=include_subfolders
            )
        ),
    )


def folder(
    action: str,
    folder_path: str,
    collection_name: str = "paviq_kb",
    embedding_size: int = 384,
    include_subfolders: bool = True,
    client: Optional[Any] = None,
) -> Any:
    """Simple folder manager: folder('create'|'list'|'delete', 'demo')."""
    from services.knowledge_base.create_qdrant_collection import create_qdrant_collection

    act = action.strip().lower()
    hierarchy = _parse_folder_hierarchy(folder_path)
    qdrant = _resolve_client(client)

    if act == "create":
        create_qdrant_collection(
            collection_name=collection_name,
            embedding_size=embedding_size,
            client=qdrant,
        )
        return hierarchy["folder_path"]
    if act in ("list", "read", "get"):
        return get_file_points(
            qdrant,
            collection_name,
            folder_path=hierarchy["folder_path"],
            include_subfolders=include_subfolders,
        )
    if act == "delete":
        delete_folder(
            qdrant,
            collection_name,
            folder_path=hierarchy["folder_path"],
            include_subfolders=include_subfolders,
        )
        return hierarchy["folder_path"]
    raise ValueError("action must be 'create', 'list', or 'delete'")


def upsert(
    folder_path: str,
    embeddings: Sequence[Sequence[float]],
    chunks: Optional[Sequence[str]] = None,
    doc: Optional[Any] = None,
    tags: Optional[Sequence[str]] = None,
    custom_metadata: Optional[Dict[str, Any]] = None,
    collection_name: str = "paviq_kb",
    client: Optional[Any] = None,
    batch_size: int = 100,
) -> Dict[str, Any]:
    """Upload pre-computed embeddings (and optional chunks/doc) into a Qdrant folder."""
    from services.knowledge_base.create_qdrant_collection import create_qdrant_collection

    if not embeddings:
        return {"folder": _parse_folder_hierarchy(folder_path)["folder_path"], "doc_id": None, "points": 0}

    qdrant = _resolve_client(client)
    create_qdrant_collection(
        collection_name=collection_name,
        embedding_size=len(embeddings[0]),
        client=qdrant,
    )

    texts = list(chunks) if chunks is not None else [""] * len(embeddings)
    doc_meta = dict(getattr(doc, "metadata", None) or {})
    merged_meta = {**doc_meta, **(custom_metadata or {})}
    doc_id = _make_doc_id(doc_meta["file_path"]) if "file_path" in doc_meta else None
    hierarchy = _parse_folder_hierarchy(folder_path)

    points = create_points(
        chunks=texts,
        embeddings=embeddings,
        doc_id=doc_id,
        folder_path=hierarchy["folder_path"],
        tags=tags,
        custom_metadata=merged_meta,
        source_type="file" if doc is not None else "text_dump",
    )
    count = upsert_points(qdrant, collection_name, points, batch_size=batch_size)
    resolved_id = points[0].payload["doc_id"] if points else doc_id
    return {"folder": hierarchy["folder_path"], "doc_id": resolved_id, "points": count}


"""
from services.rag import recursive_chunking, low_embedding
from services.knowledge_base.upsert import (
    get_qdrant_client,
    upsert_file,
    upsert_files,
    upsert_text_dumps,
    get_file_points,
    update_file_metadata,
    update_file,
    delete_file,
    delete_folder,
)

client = get_qdrant_client()  # Reads Qdrant_Cluster_Endpoint and Qdrant_API from .env
chunker = lambda text: recursive_chunking(text, chunk_size=250, chunk_overlap=30)
embedder = lambda chunks: low_embedding(chunks, "all-miniLM-L6-V2")

# 1. Upsert single file into nested folder hierarchy with tags
res = upsert_file(
    client, "paviq_kb", "test_data/policy.pdf",
    chunker=chunker, embedder=embedder,
    folder_path="hr/policies/2026", tags=["hr", "policy"],
    custom_metadata={"department": "HR", "access": "internal"},
)

# 2. Bulk upsert files preserving folder structure under test_data/
upsert_files(
    client, "paviq_kb", ["test_data/policy.pdf", "test_data/policy.docx"],
    chunker=chunker, embedder=embedder, base_folder="test_data", tags=["bulk"],
)

# 3. Bulk text dumps
upsert_text_dumps(
    client, "paviq_kb",
    [{"text": "Refunds are processed in 5 business days.", "tags": ["billing"]}],
    chunker=chunker, embedder=embedder, folder_path="support/faq",
)

# 4. Read, Update, Delete (CRUD)
points = get_file_points(client, "paviq_kb", doc_id=res["doc_id"])
update_file_metadata(client, "paviq_kb", doc_id=res["doc_id"], tags=["hr", "updated"])
update_file(client, "paviq_kb", "test_data/policy.pdf", chunker=chunker, embedder=embedder, doc_id=res["doc_id"])
delete_file(client, "paviq_kb", doc_id=res["doc_id"])
delete_folder(client, "paviq_kb", folder_path="hr/policies", include_subfolders=True)
"""
