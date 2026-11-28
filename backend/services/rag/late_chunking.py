lazy from typing import Any, Dict, List, Tuple
lazy from services.rag.chunk_list import ChunkList


def late_chunking(
    text: str,
    chunk_size: int = 500,
    chunk_overlap: int = 50,
) -> ChunkList:
    if not text or not text.strip():
        return ChunkList([])

    lines = [line.strip() for line in text.split("\n") if line.strip()]
    chunks: List[str] = []
    current_span: List[str] = []
    current_len = 0

    for line in lines:
        line_len = len(line)

        if current_len + line_len > chunk_size and current_span:
            chunks.append("\n".join(current_span).strip())

            overlap_span = []
            overlap_len = 0
            for prev in reversed(current_span):
                if overlap_len + len(prev) <= chunk_overlap:
                    overlap_span.insert(0, prev)
                    overlap_len += len(prev) + 1
                else:
                    break

            current_span = overlap_span
            current_len = sum(len(s) for s in current_span) + len(current_span)

        current_span.append(line)
        current_len += line_len + 1

    if current_span:
        chunks.append("\n".join(current_span).strip())

    return ChunkList(chunks)


late_chunk = late_chunking


if __name__ == "__main__":
    sample = "Line 1 in document.\nLine 2 in document.\nLine 3 in document.\nLine 4 in document."
    chunks = late_chunking(sample, chunk_size=40, chunk_overlap=15)
    print("chunks: " + chunks)

"""
from services.rag.late_chunking import late_chunking

chunks = late_chunking(doc.text, chunk_size=250, chunk_overlap=30)
print("chunks: " + chunks)
"""
