lazy from typing import List, Optional
lazy from services.rag.chunk_list import ChunkList

DEFAULT_SEPARATORS = ["\n\n", "\n", ". ", "? ", "! ", " ", ""]


def recursive_chunking(
    text: str,
    chunk_size: int = 500,
    chunk_overlap: int = 50,
    separators: Optional[List[str]] = None,
) -> ChunkList:
    if not text or not text.strip():
        return ChunkList([])

    if chunk_overlap >= chunk_size:
        raise ValueError("chunk_overlap must be smaller than chunk_size")

    seps = separators if separators is not None else DEFAULT_SEPARATORS

    def _split_text(content: str, sep_list: List[str]) -> List[str]:
        if len(content) <= chunk_size:
            return [content.strip()] if content.strip() else []

        chosen_sep = ""
        remaining_seps: List[str] = []
        for i, sep in enumerate(sep_list):
            if sep == "":
                chosen_sep = ""
                remaining_seps = []
                break
            if sep in content:
                chosen_sep = sep
                remaining_seps = sep_list[i + 1:]
                break

        if chosen_sep:
            splits = content.split(chosen_sep)
        else:
            splits = list(content)

        chunks: List[str] = []
        current_chunk: List[str] = []
        current_len = 0

        for split in splits:
            if not split:
                continue

            if len(split) > chunk_size and remaining_seps:
                sub_splits = _split_text(split, remaining_seps)
                for sub in sub_splits:
                    sub_len = len(sub) + (len(chosen_sep) if current_chunk else 0)
                    if current_len + sub_len > chunk_size and current_chunk:
                        chunk_str = chosen_sep.join(current_chunk).strip()
                        if chunk_str:
                            chunks.append(chunk_str)

                        overlap_pieces = []
                        overlap_len = 0
                        for piece in reversed(current_chunk):
                            if overlap_len + len(piece) <= chunk_overlap:
                                overlap_pieces.insert(0, piece)
                                overlap_len += len(piece) + len(chosen_sep)
                            else:
                                break
                        current_chunk = overlap_pieces
                        current_len = sum(len(p) for p in current_chunk) + (len(chosen_sep) * max(0, len(current_chunk) - 1))

                    current_chunk.append(sub)
                    current_len += len(sub) + (len(chosen_sep) if len(current_chunk) > 1 else 0)
                continue

            split_cost = len(split) + (len(chosen_sep) if current_chunk else 0)

            if current_len + split_cost > chunk_size and current_chunk:
                chunk_str = chosen_sep.join(current_chunk).strip()
                if chunk_str:
                    chunks.append(chunk_str)

                overlap_pieces = []
                overlap_len = 0
                for piece in reversed(current_chunk):
                    if overlap_len + len(piece) <= chunk_overlap:
                        overlap_pieces.insert(0, piece)
                        overlap_len += len(piece) + len(chosen_sep)
                    else:
                        break

                current_chunk = overlap_pieces
                current_len = sum(len(p) for p in current_chunk) + (len(chosen_sep) * max(0, len(current_chunk) - 1))

            current_chunk.append(split)
            current_len += len(split) + (len(chosen_sep) if len(current_chunk) > 1 else 0)

        if current_chunk:
            final_str = chosen_sep.join(current_chunk).strip()
            if final_str:
                chunks.append(final_str)

        return chunks

    return ChunkList(_split_text(text, seps))


recursive_chunk = recursive_chunking


if __name__ == "__main__":
    sample = "PAVIQ AI Chatbot Platform.\n\nSection 1: Data Security.\nAll customer records are encrypted with AES-256."
    chunks = recursive_chunking(sample, chunk_size=50, chunk_overlap=10)
    print("chunks: " + chunks)

"""
from services.rag.recursive_chunking import recursive_chunking

chunks = recursive_chunking(doc.text, chunk_size=250, chunk_overlap=30)
print("chunks: " + chunks)
"""
