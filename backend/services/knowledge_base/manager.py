"""The knowledge base behind the studio: folders, documents, RAG settings and retrieval.

Documents live in Qdrant (see vectors.py). Uploaded files are also kept on disk, and every
document has a small JSON manifest next to them, so the whole knowledge base can be
re-chunked and re-embedded when the settings change (reindex).
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Tuple, Union

from services.knowledge_base import vectors
from services.knowledge_base.documents import extract_text
from services.knowledge_base.vectors import build_filter, clean_folder, clean_tags, make_doc_id
from services.llm.groq_client import GroqLLMService
from services.rag.config import (
    CustomerStore,
    RAGConfig,
    get_chunker,
    get_collection_name,
    get_embedder,
    get_embedding_model_info,
    safe_id,
)
from services.rag.system_prompt import generate_auto_system_prompt, resolve_system_prompt

_RETRIEVAL_STRATEGY_FIELDS = ("strategy", "top_k", "top_p")
_AUTO_PROMPT_INPUTS = ("name", "role", "tone")
MAX_FOLDERS = 10_000


def _merge_config_updates(current: Dict[str, Any], updates: Dict[str, Any]) -> Dict[str, Any]:
    """Apply a partial config update. Fields not sent keep their saved values, inside nested sections too."""
    merged = dict(current)
    for key, value in updates.items():
        if value is None:
            continue  # a top-level null means "leave unchanged"
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            section = {**merged[key], **value}
            if key == "retrieval" and any(f in value for f in _RETRIEVAL_STRATEGY_FIELDS):
                # strategy, top_k and top_p only make sense together: take all three from the update,
                # so RetrievalConfig can infer the strategy from whichever of top_k / top_p was sent
                for field in _RETRIEVAL_STRATEGY_FIELDS:
                    section[field] = value.get(field)
            merged[key] = section
        else:
            merged[key] = value
    return merged


def _folder_tree(paths: Sequence[str]) -> List[Dict[str, Any]]:
    """['a', 'a/b', 'c'] -> nested {name, path, children} nodes, sorted by name."""
    root: Dict[str, Any] = {}
    for path in paths:
        node = root
        for part in path.split("/"):
            node = node.setdefault(part, {})

    def nodes(tree: Dict[str, Any], prefix: str) -> List[Dict[str, Any]]:
        return [
            {"name": name, "path": f"{prefix}{name}", "children": nodes(tree[name], f"{prefix}{name}/")}
            for name in sorted(tree)
        ]

    return nodes(root, "")


def _under(folder: str, root: str) -> bool:
    return folder == root or folder.startswith(f"{root}/")


class KnowledgeBaseManager:
    def __init__(
        self,
        store: Optional[CustomerStore] = None,
        uploads_dir: Optional[Path] = None,
        client_factory: Optional[Callable[[], Any]] = None,
        llm_service: Optional[GroqLLMService] = None,
    ) -> None:
        self.store = store or CustomerStore()
        self.uploads_dir = Path(uploads_dir or Path(__file__).resolve().parents[2] / "data" / "uploads")
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self._client_factory = client_factory or vectors.get_shared_qdrant_client
        self.llm_service = llm_service or GroqLLMService()
        # Collections known to exist and brought up to date in this process. The app never
        # deletes a collection, so after the first check no request asks Qdrant again.
        self._ready: set[str] = set()

    # ---- Qdrant -------------------------------------------------------------------------
    def _get_client(self) -> Any:
        return self._client_factory()

    def ping_vector_store(self) -> None:
        """Raise a qdrant-client error unless Qdrant answers."""
        self._get_client().get_collections()

    def _collection_for(self, customer_id: str, cfg: Optional[RAGConfig] = None) -> Tuple[str, int, RAGConfig]:
        cfg = cfg or self.store.get_config(customer_id)
        info = get_embedding_model_info(cfg.embedding_model)
        return get_collection_name(customer_id, cfg.embedding_model), int(info["dimension"]), cfg

    def _has_collection(self, client: Any, name: str) -> bool:
        """Whether the collection exists. The first time, a collection made by an older version
        gets its missing indexes and folder_ancestors (folder filters rely on both)."""
        if name in self._ready:
            return True
        if not client.collection_exists(name):
            return False
        vectors.add_missing_indexes(client, name)
        vectors.backfill_folder_ancestors(client, name)
        self._ready.add(name)
        return True

    def _ensure_collection(self, client: Any, name: str, dimension: int) -> None:
        if not self._has_collection(client, name):
            vectors.create_collection(client, name, dimension)
            self._ready.add(name)

    def _safe_llm_caller(self, model: Optional[str] = None) -> Optional[Callable[[str], str]]:
        if not self.llm_service.is_configured():
            return None

        def call(prompt: str) -> str:
            try:
                return self.llm_service.complete(prompt=prompt, model=model, temperature=0.2)
            except Exception:
                return ""

        return call

    # ---- Files and manifests on disk --------------------------------------------------------
    def _customer_dir(self, customer_id: str) -> Path:
        return self.uploads_dir / safe_id(customer_id)

    def _manifest_dir(self, customer_id: str, kind: str) -> Path:
        """kind: "_file_manifests" (uploaded files) or "_dumps" (pasted text)."""
        path = self._customer_dir(customer_id) / kind
        path.mkdir(parents=True, exist_ok=True)
        return path

    def _manifests(self, customer_id: str) -> Iterator[Tuple[Path, Dict[str, Any]]]:
        for kind in ("_file_manifests", "_dumps"):
            for path in self._manifest_dir(customer_id, kind).glob("*.json"):
                yield path, json.loads(path.read_text(encoding="utf-8"))

    def _save_manifest(self, customer_id: str, kind: str, doc_id: str, record: Dict[str, Any]) -> None:
        (self._manifest_dir(customer_id, kind) / f"{doc_id}.json").write_text(json.dumps(record, indent=2), encoding="utf-8")

    # ---- Writing documents -----------------------------------------------------------------
    def _writer(self, customer_id: str) -> Tuple[Callable[..., int], Dict[str, str]]:
        """A function that chunks, embeds and stores one document with the current settings,
        and a summary of those settings for the response."""
        collection, dimension, cfg = self._collection_for(customer_id)
        client = self._get_client()
        self._ensure_collection(client, collection, dimension)
        llm = self._safe_llm_caller(cfg.llm_model) if cfg.chunking.strategy == "agentic" else None
        chunker = get_chunker(cfg.chunking, llm_caller=llm)
        embedder, _, model = get_embedder(cfg.embedding_model)

        def write(doc_id: str, text: str, folder: str, tags: Any, metadata: Dict[str, Any], source_type: str) -> int:
            chunks = list(chunker(text))
            points = vectors.create_points(
                chunks, embedder(chunks) if chunks else [], doc_id, folder, tags,
                # embedding_model lets a search skip vectors made by another model of the same size
                {**metadata, "embedding_model": model}, source_type,
            )
            return vectors.write_document(client, collection, doc_id, points)

        return write, {"collection": collection, "chunking_strategy": cfg.chunking.strategy, "embedding_model": model}

    def upload_file(
        self, customer_id: str, filename: str, content: bytes, folder_path: str = "", tags: Optional[Sequence[str]] = None
    ) -> Dict[str, Any]:
        name = Path(filename).name or "untitled.txt"
        text = extract_text(name, content)  # an unreadable format fails before anything is stored
        folder = clean_folder(folder_path)
        path = (self._customer_dir(customer_id) / folder / name).resolve()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        if folder:
            self.store.add_folder(customer_id, folder)

        write, summary = self._writer(customer_id)
        doc_id = make_doc_id(str(path))  # uploading the same file again replaces it
        points = write(doc_id, text, folder, tags, {"file_name": name, "file_path": str(path)}, "file")
        record = {"doc_id": doc_id, "file_path": str(path), "folder_path": folder, "tags": clean_tags(tags)}
        self._save_manifest(customer_id, "_file_manifests", doc_id, record)
        return {"doc_id": doc_id, "points": points, "file": name, "folder_path": folder, "tags": record["tags"], **summary}

    def dump_knowledge(
        self,
        customer_id: str,
        dumps: Sequence[Union[str, Dict[str, Any]]],
        folder_path: str = "",
        tags: Optional[Sequence[str]] = None,
    ) -> Dict[str, Any]:
        """Store pasted text. A dump with the same title (or, untitled, the same start) replaces it."""
        folder = clean_folder(folder_path)
        if folder:
            self.store.add_folder(customer_id, folder)
        write, summary = self._writer(customer_id)
        doc_ids: List[str] = []
        total = 0
        for item in dumps:
            text = item if isinstance(item, str) else item["text"]
            if not text.strip():
                continue
            title = None if isinstance(item, str) else item.get("title")
            doc_id = make_doc_id(f"{customer_id}:{folder}:{title or text[:128]}")
            metadata = {"file_name": title} if title else {}
            points = write(doc_id, text, folder, tags, metadata, "text_dump")
            record = {"text": text, "doc_id": doc_id, "folder_path": folder, "tags": clean_tags(tags), "metadata": metadata}
            if title:
                record["title"] = title
            self._save_manifest(customer_id, "_dumps", doc_id, record)
            doc_ids.append(doc_id)
            total += points
        return {"documents": len(doc_ids), "points": total, "doc_ids": doc_ids, **summary}

    def reindex_knowledge_base(self, customer_id: str) -> Dict[str, Any]:
        """Re-chunk and re-embed every stored file and dump with the current settings."""
        write, summary = self._writer(customer_id)
        files = dumps = total = 0
        for path, record in list(self._manifests(customer_id)):
            folder, tags = record.get("folder_path", ""), record.get("tags")
            if path.parent.name == "_dumps":
                total += write(record["doc_id"], record["text"], folder, tags, record.get("metadata") or {}, "text_dump")
                dumps += 1
                continue
            file_path = Path(record["file_path"])
            if not file_path.exists():
                continue
            text = extract_text(file_path.name, file_path.read_bytes())
            metadata = {**record.get("custom_metadata", {}), "file_name": file_path.name, "file_path": str(file_path)}
            total += write(record["doc_id"], text, folder, tags, metadata, "file")
            files += 1
        return {
            "customer_id": customer_id,
            **summary,
            "reindexed_files": files,
            "reindexed_dumps": dumps,
            "total_points": total,
        }

    # ---- RAG configuration and the system prompt ---------------------------------------------
    def get_config(self, customer_id: str = "default") -> RAGConfig:
        return self.store.get_config(customer_id)

    def update_config(self, customer_id: str, updates: Dict[str, Any]) -> RAGConfig:
        current = self.store.get_config(customer_id)
        merged = _merge_config_updates(current.model_dump(), updates)
        merged["customer_id"] = customer_id
        validated = RAGConfig.model_validate(merged)

        # The auto prompt is written from name, role and tone. Keep the saved one unless one of those
        # changed (or the caller set generated_prompt itself), so pressing Save with nothing changed
        # doesn't throw it away and spend an LLM call writing a new one.
        sent_prompt = updates.get("system_prompt") or {}
        inputs_changed = any(
            getattr(validated.system_prompt, f) != getattr(current.system_prompt, f) for f in _AUTO_PROMPT_INPUTS
        )
        if inputs_changed and "generated_prompt" not in sent_prompt:
            validated.system_prompt.generated_prompt = None
        return self.store.save_config(validated)

    def auto_generate_system_prompt(self, customer_id: str = "default", save: bool = True) -> Dict[str, Any]:
        cfg = self.store.get_config(customer_id)
        docs = self.list_documents(customer_id)
        caller = self._safe_llm_caller(cfg.llm_model)
        prompt = generate_auto_system_prompt(
            documents=docs,
            folders=self.list_folders(customer_id)["folders"],
            tags=[tag for doc in docs for tag in doc.get("tags", [])],
            sample_excerpts=[doc["preview"] for doc in docs if doc.get("preview")],
            name=cfg.system_prompt.name,
            role=cfg.system_prompt.role,
            tone=cfg.system_prompt.tone,
            llm_caller=caller,
        )
        if save:
            cfg.system_prompt.mode = "auto"
            cfg.system_prompt.generated_prompt = prompt
            self.store.save_config(cfg)
        return {
            "customer_id": customer_id,
            "mode": "auto",
            "system_prompt": prompt,
            "document_count": len(docs),
            "llm_used": caller is not None,
        }

    def get_resolved_system_prompt(self, customer_id: str = "default", cfg: Optional[RAGConfig] = None) -> str:
        cfg = cfg or self.store.get_config(customer_id)
        if cfg.system_prompt.mode == "auto" and not cfg.system_prompt.generated_prompt:
            return self.auto_generate_system_prompt(customer_id, save=True)["system_prompt"]
        return resolve_system_prompt(cfg.system_prompt)

    # ---- Folders ------------------------------------------------------------------------------
    def create_folder(self, customer_id: str, folder_path: str) -> Dict[str, Any]:
        folder = clean_folder(folder_path)
        if not folder:
            raise ValueError("folder_path cannot be empty")
        folders = self.store.add_folder(customer_id, folder)
        return {"folder_path": folder, "folders": folders, "tree": _folder_tree(folders)}

    def list_folders(self, customer_id: str = "default") -> Dict[str, Any]:
        """The saved folders and every folder a document sits in (with the folders above it).

        Qdrant counts the distinct folder_ancestors values itself (a facet), so this costs one
        request however many chunks the documents have.
        """
        found = set(self.store.get_folders(customer_id))
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        if self._has_collection(client, collection):
            facet = client.facet(collection_name=collection, key="folder_ancestors", limit=MAX_FOLDERS, exact=True)
            found.update(str(hit.value) for hit in facet.hits)
        folders = sorted(found)
        return {"customer_id": customer_id, "folders": folders, "tree": _folder_tree(folders)}

    def delete_folder(self, customer_id: str, folder_path: str) -> Dict[str, Any]:
        """Delete a folder, its subfolders and every document in them."""
        folder = clean_folder(folder_path)
        if not folder:
            raise ValueError("folder_path cannot be empty")
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        if self._has_collection(client, collection):
            vectors.delete_matching(client, collection, build_filter(folder_path=folder))
        shutil.rmtree(self._customer_dir(customer_id) / folder, ignore_errors=True)
        for path, record in list(self._manifests(customer_id)):
            if _under(record.get("folder_path", ""), folder):
                path.unlink(missing_ok=True)
        return {"deleted_folder": folder, "folders": self.store.remove_folder(customer_id, folder)}

    def rename_folder(self, customer_id: str, old_folder_path: str, new_folder_path: str) -> Dict[str, Any]:
        """Move a folder and everything below it.

        The points of each subfolder are found first and then moved with one update per
        subfolder, so moving a folder inside itself ("hr" to "hr/archive") can't move a
        point twice.
        """
        old, new = clean_folder(old_folder_path), clean_folder(new_folder_path)
        if not old or not new:
            raise ValueError("old_folder_path and new_folder_path cannot be empty")
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        if old != new and self._has_collection(client, collection):
            stamp = vectors.now_iso()
            for folder, ids in vectors.ids_by_folder(client, collection, build_filter(folder_path=old)).items():
                fields = {**vectors.folder_fields(new + folder[len(old):]), "updated_at": stamp}
                vectors.set_payload_by_ids(client, collection, fields, ids)
        if old != new:
            for path, record in list(self._manifests(customer_id)):
                folder = record.get("folder_path", "")
                if _under(folder, old):
                    record["folder_path"] = new + folder[len(old):]
                    path.write_text(json.dumps(record, indent=2), encoding="utf-8")
        folders = self.store.rename_folder(customer_id, old, new)
        return {"old_folder_path": old, "new_folder_path": new, "folders": folders, "tree": _folder_tree(folders)}

    # ---- Documents ----------------------------------------------------------------------------
    def list_documents(
        self, customer_id: str = "default", folder_path: Optional[str] = None, tags: Optional[Sequence[str]] = None
    ) -> List[Dict[str, Any]]:
        """Every document, newest first: one point each (its first chunk), filtered in Qdrant."""
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        if not self._has_collection(client, collection):
            return []
        docs = []
        for point in vectors.scroll(client, collection, build_filter(folder_path=folder_path, tags=tags, first_chunk=True)):
            payload = point.payload or {}
            docs.append({
                "doc_id": payload.get("doc_id") or str(point.id),
                "file_name": payload.get("file_name"),
                "source_type": payload.get("source_type", "unknown"),
                "folder_path": payload.get("folder_path", ""),
                "tags": payload.get("tags", []),
                "total_chunks": payload.get("total_chunks", 1),
                "created_at": payload.get("created_at"),
                "updated_at": payload.get("updated_at"),
                "preview": (payload.get("text") or "")[:240],
            })
        docs.sort(key=lambda d: d["updated_at"] or "", reverse=True)
        return docs

    def get_document(self, customer_id: str, doc_id: str) -> Dict[str, Any]:
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        points = vectors.get_points(client, collection, doc_id) if self._has_collection(client, collection) else []
        points.sort(key=lambda p: (p.payload or {}).get("chunk_index", 0))
        first = (points[0].payload or {}) if points else {}
        return {
            "doc_id": doc_id,
            "file_name": first.get("file_name"),
            "source_type": first.get("source_type"),
            "folder_path": first.get("folder_path", ""),
            "tags": first.get("tags", []),
            "total_chunks": len(points),
            "chunks": [
                {
                    "id": str(p.id),
                    "chunk_index": (p.payload or {}).get("chunk_index"),
                    "text": (p.payload or {}).get("text", ""),
                    "folder_path": (p.payload or {}).get("folder_path", ""),
                    "tags": (p.payload or {}).get("tags", []),
                }
                for p in points
            ],
        }

    def update_document_tags(self, customer_id: str, doc_id: str, tags: Sequence[str]) -> Dict[str, Any]:
        """Retag a document without re-embedding it. Returns it; no chunks means no such document."""
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        clean = clean_tags(tags)
        if self._has_collection(client, collection):
            client.set_payload(
                collection_name=collection,
                payload={"tags": clean, "updated_at": vectors.now_iso()},
                points=build_filter(doc_id=doc_id),
            )
        for kind in ("_file_manifests", "_dumps"):
            path = self._manifest_dir(customer_id, kind) / f"{doc_id}.json"
            if path.exists():
                record = json.loads(path.read_text(encoding="utf-8"))
                record["tags"] = clean
                path.write_text(json.dumps(record, indent=2), encoding="utf-8")
        return self.get_document(customer_id, doc_id)

    def delete_document(self, customer_id: str, doc_id: str) -> Dict[str, Any]:
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        file_path = None
        manifest = self._manifest_dir(customer_id, "_file_manifests") / f"{doc_id}.json"
        if manifest.exists():
            file_path = json.loads(manifest.read_text(encoding="utf-8")).get("file_path")
        if self._has_collection(client, collection):
            if not file_path:
                first = vectors.get_points(client, collection, doc_id, limit=1)
                file_path = (first[0].payload or {}).get("file_path") if first else None
            vectors.delete_matching(client, collection, build_filter(doc_id=doc_id))
        if file_path:
            Path(file_path).unlink(missing_ok=True)
        manifest.unlink(missing_ok=True)
        (self._manifest_dir(customer_id, "_dumps") / f"{doc_id}.json").unlink(missing_ok=True)
        return {"deleted": True, "doc_id": doc_id}

    # ---- Retrieval ----------------------------------------------------------------------------
    def retrieve_context(
        self,
        customer_id: str,
        query: str,
        cfg: Optional[RAGConfig] = None,
        folder_path: Optional[str] = None,
        tags: Optional[Sequence[str]] = None,
    ) -> Dict[str, Any]:
        """The passages closest to the query, chosen by the customer's retrieval settings."""
        collection, _, cfg = self._collection_for(customer_id, cfg)
        settings = cfg.retrieval
        summary = {
            "query": query,
            "embedding_model": cfg.embedding_model,
            "retrieval_strategy": settings.strategy,
            "top_k": settings.top_k,
            "top_p": settings.top_p,
        }
        client = self._get_client()
        if not query.strip() or not self._has_collection(client, collection):
            return {**summary, "results": [], "context": "", "total": 0}
        embedder, _, model = get_embedder(cfg.embedding_model)
        results = vectors.search(
            client,
            collection,
            embedder([query])[0],
            top_k=settings.top_k,
            top_p=settings.top_p,
            max_candidates=settings.max_candidates,
            score_threshold=settings.score_threshold,
            # Models with the same vector size share a collection, so only compare the query
            # with vectors this model made. Others become searchable again after a reindex.
            flt=build_filter(
                folder_path=folder_path,
                include_subfolders=settings.include_subfolders,
                tags=tags,
                embedding_model=model,
            ),
            deduplicate=settings.deduplicate,
        )
        return {
            **summary,
            "total": len(results),
            "context": "\n\n".join(r["text"] for r in results if r["text"]),
            "results": results,
        }
