lazy from .recursive_chunking import recursive_chunking, recursive_chunk
lazy from .fixed_chunking import fixed_chunking, fixed_chunk
lazy from .semantic_chunking import semantic_chunking, semantic_chunk
lazy from .agentic_chunking import agentic_chunking, agentic_chunk
lazy from .late_chunking import late_chunking, late_chunk
lazy from .low_embedding import low_embedding, low_embed, EmbeddingList
lazy from .high_embedding import high_embedding, high_embed
lazy from .chunk_list import ChunkList

__all__ = [
    "recursive_chunking",
    "recursive_chunk",
    "fixed_chunking",
    "fixed_chunk",
    "semantic_chunking",
    "semantic_chunk",
    "agentic_chunking",
    "agentic_chunk",
    "late_chunking",
    "late_chunk",
    "low_embedding",
    "low_embed",
    "high_embedding",
    "high_embed",
    "EmbeddingList",
    "ChunkList",
]

"""
from services.rag import (
    recursive_chunking,
    fixed_chunking,
    semantic_chunking,
    agentic_chunking,
    late_chunking,
)

chunks = recursive_chunking(doc.text, chunk_size=250, chunk_overlap=30)
print("chunks: " + chunks)
"""
