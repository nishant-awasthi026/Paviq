lazy import re
lazy from typing import Callable, List, Optional
lazy from services.rag.chunk_list import ChunkList


def agentic_chunking(
    text: str,
    max_chunk_size: int = 800,
    llm_caller: Optional[Callable[[str], str]] = None,
) -> ChunkList:
    if not text or not text.strip():
        return ChunkList([])

    if llm_caller is not None:
        prompt = (
            f"Break the following text into self-contained, context-rich chunks "
            f"under {max_chunk_size} characters each. Return them separated by '===CHUNK===':\n\n{text}"
        )
        response = llm_caller(prompt)
        chunks = [c.strip() for c in response.split("===CHUNK===") if c.strip()]
        if chunks:
            return ChunkList(chunks)

    lines = text.splitlines()
    chunks: List[str] = []
    current_block: List[str] = []
    current_header = ""
    current_len = 0

    header_pattern = re.compile(r"^(#+|\[Page|\d+[\.\)]|[A-Z\s]{4,}:)", re.IGNORECASE)

    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue

        is_header = bool(header_pattern.match(stripped))

        if is_header and current_block:
            chunk_body = "\n".join(current_block).strip()
            if current_header and not chunk_body.startswith(current_header):
                chunk_body = f"{current_header}\n{chunk_body}"
            chunks.append(chunk_body)
            current_block = [stripped]
            current_header = stripped if stripped.startswith("#") or stripped.endswith(":") else ""
            current_len = len(stripped)
            continue

        if current_len + len(stripped) > max_chunk_size and current_block:
            chunk_body = "\n".join(current_block).strip()
            if current_header and not chunk_body.startswith(current_header):
                chunk_body = f"{current_header}\n{chunk_body}"
            chunks.append(chunk_body)
            current_block = [stripped]
            current_len = len(stripped)
        else:
            current_block.append(stripped)
            current_len += len(stripped) + 1

    if current_block:
        chunk_body = "\n".join(current_block).strip()
        if current_header and not chunk_body.startswith(current_header):
            chunk_body = f"{current_header}\n{chunk_body}"
        chunks.append(chunk_body)

    return ChunkList(chunks)


agentic_chunk = agentic_chunking


if __name__ == "__main__":
    sample = "# Title\nFirst paragraph under title.\n\n# Section Two\nSecond paragraph content."
    chunks = agentic_chunking(sample, max_chunk_size=50)
    print("chunks: " + chunks)

"""
from services.rag.agentic_chunking import agentic_chunking

chunks = agentic_chunking(doc.text, max_chunk_size=250, llm_caller=None)
print("chunks: " + chunks)
"""
