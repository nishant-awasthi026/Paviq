import json
from typing import Any, Dict, List, Optional, Union
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field, model_validator

from routes import get_kb_manager
from services.auth.security import get_current_user
from services.knowledge_base.manager import KnowledgeBaseManager

router = APIRouter(prefix="/api/kb", tags=["Knowledge Base"])


class FolderCreateRequest(BaseModel):
    folder_path: Optional[str] = None
    folder_name: Optional[str] = None

    @model_validator(mode="after")
    def resolve_folder(self) -> "FolderCreateRequest":
        target = (self.folder_path or self.folder_name or "").strip()
        if not target:
            raise ValueError("Provide folder_name or folder_path")
        self.folder_path = target
        return self


class FolderRenameRequest(BaseModel):
    old_folder_path: str = Field(..., min_length=1)
    new_folder_path: str = Field(..., min_length=1)


class DumpItem(BaseModel):
    text: str = Field(..., min_length=1)
    title: Optional[str] = None
    doc_id: Optional[str] = None
    folder_path: Optional[str] = None
    tags: Optional[List[str]] = None
    metadata: Dict[str, Any] = Field(default_factory=dict)


class KnowledgeDumpRequest(BaseModel):
    folder_path: str = ""
    tags: List[str] = Field(default_factory=list)
    custom_metadata: Dict[str, Any] = Field(default_factory=dict)
    dumps: List[Union[str, DumpItem]] = Field(..., min_length=1)


class DocumentUpdateRequest(BaseModel):
    tags: Optional[List[str]] = None
    folder_path: Optional[str] = None
    custom_metadata: Optional[Dict[str, Any]] = None


def _parse_tags_input(raw: Optional[str]) -> List[str]:
    if not raw or not raw.strip():
        return []
    text = raw.strip()
    if text.startswith("["):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return [str(t).strip() for t in parsed if str(t).strip()]
        except json.JSONDecodeError:
            pass
    return [t.strip() for t in text.split(",") if t.strip()]


@router.post("/folders")
def create_folder(
    body: FolderCreateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    try:
        return manager.create_folder(current_user["customer_id"], body.folder_path or "")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/folders")
def list_folders(
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    return manager.list_folders(current_user["customer_id"])


@router.patch("/folders")
def rename_folder(
    body: FolderRenameRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    try:
        return manager.rename_folder(
            customer_id=current_user["customer_id"],
            old_folder_path=body.old_folder_path,
            new_folder_path=body.new_folder_path,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/folders")
def delete_folder_query(
    folder_path: Optional[str] = Query(default=None),
    folder_name: Optional[str] = Query(default=None),
    include_subfolders: bool = Query(default=True),
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    target = (folder_path or folder_name or "").strip()
    if not target:
        raise HTTPException(status_code=400, detail="Provide folder_path or folder_name")
    try:
        return manager.delete_folder(
            customer_id=current_user["customer_id"],
            folder_path=target,
            include_subfolders=include_subfolders,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/folders/{folder_path:path}")
def delete_folder_by_path(
    folder_path: str,
    include_subfolders: bool = Query(default=True),
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    try:
        return manager.delete_folder(
            customer_id=current_user["customer_id"],
            folder_path=folder_path,
            include_subfolders=include_subfolders,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/files")
async def upload_files(
    files: List[UploadFile] = File(...),
    folder_path: str = Form(default=""),
    folder_name: str = Form(default=""),
    tags: Optional[str] = Form(default=None),
    custom_metadata: Optional[str] = Form(default=None),
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    parsed_tags = _parse_tags_input(tags)
    parsed_meta: Dict[str, Any] = {}
    if custom_metadata and custom_metadata.strip():
        try:
            parsed_meta = json.loads(custom_metadata)
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=400, detail="custom_metadata must be valid JSON") from exc

    target_folder = folder_path or folder_name
    customer_id = current_user["customer_id"]
    results: List[Dict[str, Any]] = []
    for upload in files:
        content = await upload.read()
        try:
            res = manager.upload_file(
                customer_id=customer_id,
                filename=upload.filename or "untitled.txt",
                content=content,
                folder_path=target_folder,
                tags=parsed_tags,
                custom_metadata=parsed_meta,
            )
            results.append(res)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "files": len(results),
        "total_points": sum(r.get("points", 0) for r in results),
        "results": results,
    }


@router.post("/dumps")
def dump_knowledge(
    body: KnowledgeDumpRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    items = [d if isinstance(d, str) else d.model_dump(exclude_none=True) for d in body.dumps]
    try:
        return manager.dump_knowledge(
            customer_id=current_user["customer_id"],
            dumps=items,
            folder_path=body.folder_path,
            tags=body.tags,
            custom_metadata=body.custom_metadata,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/documents")
def list_documents(
    folder_path: Optional[str] = Query(default=None),
    tags: Optional[str] = Query(default=None),
    include_subfolders: bool = Query(default=True),
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    customer_id = current_user["customer_id"]
    parsed_tags = _parse_tags_input(tags) if tags else None
    docs = manager.list_documents(
        customer_id=customer_id,
        folder_path=folder_path,
        tags=parsed_tags,
        include_subfolders=include_subfolders,
    )
    return {"customer_id": customer_id, "total": len(docs), "documents": docs}


@router.get("/documents/{doc_id}")
def get_document(
    doc_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    doc = manager.get_document(customer_id=current_user["customer_id"], doc_id=doc_id)
    if not doc["chunks"]:
        raise HTTPException(status_code=404, detail=f"Document '{doc_id}' not found")
    return doc


@router.put("/documents/{doc_id}")
async def replace_document_file(
    doc_id: str,
    file: UploadFile = File(...),
    folder_path: Optional[str] = Form(default=None),
    tags: Optional[str] = Form(default=None),
    custom_metadata: Optional[str] = Form(default=None),
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    customer_id = current_user["customer_id"]
    existing = manager.get_document(customer_id=customer_id, doc_id=doc_id)
    if not existing["chunks"]:
        raise HTTPException(status_code=404, detail=f"Document '{doc_id}' not found")

    parsed_tags = _parse_tags_input(tags) if tags is not None else existing.get("tags", [])
    target_folder = folder_path if folder_path is not None else existing.get("folder_path", "")
    parsed_meta: Dict[str, Any] = {}
    if custom_metadata and custom_metadata.strip():
        try:
            parsed_meta = json.loads(custom_metadata)
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=400, detail="custom_metadata must be valid JSON") from exc

    content = await file.read()
    try:
        return manager.upload_file(
            customer_id=customer_id,
            filename=file.filename or existing.get("file_name") or "untitled.txt",
            content=content,
            folder_path=target_folder,
            tags=parsed_tags,
            custom_metadata=parsed_meta,
            doc_id=doc_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/documents/{doc_id}")
def update_document(
    doc_id: str,
    body: DocumentUpdateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    customer_id = current_user["customer_id"]
    existing = manager.get_document(customer_id=customer_id, doc_id=doc_id)
    if not existing["chunks"]:
        raise HTTPException(status_code=404, detail=f"Document '{doc_id}' not found")
    return manager.update_document_metadata(
        customer_id=customer_id,
        doc_id=doc_id,
        tags=body.tags,
        folder_path=body.folder_path,
        custom_metadata=body.custom_metadata,
    )


@router.delete("/documents/{doc_id}")
def delete_document(
    doc_id: str,
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    return manager.delete_document(customer_id=current_user["customer_id"], doc_id=doc_id)


@router.post("/reindex")
def reindex_knowledge_base(
    current_user: Dict[str, Any] = Depends(get_current_user),
    manager: KnowledgeBaseManager = Depends(get_kb_manager),
) -> Dict[str, Any]:
    return manager.reindex_knowledge_base(current_user["customer_id"])
