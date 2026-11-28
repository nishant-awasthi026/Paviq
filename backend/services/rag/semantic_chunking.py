lazy import re
lazy from typing import List
lazy from services.rag.chunk_list import ChunkList


def _split_into_sentences(text: str) -> List[str]:
    pattern = r"(?<=[.!?])\s+(?=[A-Z0-9\"'])"
    raw_sentences = re.split(pattern, text.strip())
    sentences = [s.strip() for s in raw_sentences if s.strip()]
    return sentences if sentences else [text.strip()]


def semantic_chunking(
    text: str,
    max_chunk_size: int = 600,
    min_chunk_size: int = 150,
) -> ChunkList:
    if not text or not text.strip():
        return ChunkList([])

    paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
    chunks: List[str] = []
    current_chunk: List[str] = []
    current_len = 0

    for para in paragraphs:
        sentences = _split_into_sentences(para)
        for sentence in sentences:
            s_len = len(sentence)

            if current_len + s_len > max_chunk_size and current_len >= min_chunk_size:
                chunks.append(" ".join(current_chunk).strip())
                current_chunk = [sentence]
                current_len = s_len
            else:
                current_chunk.append(sentence)
                current_len += s_len + 1

        if current_len >= min_chunk_size:
            chunks.append(" ".join(current_chunk).strip())
            current_chunk = []
            current_len = 0

    if current_chunk:
        remaining = " ".join(current_chunk).strip()
        if remaining:
            chunks.append(remaining)

    return ChunkList(chunks)


semantic_chunk = semantic_chunking


if __name__ == "__main__":
    sample = "First sentence here. Second sentence follows. Third sentence goes here. New topic arrives now."
    chunks = semantic_chunking(sample, max_chunk_size=60, min_chunk_size=20)
    print("chunks: " + chunks)

"""
from services.rag.semantic_chunking import semantic_chunking

chunks = semantic_chunking(doc.text, max_chunk_size=250, min_chunk_size=50)
print("chunks: " + chunks)
"""
