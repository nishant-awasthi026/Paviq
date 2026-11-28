lazy from typing import List
lazy from services.rag.chunk_list import ChunkList


def fixed_chunking(
    text: str,
    chunk_size: int = 500,
    chunk_overlap: int = 50,
) -> ChunkList:
    if not text or not text.strip():
        return ChunkList([])

    if chunk_overlap >= chunk_size:
        raise ValueError("chunk_overlap must be smaller than chunk_size")

    clean_text = " ".join(text.split())
    if len(clean_text) <= chunk_size:
        return ChunkList([clean_text])

    chunks: List[str] = []
    start = 0
    text_len = len(clean_text)

    while start < text_len:
        end = start + chunk_size

        if end >= text_len:
            chunk = clean_text[start:].strip()
            if chunk:
                chunks.append(chunk)
            break

        space_idx = clean_text.rfind(" ", start, end)
        if space_idx > start:
            chunk = clean_text[start:space_idx].strip()
            start = space_idx + 1 - chunk_overlap
        else:
            chunk = clean_text[start:end].strip()
            start = end - chunk_overlap

        if chunk:
            chunks.append(chunk)

        if start < 0:
            start = 0

    return ChunkList(chunks)


fixed_chunk = fixed_chunking


if __name__ == "__main__":
    sample = "PAVIQ AI Chatbot Platform provides automated RAG workflows for enterprise support and docs."
    chunks = fixed_chunking(sample, chunk_size=40, chunk_overlap=10)
    print("chunks: " + chunks)

"""
from services.rag.fixed_chunking import fixed_chunking

chunks = fixed_chunking(doc.text, chunk_size=250, chunk_overlap=30)
print("chunks: " + chunks)
"""
