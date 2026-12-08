"""Knowledge base: folders, uploaded files, pasted text, and the documents they become.

Uploading a file again (same name, same folder) replaces it, so there is no separate
replace route. Every route is a plain function: FastAPI runs it in its thread pool, so
embedding a large upload never blocks other requests.
"""
import json
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field

from routes import get_kb_manager
from services.auth.security import get_current_user
from services.knowledge_base.manager import KnowledgeBaseManager

router = APIRouter(prefix="/api/kb", tags=["Knowledge Base"])

User = Dict[str, Any]


class FolderCreateRequest(BaseModel):
    folder_path: str = Field(..., min_length=1)


class FolderRenameRequest(BaseModel):
    old_folder_path: str = Field(..., min_length=1)
    new_folder_path: str = Field(..., min_length=1)


class DumpItem(BaseModel):
    text: str = Field(..., min_length=1)
    title: Optional[str] = None


class KnowledgeDumpRequest(BaseModel):
    folder_path: str = ""
    tags: List[str] = Field(default_factory=list)
    dumps: List[Union[str, DumpItem]] = Field(..., min_length=1)


class DocumentTagsRequest(BaseModel):
    tags: List[str]


def _parse_tags(raw: Optional[str]) -> List[str]:
    """Tags from a form or query string: "a, b" or a JSON list."""
    text = (raw or "").strip()
    if text.startswith("["):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return [str(t).strip() for t in parsed if str(t).strip()]
        except json.JSONDecodeError:
            pass
    return [t.strip() for t in text.split(",") if t.strip()]


def _bad_request(exc: ValueError) -> HTTPException:
    return HTTPException(status_code=400, detail=str(exc))


@router.get("/folders")
def list_folders(user: User = Depends(get_current_user), kb: KnowledgeBaseManager = Depends(get_kb_manager)) -> Dict[str, Any]:
    return kb.list_folders(user["customer_id"])


@router.post("/folders")
def create_folder(
    body: FolderCreateRequest, user: User = Depends(get_current_user), kb: KnowledgeBaseManager = Depends(get_kb_manager)
) -> Dict[str, Any]:
    try:
        return kb.create_folder(user["customer_id"], body.folder_path)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.patch("/folders")
def rename_folder(
    body: FolderRenameRequest, user: User = Depends(get_current_user), kb: KnowledgeBaseManager = Depends(get_kb_manager)
) -> Dict[str, Any]:
    try:
        return kb.rename_folder(user["customer_id"], body.old_folder_path, body.new_folder_path)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.delete("/folders")
def delete_folder(
    folder_path: str = Query(..., min_length=1),
    user: User = Depends(get_current_user),
    kb: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    """Delete a folder, its subfolders and every document in them."""
    try:
        return kb.delete_folder(user["customer_id"], folder_path)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.post("/files")
def upload_files(
    files: List[UploadFile] = File(...),
    folder_path: str = Form(default=""),
    tags: Optional[str] = Form(default=None),
    user: User = Depends(get_current_user),
    kb: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    parsed_tags = _parse_tags(tags)
    results = []
    for upload in files:
        try:
            results.append(kb.upload_file(
                user["customer_id"], upload.filename or "untitled.txt", upload.file.read(), folder_path, parsed_tags
            ))
        except ValueError as exc:
            raise _bad_request(exc) from exc
    return {"files": len(results), "total_points": sum(r["points"] for r in results), "results": results}


@router.post("/dumps")
def dump_knowledge(
    body: KnowledgeDumpRequest, user: User = Depends(get_current_user), kb: KnowledgeBaseManager = Depends(get_kb_manager)
) -> Dict[str, Any]:
    items = [d if isinstance(d, str) else d.model_dump(exclude_none=True) for d in body.dumps]
    try:
        return kb.dump_knowledge(user["customer_id"], items, body.folder_path, body.tags)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@router.get("/documents")
def list_documents(
    folder_path: Optional[str] = Query(default=None),
    tags: Optional[str] = Query(default=None),
    user: User = Depends(get_current_user),
    kb: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    """Documents in a folder (and its subfolders), optionally only those with all the given tags."""
    customer_id = user["customer_id"]
    docs = kb.list_documents(customer_id, folder_path, _parse_tags(tags) or None)
    return {"customer_id": customer_id, "total": len(docs), "documents": docs}


@router.get("/documents/{doc_id}")
def get_document(doc_id: str, user: User = Depends(get_current_user), kb: KnowledgeBaseManager = Depends(get_kb_manager)) -> Dict[str, Any]:
    doc = kb.get_document(user["customer_id"], doc_id)
    if not doc["chunks"]:
        raise HTTPException(status_code=404, detail=f"Document '{doc_id}' not found")
    return doc


@router.patch("/documents/{doc_id}")
def update_document_tags(
    doc_id: str,
    body: DocumentTagsRequest,
    user: User = Depends(get_current_user),
    kb: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    doc = kb.update_document_tags(user["customer_id"], doc_id, body.tags)
    if not doc["chunks"]:
        raise HTTPException(status_code=404, detail=f"Document '{doc_id}' not found")
    return doc


@router.delete("/documents/{doc_id}")
def delete_document(doc_id: str, user: User = Depends(get_current_user), kb: KnowledgeBaseManager = Depends(get_kb_manager)) -> Dict[str, Any]:
    return kb.delete_document(user["customer_id"], doc_id)


@router.post("/reindex")
def reindex_knowledge_base(user: User = Depends(get_current_user), kb: KnowledgeBaseManager = Depends(get_kb_manager)) -> Dict[str, Any]:
    """Re-chunk and re-embed everything with the current settings."""
    return kb.reindex_knowledge_base(user["customer_id"])
