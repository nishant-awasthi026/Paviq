lazy from typing import Any, List, Optional
lazy from services.knowledge_base.upsert import get_qdrant_client

COLLECTION_NAME = "paviq_kb"
EMBEDDING_SIZE = 384  # 384 for all-MiniLM-L6-v2 (low_embedding); 3584 for gemma-2 (high_embedding)

_INDEXED_KEYWORD_FIELDS = (
    "doc_id",
    "file_path",
    "folder_path",
    "folder_parts",
    "folder_ancestors",
    "root_folder",
    "tags",
    "embedding_model",
)


def _create_keyword_indexes(qdrant: Any, collection_name: str, fields: List[str]) -> None:
    from qdrant_client.models import PayloadSchemaType

    # Qdrant Cloud requires keyword indexes for filtered scroll, delete, and set_payload
    for field in fields:
        qdrant.create_payload_index(
            collection_name=collection_name,
            field_name=field,
            field_schema=PayloadSchemaType.KEYWORD,
        )


def create_qdrant_collection(
    collection_name: str = COLLECTION_NAME,
    embedding_size: int = EMBEDDING_SIZE,
    recreate: bool = False,
    client: Optional[Any] = None,
) -> str:
    """Create a Qdrant collection with vector config and keyword payload indexes."""
    from qdrant_client.models import Distance, VectorParams

    qdrant = client if client is not None else get_qdrant_client()

    if qdrant.collection_exists(collection_name):
        if not recreate:
            return collection_name
        qdrant.delete_collection(collection_name)

    qdrant.create_collection(
        collection_name=collection_name,
        vectors_config=VectorParams(size=embedding_size, distance=Distance.COSINE),
    )
    _create_keyword_indexes(qdrant, collection_name, list(_INDEXED_KEYWORD_FIELDS))
    return collection_name


def ensure_payload_indexes(collection_name: str, client: Optional[Any] = None) -> List[str]:
    """Add any keyword indexes an existing collection is missing. Returns the fields that were added.

    Use this on collections created by an older version of this module, before a field
    such as folder_ancestors was added to _INDEXED_KEYWORD_FIELDS.
    """
    qdrant = client if client is not None else get_qdrant_client()
    existing = set((qdrant.get_collection(collection_name).payload_schema or {}).keys())
    missing = [field for field in _INDEXED_KEYWORD_FIELDS if field not in existing]
    _create_keyword_indexes(qdrant, collection_name, missing)
    return missing


"""
from services.knowledge_base.create_qdrant_collection import create_qdrant_collection

# Create once (safe to re-run; skips if already exists)
create_qdrant_collection("paviq_kb", embedding_size=384)

# Or wipe and recreate from scratch
create_qdrant_collection("paviq_kb", embedding_size=384, recreate=True)
"""
