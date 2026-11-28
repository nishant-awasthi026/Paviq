lazy from typing import Any, Optional
lazy from services.knowledge_base.upsert import get_qdrant_client

COLLECTION_NAME = "paviq_kb"
EMBEDDING_SIZE = 384  # 384 for all-MiniLM-L6-v2 (low_embedding); 3584 for gemma-2 (high_embedding)

_INDEXED_KEYWORD_FIELDS = (
    "doc_id",
    "file_path",
    "folder_path",
    "folder_parts",
    "root_folder",
    "tags",
)


def create_qdrant_collection(
    collection_name: str = COLLECTION_NAME,
    embedding_size: int = EMBEDDING_SIZE,
    recreate: bool = False,
    client: Optional[Any] = None,
) -> str:
    """Create a Qdrant collection with vector config and keyword payload indexes."""
    from qdrant_client.models import Distance, PayloadSchemaType, VectorParams

    qdrant = client if client is not None else get_qdrant_client()

    if qdrant.collection_exists(collection_name):
        if not recreate:
            return collection_name
        qdrant.delete_collection(collection_name)

    qdrant.create_collection(
        collection_name=collection_name,
        vectors_config=VectorParams(size=embedding_size, distance=Distance.COSINE),
    )

    # Qdrant Cloud requires keyword indexes for filtered scroll, delete, and set_payload
    for field in _INDEXED_KEYWORD_FIELDS:
        qdrant.create_payload_index(
            collection_name=collection_name,
            field_name=field,
            field_schema=PayloadSchemaType.KEYWORD,
        )

    return collection_name


"""
from services.knowledge_base.create_qdrant_collection import create_qdrant_collection

# Create once (safe to re-run; skips if already exists)
create_qdrant_collection("paviq_kb", embedding_size=384)

# Or wipe and recreate from scratch
create_qdrant_collection("paviq_kb", embedding_size=384, recreate=True)
"""
