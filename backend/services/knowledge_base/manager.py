import json
import re
import shutil
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Union

from services.knowledge_base.create_qdrant_collection import (
    create_qdrant_collection,
    ensure_payload_indexes,
)
from services.knowledge_base.retrieve import retrieve
from services.knowledge_base.upsert import (
    _make_doc_id,
    _normalize_tags,
    _parse_folder_hierarchy,
    backfill_folder_ancestors,
    delete_file,
    delete_folder as qdrant_delete_folder,
    get_file_points,
    get_qdrant_client,
    update_file,
    update_file_metadata,
    upsert_text_dumps,
)
from services.llm.groq_client import GroqLLMService
from services.rag.config import (
    CustomerStore,
    RAGConfig,
    RetrievalConfig,
    RetrievalStrategy,
    get_chunker,
    get_collection_name,
    get_embedder,
    get_embedding_model_info,
)
from services.rag.system_prompt import (
    generate_auto_system_prompt,
    resolve_system_prompt,
)


_RETRIEVAL_STRATEGY_FIELDS = ("strategy", "top_k", "top_p")
_AUTO_PROMPT_INPUTS = ("name", "role", "tone")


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


def _build_folder_tree(folder_paths: Sequence[str]) -> List[Dict[str, Any]]:
    """Convert flat folder paths like ['a', 'a/b', 'c'] into a nested tree."""
    root: Dict[str, Any] = {}
    for fp in sorted(set(f for f in folder_paths if f)):
        node = root
        for part in fp.split("/"):
            node = node.setdefault(part, {})

    def _to_list(tree_dict: Dict[str, Any], prefix: str = "") -> List[Dict[str, Any]]:
        items = []
        for name in sorted(tree_dict.keys()):
            path = f"{prefix}/{name}" if prefix else name
            items.append(
                {
                    "name": name,
                    "path": path,
                    "children": _to_list(tree_dict[name], path),
                }
            )
        return items

    return _to_list(root)


class KnowledgeBaseManager:
    """High-level backend orchestrator for Knowledge Base CRUD, RAG config, and retrieval."""

    def __init__(
        self,
        store: Optional[CustomerStore] = None,
        uploads_dir: Optional[Path] = None,
        client_factory: Optional[Callable[[], Any]] = None,
        llm_service: Optional[GroqLLMService] = None,
    ) -> None:
        self.store = store or CustomerStore()
        self.uploads_dir = Path(
            uploads_dir or Path(__file__).resolve().parents[2] / "data" / "uploads"
        )
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self._client_factory = client_factory or get_qdrant_client
        self.llm_service = llm_service or GroqLLMService()
        self._migrated_collections: set[str] = set()

    def _safe_llm_caller(
        self,
        model: Optional[str] = None,
        system_prompt: Optional[str] = None,
    ) -> Optional[Callable[[str], str]]:
        if not self.llm_service.is_configured():
            return None

        def _call(prompt: str) -> str:
            try:
                return self.llm_service.complete(
                    prompt=prompt,
                    system_prompt=system_prompt,
                    model=model,
                    temperature=0.2,
                )
            except Exception:
                return ""

        return _call

    def _get_client(self) -> Any:
        return self._client_factory()

    def _collection_for(self, customer_id: str, cfg: Optional[RAGConfig] = None) -> tuple[str, int, RAGConfig]:
        resolved_cfg = cfg or self.store.get_config(customer_id)
        info = get_embedding_model_info(resolved_cfg.embedding_model)
        collection = get_collection_name(customer_id, resolved_cfg.embedding_model)
        return collection, int(info["dimension"]), resolved_cfg

    def _ensure_collection(self, client: Any, collection_name: str, dim: int) -> None:
        existed = client.collection_exists(collection_name)
        create_qdrant_collection(
            collection_name=collection_name,
            embedding_size=dim,
            client=client,
        )
        if existed:
            self._migrate_collection_once(client, collection_name)
        else:
            # Freshly created: already has every index and no old points
            self._migrated_collections.add(collection_name)

    def _migrate_collection_once(self, client: Any, collection_name: str) -> None:
        """Bring a collection made by an older version up to date, once per process.

        Adds missing payload indexes and backfills folder_ancestors, which folder
        filters rely on. Both steps are idempotent, so running them again is harmless.
        """
        if collection_name in self._migrated_collections:
            return
        ensure_payload_indexes(collection_name, client=client)
        backfill_folder_ancestors(client, collection_name)
        self._migrated_collections.add(collection_name)

    def _scroll_all_points(
        self,
        client: Any,
        collection_name: str,
        scroll_filter: Optional[Any] = None,
        limit_per_page: int = 200,
    ) -> List[Any]:
        if not client.collection_exists(collection_name):
            return []
        records: List[Any] = []
        offset = None
        while True:
            page, next_offset = client.scroll(
                collection_name=collection_name,
                scroll_filter=scroll_filter,
                limit=limit_per_page,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            records.extend(page)
            if next_offset is None:
                break
            offset = next_offset
        return records

    # ------------------------------------------------------------------
    # RAG Configuration & System Prompt
    # ------------------------------------------------------------------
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
            getattr(validated.system_prompt, f) != getattr(current.system_prompt, f)
            for f in _AUTO_PROMPT_INPUTS
        )
        if inputs_changed and "generated_prompt" not in sent_prompt:
            validated.system_prompt.generated_prompt = None
        return self.store.save_config(validated)

    def auto_generate_system_prompt(
        self,
        customer_id: str = "default",
        save: bool = True,
        use_llm: bool = True,
        llm_caller: Optional[Callable[[str], str]] = None,
    ) -> Dict[str, Any]:
        cfg = self.store.get_config(customer_id)
        docs = self.list_documents(customer_id)
        folders_info = self.list_folders(customer_id)

        all_tags: List[str] = []
        sample_excerpts: List[str] = []
        for doc in docs:
            all_tags.extend(doc.get("tags", []))
            if doc.get("preview"):
                sample_excerpts.append(doc["preview"])

        resolved_caller = llm_caller
        if resolved_caller is None and use_llm:
            resolved_caller = self._safe_llm_caller(model=cfg.llm_model)

        prompt = generate_auto_system_prompt(
            documents=docs,
            folders=folders_info["folders"],
            tags=all_tags,
            sample_excerpts=sample_excerpts,
            name=cfg.system_prompt.name,
            role=cfg.system_prompt.role,
            tone=cfg.system_prompt.tone,
            llm_caller=resolved_caller,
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
            "llm_used": resolved_caller is not None,
        }

    def get_resolved_system_prompt(self, customer_id: str = "default") -> str:
        cfg = self.store.get_config(customer_id)
        if cfg.system_prompt.mode == "auto" and not cfg.system_prompt.generated_prompt:
            res = self.auto_generate_system_prompt(customer_id, save=True)
            return res["system_prompt"]
        return resolve_system_prompt(cfg.system_prompt)

    # ------------------------------------------------------------------
    # Multi-folder Directory Management
    # ------------------------------------------------------------------
    def create_folder(self, customer_id: str, folder_path: str) -> Dict[str, Any]:
        hierarchy = _parse_folder_hierarchy(folder_path)
        clean = hierarchy["folder_path"]
        if not clean:
            raise ValueError("folder_path cannot be empty")
        folders = self.store.add_folder(customer_id, clean)
        return {
            "folder_path": clean,
            "folders": folders,
            "tree": _build_folder_tree(folders),
        }

    def list_folders(self, customer_id: str = "default") -> Dict[str, Any]:
        stored = set(self.store.get_folders(customer_id))
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        for pt in self._scroll_all_points(client, collection):
            fp = (pt.payload or {}).get("folder_path")
            if fp:
                parts = fp.split("/")
                for idx in range(1, len(parts) + 1):
                    stored.add("/".join(parts[:idx]))
        sorted_folders = sorted(stored)
        return {
            "customer_id": customer_id,
            "folders": sorted_folders,
            "tree": _build_folder_tree(sorted_folders),
        }

    def _dumps_dir(self, customer_id: str) -> Path:
        safe_customer = re.sub(r"[^a-zA-Z0-9_-]", "_", customer_id.strip() or "default")
        d = self.uploads_dir / safe_customer / "_dumps"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _file_manifests_dir(self, customer_id: str) -> Path:
        safe_customer = re.sub(r"[^a-zA-Z0-9_-]", "_", customer_id.strip() or "default")
        d = self.uploads_dir / safe_customer / "_file_manifests"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _save_dump_source(self, customer_id: str, doc_id: str, record: Dict[str, Any]) -> None:
        path = self._dumps_dir(customer_id) / f"{doc_id}.json"
        path.write_text(json.dumps(record, indent=2), encoding="utf-8")

    def _save_file_manifest(self, customer_id: str, doc_id: str, record: Dict[str, Any]) -> None:
        path = self._file_manifests_dir(customer_id) / f"{doc_id}.json"
        path.write_text(json.dumps(record, indent=2), encoding="utf-8")

    def delete_folder(
        self,
        customer_id: str,
        folder_path: str,
        include_subfolders: bool = True,
    ) -> Dict[str, Any]:
        clean = _parse_folder_hierarchy(folder_path)["folder_path"]
        if not clean:
            raise ValueError("folder_path cannot be empty")
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        if client.collection_exists(collection):
            self._migrate_collection_once(client, collection)
            qdrant_delete_folder(
                client=client,
                collection_name=collection,
                folder_path=clean,
                include_subfolders=include_subfolders,
            )
        safe_customer = re.sub(r"[^a-zA-Z0-9_-]", "_", customer_id.strip() or "default")
        disk_folder = self.uploads_dir / safe_customer / clean
        if disk_folder.exists() and disk_folder.is_dir():
            if include_subfolders:
                shutil.rmtree(disk_folder, ignore_errors=True)
            else:
                for child in disk_folder.iterdir():
                    if child.is_file():
                        child.unlink(missing_ok=True)

        # Clean persisted dump & file manifests inside this folder
        for manifest_dir in (self._dumps_dir(customer_id), self._file_manifests_dir(customer_id)):
            for mf in manifest_dir.glob("*.json"):
                data = json.loads(mf.read_text(encoding="utf-8"))
                fp = data.get("folder_path", "")
                if fp == clean or (include_subfolders and fp.startswith(f"{clean}/")):
                    mf.unlink(missing_ok=True)

        remaining = self.store.remove_folder(
            customer_id, clean, include_subfolders=include_subfolders
        )
        return {
            "deleted_folder": clean,
            "include_subfolders": include_subfolders,
            "folders": remaining,
        }

    def rename_folder(
        self,
        customer_id: str,
        old_folder_path: str,
        new_folder_path: str,
    ) -> Dict[str, Any]:
        old_clean = _parse_folder_hierarchy(old_folder_path)["folder_path"]
        new_clean = _parse_folder_hierarchy(new_folder_path)["folder_path"]
        if not old_clean or not new_clean:
            raise ValueError("old_folder_path and new_folder_path cannot be empty")

        docs = self.list_documents(customer_id, folder_path=old_clean, include_subfolders=True)
        for doc in docs:
            cur_fp = doc.get("folder_path", "")
            suffix = cur_fp[len(old_clean):]
            target_fp = f"{new_clean}{suffix}"
            self.update_document_metadata(customer_id, doc["doc_id"], folder_path=target_fp)

        # Update persisted dump & file manifests
        for manifest_dir in (self._dumps_dir(customer_id), self._file_manifests_dir(customer_id)):
            for mf in manifest_dir.glob("*.json"):
                data = json.loads(mf.read_text(encoding="utf-8"))
                fp = data.get("folder_path", "")
                if fp == old_clean or fp.startswith(f"{old_clean}/"):
                    data["folder_path"] = f"{new_clean}{fp[len(old_clean):]}"
                    mf.write_text(json.dumps(data, indent=2), encoding="utf-8")

        self.store.remove_folder(customer_id, old_clean, include_subfolders=True)
        folders = self.store.add_folder(customer_id, new_clean)
        return {
            "old_folder_path": old_clean,
            "new_folder_path": new_clean,
            "folders": folders,
            "tree": _build_folder_tree(folders),
        }

    # ------------------------------------------------------------------
    # Knowledge Base Ingestion (Files & Text Dumps)
    # ------------------------------------------------------------------
    def upload_file(
        self,
        customer_id: str,
        filename: str,
        content: bytes,
        folder_path: str = "",
        tags: Optional[Sequence[str]] = None,
        custom_metadata: Optional[Dict[str, Any]] = None,
        doc_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        clean_folder = _parse_folder_hierarchy(folder_path)["folder_path"]
        safe_customer = re.sub(r"[^a-zA-Z0-9_-]", "_", customer_id.strip() or "default")
        safe_name = Path(filename).name
        target_dir = self.uploads_dir / safe_customer
        if clean_folder:
            target_dir = target_dir / clean_folder
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = target_dir / safe_name
        target_path.write_bytes(content)

        if clean_folder:
            self.store.add_folder(customer_id, clean_folder)

        collection, dim, cfg = self._collection_for(customer_id)
        client = self._get_client()
        self._ensure_collection(client, collection, dim)

        llm_caller_for_chunking = (
            self._safe_llm_caller(model=cfg.llm_model)
            if cfg.chunking.strategy == "agentic"
            else None
        )
        chunker = get_chunker(cfg.chunking, llm_caller=llm_caller_for_chunking)
        embedder, _, canonical_model = get_embedder(cfg.embedding_model)
        meta = {
            "customer_id": customer_id,
            "chunking_strategy": cfg.chunking.strategy,
            "embedding_model": canonical_model,
            **(custom_metadata or {}),
        }

        res = update_file(
            client=client,
            collection_name=collection,
            file_path=target_path,
            chunker=chunker,
            embedder=embedder,
            doc_id=doc_id,
            folder_path=clean_folder,
            tags=tags,
            custom_metadata=meta,
        )
        clean_tags = _normalize_tags(tags)
        self._save_file_manifest(
            customer_id,
            res["doc_id"],
            {
                "doc_id": res["doc_id"],
                "file_path": str(target_path),
                "folder_path": clean_folder,
                "tags": clean_tags,
                "custom_metadata": dict(custom_metadata or {}),
            },
        )
        return {
            **res,
            "folder_path": clean_folder,
            "tags": clean_tags,
            "collection": collection,
            "chunking_strategy": cfg.chunking.strategy,
            "embedding_model": canonical_model,
        }

    def dump_knowledge(
        self,
        customer_id: str,
        dumps: Sequence[Union[str, Dict[str, Any]]],
        folder_path: str = "",
        tags: Optional[Sequence[str]] = None,
        custom_metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        clean_folder = _parse_folder_hierarchy(folder_path)["folder_path"]
        if clean_folder:
            self.store.add_folder(customer_id, clean_folder)

        normalized_dumps: List[Dict[str, Any]] = []
        for item in dumps:
            if isinstance(item, str):
                doc_id = _make_doc_id(f"{customer_id}:{clean_folder}:{item[:128]}")
                entry: Dict[str, Any] = {
                    "text": item,
                    "doc_id": doc_id,
                    "folder_path": clean_folder,
                }
            else:
                item_folder = _parse_folder_hierarchy(
                    item.get("folder_path", clean_folder)
                )["folder_path"]
                if item_folder:
                    self.store.add_folder(customer_id, item_folder)
                entry = dict(item)
                entry["folder_path"] = item_folder
                if "title" in entry and "doc_id" not in entry:
                    entry["doc_id"] = _make_doc_id(
                        f"{customer_id}:{item_folder}:{entry['title']}"
                    )
                    entry.setdefault("metadata", {})["file_name"] = entry["title"]
                elif "doc_id" not in entry:
                    entry["doc_id"] = _make_doc_id(
                        f"{customer_id}:{item_folder}:{entry['text'][:128]}"
                    )
            normalized_dumps.append(entry)

        collection, dim, cfg = self._collection_for(customer_id)
        client = self._get_client()
        self._ensure_collection(client, collection, dim)

        llm_caller_for_chunking = (
            self._safe_llm_caller(model=cfg.llm_model)
            if cfg.chunking.strategy == "agentic"
            else None
        )
        chunker = get_chunker(cfg.chunking, llm_caller=llm_caller_for_chunking)
        embedder, _, canonical_model = get_embedder(cfg.embedding_model)
        meta = {
            "customer_id": customer_id,
            "chunking_strategy": cfg.chunking.strategy,
            "embedding_model": canonical_model,
            **(custom_metadata or {}),
        }

        res = upsert_text_dumps(
            client=client,
            collection_name=collection,
            dumps=normalized_dumps,
            chunker=chunker,
            embedder=embedder,
            folder_path=clean_folder,
            tags=tags,
            custom_metadata=meta,
        )
        for entry in normalized_dumps:
            self._save_dump_source(
                customer_id,
                entry["doc_id"],
                {
                    **entry,
                    "tags": entry.get("tags", list(tags or [])),
                    "metadata": {**(custom_metadata or {}), **entry.get("metadata", {})},
                },
            )
        return {
            **res,
            "collection": collection,
            "chunking_strategy": cfg.chunking.strategy,
            "embedding_model": canonical_model,
        }

    # ------------------------------------------------------------------
    # Knowledge Base Document Management (List / Get / Update / Delete)
    # ------------------------------------------------------------------
    def list_documents(
        self,
        customer_id: str = "default",
        folder_path: Optional[str] = None,
        tags: Optional[Sequence[str]] = None,
        include_subfolders: bool = True,
    ) -> List[Dict[str, Any]]:
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        points = self._scroll_all_points(client, collection)

        clean_folder = (
            _parse_folder_hierarchy(folder_path)["folder_path"] if folder_path else None
        )
        filter_tags = set(_normalize_tags(tags))

        docs_map: Dict[str, Dict[str, Any]] = {}
        for pt in points:
            payload = dict(pt.payload or {})
            pt_folder = payload.get("folder_path", "")
            pt_tags = payload.get("tags", [])

            if clean_folder is not None:
                if include_subfolders:
                    if pt_folder != clean_folder and not pt_folder.startswith(f"{clean_folder}/"):
                        continue
                elif pt_folder != clean_folder:
                    continue

            if filter_tags and not filter_tags.intersection(pt_tags):
                continue

            doc_id = payload.get("doc_id") or str(pt.id)
            if doc_id not in docs_map:
                docs_map[doc_id] = {
                    "doc_id": doc_id,
                    "file_name": payload.get("file_name"),
                    "source_type": payload.get("source_type", "unknown"),
                    "folder_path": pt_folder,
                    "tags": pt_tags,
                    "total_chunks": payload.get("total_chunks", 1),
                    "created_at": payload.get("created_at"),
                    "updated_at": payload.get("updated_at"),
                    "preview": (payload.get("text") or "")[:240],
                }

        return list(docs_map.values())

    def get_document(self, customer_id: str, doc_id: str) -> Dict[str, Any]:
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        if not client.collection_exists(collection):
            return {"doc_id": doc_id, "chunks": []}

        points = get_file_points(client, collection, doc_id=doc_id, limit=500)
        sorted_pts = sorted(
            points, key=lambda p: (p.payload or {}).get("chunk_index", 0)
        )
        chunks = [
            {
                "id": str(p.id),
                "chunk_index": (p.payload or {}).get("chunk_index"),
                "text": (p.payload or {}).get("text", ""),
                "folder_path": (p.payload or {}).get("folder_path", ""),
                "tags": (p.payload or {}).get("tags", []),
            }
            for p in sorted_pts
        ]
        first_payload = dict(sorted_pts[0].payload or {}) if sorted_pts else {}
        return {
            "doc_id": doc_id,
            "file_name": first_payload.get("file_name"),
            "source_type": first_payload.get("source_type"),
            "folder_path": first_payload.get("folder_path", ""),
            "tags": first_payload.get("tags", []),
            "total_chunks": len(chunks),
            "chunks": chunks,
        }

    def update_document_metadata(
        self,
        customer_id: str,
        doc_id: str,
        tags: Optional[Sequence[str]] = None,
        folder_path: Optional[str] = None,
        custom_metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        clean_folder = (
            _parse_folder_hierarchy(folder_path)["folder_path"]
            if folder_path is not None
            else None
        )
        if clean_folder:
            self.store.add_folder(customer_id, clean_folder)

        update_file_metadata(
            client=client,
            collection_name=collection,
            doc_id=doc_id,
            tags=tags,
            folder_path=clean_folder,
            custom_metadata=custom_metadata,
        )
        for mf in (
            self._file_manifests_dir(customer_id) / f"{doc_id}.json",
            self._dumps_dir(customer_id) / f"{doc_id}.json",
        ):
            if mf.exists():
                data = json.loads(mf.read_text(encoding="utf-8"))
                if tags is not None:
                    data["tags"] = _normalize_tags(tags)
                if clean_folder is not None:
                    data["folder_path"] = clean_folder
                if custom_metadata:
                    meta_key = "custom_metadata" if "custom_metadata" in data else "metadata"
                    data[meta_key] = {**data.get(meta_key, {}), **custom_metadata}
                mf.write_text(json.dumps(data, indent=2), encoding="utf-8")
        return self.get_document(customer_id, doc_id)

    def delete_document(self, customer_id: str, doc_id: str) -> Dict[str, Any]:
        collection, _, _ = self._collection_for(customer_id)
        client = self._get_client()
        if client.collection_exists(collection):
            points = get_file_points(client, collection, doc_id=doc_id, limit=5)
            if points:
                fp = (points[0].payload or {}).get("file_path")
                if fp:
                    Path(fp).unlink(missing_ok=True)
            delete_file(client=client, collection_name=collection, doc_id=doc_id)
        (self._dumps_dir(customer_id) / f"{doc_id}.json").unlink(missing_ok=True)
        file_mf = self._file_manifests_dir(customer_id) / f"{doc_id}.json"
        if file_mf.exists():
            data = json.loads(file_mf.read_text(encoding="utf-8"))
            if data.get("file_path"):
                Path(data["file_path"]).unlink(missing_ok=True)
            file_mf.unlink(missing_ok=True)
        return {"deleted": True, "doc_id": doc_id}

    def reindex_knowledge_base(self, customer_id: str) -> Dict[str, Any]:
        """Re-chunk and re-embed all stored files and dumps using the customer's active RAG config."""
        collection, dim, cfg = self._collection_for(customer_id)
        client = self._get_client()
        self._ensure_collection(client, collection, dim)
        chunker = get_chunker(cfg.chunking, llm_caller=(
            self._safe_llm_caller(model=cfg.llm_model)
            if cfg.chunking.strategy == "agentic"
            else None
        ))
        embedder, _, canonical_model = get_embedder(cfg.embedding_model)

        dumps_root = self._dumps_dir(customer_id)
        files_root = self._file_manifests_dir(customer_id)

        reindexed_files = 0
        reindexed_dumps = 0
        total_points = 0

        for mf in files_root.glob("*.json"):
            data = json.loads(mf.read_text(encoding="utf-8"))
            fp = Path(data["file_path"])
            if not fp.exists():
                continue
            res = update_file(
                client=client,
                collection_name=collection,
                file_path=fp,
                chunker=chunker,
                embedder=embedder,
                doc_id=data["doc_id"],
                folder_path=data.get("folder_path", ""),
                tags=data.get("tags"),
                custom_metadata={
                    **data.get("custom_metadata", {}),
                    "customer_id": customer_id,
                    "chunking_strategy": cfg.chunking.strategy,
                    "embedding_model": canonical_model,
                },
            )
            reindexed_files += 1
            total_points += res.get("points", 0)

        dump_records = [
            json.loads(p.read_text(encoding="utf-8")) for p in dumps_root.glob("*.json")
        ]
        if dump_records:
            res = upsert_text_dumps(
                client=client,
                collection_name=collection,
                dumps=dump_records,
                chunker=chunker,
                embedder=embedder,
                custom_metadata={
                    "customer_id": customer_id,
                    "chunking_strategy": cfg.chunking.strategy,
                    "embedding_model": canonical_model,
                },
            )
            reindexed_dumps = res.get("documents", 0)
            total_points += res.get("points", 0)

        return {
            "customer_id": customer_id,
            "collection": collection,
            "chunking_strategy": cfg.chunking.strategy,
            "embedding_model": canonical_model,
            "reindexed_files": reindexed_files,
            "reindexed_dumps": reindexed_dumps,
            "total_points": total_points,
        }

    # ------------------------------------------------------------------
    # Retrieval & Chat Context Assembly
    # ------------------------------------------------------------------
    def retrieve_context(
        self,
        customer_id: str,
        query: str,
        retrieval_strategy: Optional[RetrievalStrategy] = None,
        top_k: Optional[int] = None,
        top_p: Optional[float] = None,
        max_candidates: Optional[int] = None,
        score_threshold: Optional[float] = None,
        folder_path: Optional[str] = None,
        include_subfolders: Optional[bool] = None,
        tags: Optional[Sequence[str]] = None,
        doc_id: Optional[str] = None,
        deduplicate: Optional[bool] = None,
    ) -> Dict[str, Any]:
        collection, _, cfg = self._collection_for(customer_id)
        client = self._get_client()

        if retrieval_strategy is not None or top_k is not None or top_p is not None:
            effective_cfg = RetrievalConfig(
                strategy=retrieval_strategy,
                top_k=top_k,
                top_p=top_p,
                max_candidates=max_candidates or cfg.retrieval.max_candidates,
            )
            eff_strategy = effective_cfg.strategy
            eff_top_k = effective_cfg.top_k
            eff_top_p = effective_cfg.top_p
            eff_max_candidates = effective_cfg.max_candidates
        else:
            eff_strategy = cfg.retrieval.strategy
            eff_top_k = cfg.retrieval.top_k
            eff_top_p = cfg.retrieval.top_p
            eff_max_candidates = max_candidates or cfg.retrieval.max_candidates

        if not client.collection_exists(collection):
            return {
                "query": query,
                "results": [],
                "context": "",
                "total": 0,
                "embedding_model": cfg.embedding_model,
                "retrieval_strategy": eff_strategy,
                "top_k": eff_top_k,
                "top_p": eff_top_p,
            }

        self._migrate_collection_once(client, collection)
        embedder, _, canonical_model = get_embedder(cfg.embedding_model)
        eff_threshold = (
            score_threshold
            if score_threshold is not None
            else cfg.retrieval.score_threshold
        )
        eff_subfolders = (
            include_subfolders
            if include_subfolders is not None
            else cfg.retrieval.include_subfolders
        )
        eff_dedup = (
            deduplicate if deduplicate is not None else cfg.retrieval.deduplicate
        )

        results = retrieve(
            query=query,
            collection_name=collection,
            top_k=eff_top_k,
            top_p=eff_top_p,
            max_candidates=eff_max_candidates,
            score_threshold=eff_threshold,
            folder_path=folder_path,
            include_subfolders=eff_subfolders,
            tags=tags,
            doc_id=doc_id,
            # Models with the same vector size share a collection, so only compare the query
            # with vectors this model made. Others become searchable again after a reindex.
            custom_filters={"embedding_model": canonical_model},
            embedder=embedder,
            client=client,
            deduplicate=eff_dedup,
        )

        return {
            "query": query,
            "total": len(results),
            "embedding_model": canonical_model,
            "retrieval_strategy": eff_strategy,
            "top_k": eff_top_k,
            "top_p": eff_top_p,
            "context": results.context(),
            "results": [
                {
                    "id": str(r["id"]),
                    "score": r["score"],
                    "text": r["text"],
                    "doc_id": r["doc_id"],
                    "folder_path": r["folder_path"],
                    "tags": r["tags"],
                    "file_name": r["file_name"],
                    "chunk_index": r["chunk_index"],
                }
                for r in results
            ],
        }
