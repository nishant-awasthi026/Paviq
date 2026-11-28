lazy import os
lazy from datetime import datetime, timezone
lazy from pathlib import Path
lazy from typing import Any, Dict, List, Optional, Union
lazy from pypdf import PdfReader
lazy import docx
lazy import openpyxl
lazy from pptx import Presentation


def _format_size(size_bytes: Union[int, float]) -> str:
    for unit in ["B", "KB", "MB", "GB"]:
        if size_bytes < 1024.0:
            if unit == "B":
                return f"{int(size_bytes)} B"
            return f"{size_bytes:.2f} {unit}"
        size_bytes /= 1024.0
    return f"{size_bytes:.2f} TB"


class LoadedDocument(dict):
    def __init__(self, text: str, metadata: Dict[str, Any]):
        super().__init__(text=text, metadata=metadata)

    @property
    def text(self) -> str:
        return self["text"]

    @property
    def metadata(self) -> Dict[str, Any]:
        return self["metadata"]

    def __repr__(self) -> str:
        file_name = self.metadata.get("file_name", "unknown")
        word_count = self.metadata.get("word_count", 0)
        return f"<LoadedDocument file='{file_name}' words={word_count} upload='{self.metadata.get('upload_timestamp')}'>"


def _extract_txt_or_md(path: Path) -> tuple[str, dict]:
    encodings = ["utf-8", "utf-8-sig", "latin-1", "cp1252"]
    for enc in encodings:
        try:
            with open(path, "r", encoding=enc) as f:
                content = f.read()
            line_count = len(content.splitlines())
            return content, {"line_count": line_count}
        except (UnicodeDecodeError, LookupError):
            continue
    with open(path, "rb") as f:
        content = f.read().decode("utf-8", errors="replace")
    return content, {"line_count": len(content.splitlines())}


def _extract_pdf(path: Path) -> tuple[str, dict]:
    reader = PdfReader(str(path))
    pages_text: List[str] = []
    for idx, page in enumerate(reader.pages):
        page_text = page.extract_text() or ""
        if page_text.strip():
            pages_text.append(f"[Page {idx + 1}]\n{page_text.strip()}")
    
    extracted = "\n\n".join(pages_text).strip()
    return extracted, {"total_pages": len(reader.pages)}


def _extract_docx(path: Path) -> tuple[str, dict]:
    doc = docx.Document(str(path))
    elements: List[str] = []

    for para in doc.paragraphs:
        if para.text.strip():
            elements.append(para.text.strip())

    for t_idx, table in enumerate(doc.tables):
        table_rows = []
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells]
            if any(cells):
                table_rows.append(" | ".join(cells))
        if table_rows:
            elements.append(f"[Table {t_idx + 1}]\n" + "\n".join(table_rows))

    extracted = "\n\n".join(elements).strip()
    return extracted, {"total_paragraphs": len(doc.paragraphs), "total_tables": len(doc.tables)}


def _extract_xlsx(path: Path) -> tuple[str, dict]:
    wb = openpyxl.load_workbook(str(path), read_only=True, data_only=True)
    sheet_blocks: List[str] = []

    for sheet_name in wb.sheetnames:
        sheet = wb[sheet_name]
        rows_text = []
        for row in sheet.iter_rows(values_only=True):
            if any(cell is not None for cell in row):
                row_str = " | ".join(str(cell) if cell is not None else "" for cell in row)
                if row_str.strip():
                    rows_text.append(row_str)
        if rows_text:
            sheet_blocks.append(f"[Sheet: {sheet_name}]\n" + "\n".join(rows_text))

    wb.close()
    extracted = "\n\n".join(sheet_blocks).strip()
    return extracted, {"sheets": wb.sheetnames, "total_sheets": len(wb.sheetnames)}


def _extract_pptx(path: Path) -> tuple[str, dict]:
    prs = Presentation(str(path))
    slides_text: List[str] = []

    for idx, slide in enumerate(prs.slides):
        slide_parts = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                for paragraph in shape.text_frame.paragraphs:
                    t = paragraph.text.strip()
                    if t:
                        slide_parts.append(t)
            elif shape.has_table:
                table_rows = []
                for row in shape.table.rows:
                    row_cells = [cell.text.strip() for cell in row.cells]
                    if any(row_cells):
                        table_rows.append(" | ".join(row_cells))
                if table_rows:
                    slide_parts.append("\n".join(table_rows))

        if slide_parts:
            slides_text.append(f"[Slide {idx + 1}]\n" + "\n".join(slide_parts))

    extracted = "\n\n".join(slides_text).strip()
    return extracted, {"total_slides": len(prs.slides)}


EXTRACTORS = {
    ".txt": _extract_txt_or_md,
    ".md": _extract_txt_or_md,
    ".markdown": _extract_txt_or_md,
    ".pdf": _extract_pdf,
    ".docx": _extract_docx,
    ".xlsx": _extract_xlsx,
    ".pptx": _extract_pptx,
}


def load_info(file_path: Union[str, Path]) -> LoadedDocument:
    path = Path(file_path).resolve()

    if not path.exists():
        raise FileNotFoundError(f"File not found: {path}")

    ext = path.suffix.lower()
    if ext not in EXTRACTORS:
        raise ValueError(
            f"Unsupported file format '{ext}'. Supported formats: {list(EXTRACTORS.keys())}"
        )

    now = datetime.now().astimezone()
    stat = path.stat()

    extractor = EXTRACTORS[ext]
    text, extra_meta = extractor(path)

    words = len(text.split()) if text else 0
    chars = len(text)

    metadata: Dict[str, Any] = {
        "file_name": path.name,
        "file_stem": path.stem,
        "file_path": str(path),
        "file_type": ext,
        "file_size_bytes": stat.st_size,
        "file_size_formatted": _format_size(stat.st_size),
        "upload_date": now.strftime("%Y-%m-%d"),
        "upload_time": now.strftime("%H:%M:%S"),
        "upload_timestamp": now.isoformat(),
        "word_count": words,
        "char_count": chars,
        **extra_meta,
    }

    return LoadedDocument(text=text, metadata=metadata)


if __name__ == "__main__":
    demo_file = Path(__file__).resolve().parent.parent.parent / "demo.docx"
    if demo_file.exists():
        doc = load_info(demo_file)
        print("text:\n" + doc.text[:200] + "...")
        print("metadata:", doc.metadata)

"""
from services.knowledge_base.load_info import load_info

doc = load_info("policy.pdf")

print(doc.text)
print(doc.metadata["upload_date"])
print(doc.metadata["upload_time"])
print(doc.metadata["file_size_formatted"])
"""
