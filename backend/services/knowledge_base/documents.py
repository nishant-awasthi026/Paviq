"""Text out of uploaded files: plain text and Markdown, PDF, Word, Excel and PowerPoint."""
from __future__ import annotations

import io
from pathlib import Path
from typing import Callable, Dict, List

lazy import docx
lazy import openpyxl
lazy from pptx import Presentation
lazy from pypdf import PdfReader


def _text(data: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")  # never fails: every byte is a character


def _pdf(data: bytes) -> str:
    pages = (page.extract_text() or "" for page in PdfReader(io.BytesIO(data)).pages)
    return "\n\n".join(f"[Page {i}]\n{text.strip()}" for i, text in enumerate(pages, start=1) if text.strip())


def _rows(rows) -> List[str]:
    lines = []
    for row in rows:
        cells = [cell.text.strip() for cell in row.cells]
        if any(cells):
            lines.append(" | ".join(cells))
    return lines


def _docx(data: bytes) -> str:
    document = docx.Document(io.BytesIO(data))
    blocks = [p.text.strip() for p in document.paragraphs if p.text.strip()]
    for i, table in enumerate(document.tables, start=1):
        lines = _rows(table.rows)
        if lines:
            blocks.append(f"[Table {i}]\n" + "\n".join(lines))
    return "\n\n".join(blocks)


def _xlsx(data: bytes) -> str:
    workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    blocks = []
    try:
        for sheet in workbook.worksheets:
            lines = [
                " | ".join("" if cell is None else str(cell) for cell in row)
                for row in sheet.iter_rows(values_only=True)
                if any(cell is not None for cell in row)
            ]
            lines = [line for line in lines if line.strip()]
            if lines:
                blocks.append(f"[Sheet: {sheet.title}]\n" + "\n".join(lines))
    finally:
        workbook.close()
    return "\n\n".join(blocks)


def _pptx(data: bytes) -> str:
    slides = []
    for i, slide in enumerate(Presentation(io.BytesIO(data)).slides, start=1):
        parts: List[str] = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                parts.extend(p.text.strip() for p in shape.text_frame.paragraphs if p.text.strip())
            elif shape.has_table:
                lines = _rows(shape.table.rows)
                if lines:
                    parts.append("\n".join(lines))
        if parts:
            slides.append(f"[Slide {i}]\n" + "\n".join(parts))
    return "\n\n".join(slides)


EXTRACTORS: Dict[str, Callable[[bytes], str]] = {
    ".txt": _text, ".md": _text, ".markdown": _text,
    ".pdf": _pdf, ".docx": _docx, ".xlsx": _xlsx, ".pptx": _pptx,
}


def extract_text(filename: str, data: bytes) -> str:
    """The file's text. Raises ValueError for a format it can't read."""
    extension = Path(filename).suffix.lower()
    extractor = EXTRACTORS.get(extension)
    if extractor is None:
        raise ValueError(f"Unsupported file format '{extension}'. Supported formats: {', '.join(EXTRACTORS)}")
    return extractor(data).strip()
