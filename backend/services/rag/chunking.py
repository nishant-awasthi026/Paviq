"""Splitting a document's text into chunks, five ways. Sizes are in characters."""
from __future__ import annotations

import re
from typing import Callable, List, Optional, Sequence

DEFAULT_SEPARATORS = ["\n\n", "\n", ". ", "? ", "! ", " ", ""]


def _merge(pieces: Sequence[str], sep: str, size: int, overlap: int) -> List[str]:
    """Join pieces into chunks of at most `size`, each starting with the last `overlap` of the one before.

    A sliding window: pieces enter at the end; when the next one doesn't fit, the window is
    emitted and only its tail (up to `overlap` characters) stays. Lengths are kept running,
    so every piece is measured once.
    """
    chunks: List[str] = []
    window: List[str] = []
    length = 0  # of sep.join(window)
    for piece in pieces:
        if window and length + len(sep) + len(piece) > size:
            text = sep.join(window).strip()
            if text:
                chunks.append(text)
            kept = 0  # sum of len(p) + len(sep) over the tail kept
            start = len(window)
            while start and kept + len(window[start - 1]) <= overlap:
                start -= 1
                kept += len(window[start]) + len(sep)
            window = window[start:]
            length = kept - len(sep) if window else 0
        length += len(piece) + (len(sep) if window else 0)
        window.append(piece)
    text = sep.join(window).strip()
    if text:
        chunks.append(text)
    return chunks


def recursive_chunking(
    text: str, chunk_size: int = 500, chunk_overlap: int = 50, separators: Optional[List[str]] = None
) -> List[str]:
    """Split on paragraphs, then lines, sentences and words, going finer only where a piece is too long."""
    if not text or not text.strip():
        return []
    if chunk_overlap >= chunk_size:
        raise ValueError("chunk_overlap must be smaller than chunk_size")

    def split(content: str, seps: List[str]) -> List[str]:
        if len(content) <= chunk_size:
            return [content.strip()] if content.strip() else []
        sep, finer = "", []
        for i, candidate in enumerate(seps):
            if candidate == "":
                break
            if candidate in content:
                sep, finer = candidate, seps[i + 1 :]
                break
        pieces: List[str] = []
        for part in content.split(sep) if sep else list(content):
            if part:
                pieces.extend(split(part, finer) if len(part) > chunk_size and finer else [part])
        return _merge(pieces, sep, chunk_size, chunk_overlap)

    return split(text, DEFAULT_SEPARATORS if separators is None else separators)


def fixed_chunking(text: str, chunk_size: int = 500, chunk_overlap: int = 50) -> List[str]:
    """Windows of chunk_size characters (whitespace collapsed), cut at the last space where there is one."""
    if not text or not text.strip():
        return []
    if chunk_overlap >= chunk_size:
        raise ValueError("chunk_overlap must be smaller than chunk_size")
    clean = " ".join(text.split())
    chunks: List[str] = []
    start = 0
    while start < len(clean):
        end = start + chunk_size
        if end >= len(clean):
            tail = clean[start:].strip()
            if tail:
                chunks.append(tail)
            break
        space = clean.rfind(" ", start, end)
        if space > start:
            chunk = clean[start:space].strip()
            # Step back by the overlap, but always move forward: a space near the start
            # would otherwise send the window back to where it began, forever
            nxt = space + 1 - chunk_overlap
            start = nxt if nxt > start else space + 1
        else:
            chunk = clean[start:end].strip()
            start = end - chunk_overlap
        if chunk:
            chunks.append(chunk)
    return chunks


def _sentences(text: str) -> List[str]:
    parts = [s.strip() for s in re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"'])", text.strip()) if s.strip()]
    return parts or [text.strip()]


def semantic_chunking(text: str, max_chunk_size: int = 600, min_chunk_size: int = 150) -> List[str]:
    """Whole sentences, a paragraph at a time, ending a chunk at a paragraph once it is big enough."""
    if not text or not text.strip():
        return []
    chunks: List[str] = []
    current: List[str] = []
    length = 0
    for paragraph in (p.strip() for p in text.split("\n\n")):
        if not paragraph:
            continue
        for sentence in _sentences(paragraph):
            if length + len(sentence) > max_chunk_size and length >= min_chunk_size:
                chunks.append(" ".join(current).strip())
                current, length = [sentence], len(sentence)
            else:
                current.append(sentence)
                length += len(sentence) + 1
        if length >= min_chunk_size:
            chunks.append(" ".join(current).strip())
            current, length = [], 0
    if current and " ".join(current).strip():
        chunks.append(" ".join(current).strip())
    return chunks


def late_chunking(text: str, chunk_size: int = 500, chunk_overlap: int = 50) -> List[str]:
    """Whole lines, overlapping by the last lines that fit in chunk_overlap."""
    lines = [line.strip() for line in (text or "").split("\n") if line.strip()]
    return _merge(lines, "\n", chunk_size, chunk_overlap)


_HEADER = re.compile(r"^(#+|\[Page|\d+[\.\)]|[A-Z\s]{4,}:)", re.IGNORECASE)


def agentic_chunking(
    text: str, max_chunk_size: int = 800, llm_caller: Optional[Callable[[str], str]] = None
) -> List[str]:
    """Let the model choose the chunks; without one, or if it returns nothing, split at headings."""
    if not text or not text.strip():
        return []
    if llm_caller is not None:
        response = llm_caller(
            f"Break the following text into self-contained, context-rich chunks under {max_chunk_size} "
            f"characters each. Return them separated by '===CHUNK===':\n\n{text}"
        )
        chunks = [c.strip() for c in response.split("===CHUNK===") if c.strip()]
        if chunks:
            return chunks

    chunks = []
    block: List[str] = []
    header = ""
    length = 0

    def emit() -> None:
        body = "\n".join(block).strip()
        chunks.append(f"{header}\n{body}" if header and not body.startswith(header) else body)

    for line in (raw.strip() for raw in text.splitlines()):
        if not line:
            continue
        if _HEADER.match(line) and block:
            emit()
            block, length = [line], len(line)
            header = line if line.startswith("#") or line.endswith(":") else ""
        elif length + len(line) > max_chunk_size and block:
            emit()
            block, length = [line], len(line)
        else:
            block.append(line)
            length += len(line) + 1
    if block:
        emit()
    return chunks
