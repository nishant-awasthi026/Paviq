import copy
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Dict, Optional, Sequence

import pytest
from fastapi.testclient import TestClient
from pymongo.errors import DuplicateKeyError
from qdrant_client import QdrantClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# app.py builds the app on import, and the app refuses to start without a JWT secret
os.environ.setdefault("JWT_SECRET_KEY", "test-only-secret-not-for-production")

import services.auth.security as auth_security
from app import STUDIO_BUILD, create_app
from routes import get_kb_manager
from services.auth.db import UserRepository, get_user_repository
from services.knowledge_base.manager import KnowledgeBaseManager
from services.knowledge_base.vectors import create_collection, create_points, upsert_points
from services.llm.groq_client import DEFAULT_GROQ_MODEL, GroqLLMService
from services.metrics import MetricsRepository, get_metrics_repository
from services.rag.chat import prepare_chat_turn
from services.rag.config import (
    ChunkingConfig,
    CustomerStore,
    get_chunker,
    get_embedding_model_info,
    resolve_embedding_model_name,
)
from services.widgets import (
    DomainError,
    RateLimiter,
    WidgetRepository,
    get_widget_rate_limiter,
    get_widget_repository,
    is_origin_allowed,
    normalize_domain,
    normalize_domains,
)


class _InMemoryMongoCollection:
    """Minimal MongoDB collection mock for fast offline unit tests."""

    def __init__(self) -> None:
        self._docs: Dict[str, Dict[str, Any]] = {}

    def create_index(self, *args: Any, **kwargs: Any) -> None:
        return None

    def insert_one(self, doc: Dict[str, Any]) -> None:
        email = doc["email"]
        if any(d["email"] == email for d in self._docs.values()):
            raise DuplicateKeyError("duplicate email")
        self._docs[doc["_id"]] = dict(doc)

    def find_one(self, query: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        for doc in self._docs.values():
            if all(doc.get(k) == v for k, v in query.items()):
                return dict(doc)
        return None

    def update_one(self, query: Dict[str, Any], update: Dict[str, Any]) -> None:
        for doc in self._docs.values():
            if all(doc.get(k) == v for k, v in query.items()):
                if "$set" in update:
                    doc.update(update["$set"])
                return


class _InMemoryWidgetCollection:
    """Widgets collection mock with the same two unique indexes as the real one."""

    def __init__(self) -> None:
        self._docs: Dict[str, Dict[str, Any]] = {}

    def create_index(self, *args: Any, **kwargs: Any) -> None:
        return None

    def insert_one(self, doc: Dict[str, Any]) -> None:
        for existing in self._docs.values():
            if existing["customer_id"] == doc["customer_id"] or existing["public_key"] == doc["public_key"]:
                raise DuplicateKeyError("duplicate widget")
        self._docs[doc["_id"]] = copy.deepcopy(doc)

    def find_one(self, query: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        for doc in self._docs.values():
            if all(doc.get(k) == v for k, v in query.items()):
                return copy.deepcopy(doc)
        return None

    def update_one(self, query: Dict[str, Any], update: Dict[str, Any]) -> None:
        for doc in self._docs.values():
            if all(doc.get(k) == v for k, v in query.items()):
                doc.update(copy.deepcopy(update.get("$set", {})))
                return


_MISSING = object()


def _get_path(doc: Dict[str, Any], path: str) -> Any:
    value: Any = doc
    for part in path.split("."):
        if isinstance(value, list) and part.isdigit():  # "messages.3.rating": an array item
            if int(part) >= len(value):
                return _MISSING
            value = value[int(part)]
        elif isinstance(value, dict) and part in value:
            value = value[part]
        else:
            return _MISSING
    return value


def _set_path(doc: Any, path: str, value: Any) -> None:
    *parents, last = path.split(".")
    for part in parents:
        doc = doc[int(part)] if isinstance(doc, list) else doc.setdefault(part, {})
    if isinstance(doc, list):
        doc[int(last)] = value
    else:
        doc[last] = value


def _value_matches(value: Any, condition: Any) -> bool:
    if isinstance(condition, dict) and condition and all(k.startswith("$") for k in condition):
        if value is _MISSING:
            return False  # like MongoDB: a comparison never matches a missing field
        checks = {
            "$gte": lambda a: value >= a,
            "$gt": lambda a: value > a,
            "$lte": lambda a: value <= a,
            "$lt": lambda a: value < a,
        }
        return all(checks[op](arg) for op, arg in condition.items())
    if isinstance(value, list) and not isinstance(condition, list):
        return condition in value  # an array field matches any of its items
    return value == condition


class _UpdateResult:
    def __init__(self, upserted_id: Any = None, deleted_count: int = 0, matched_count: int = 0) -> None:
        self.upserted_id = upserted_id
        self.deleted_count = deleted_count
        self.matched_count = matched_count


class _Cursor:
    def __init__(self, docs: list) -> None:
        self._docs = docs

    def sort(self, key: str, direction: int = 1) -> "_Cursor":
        self._docs.sort(key=lambda d: d.get(key) or "", reverse=direction < 0)
        return self

    def limit(self, count: int) -> "_Cursor":
        self._docs = self._docs[:count]
        return self

    def __iter__(self):
        return iter(self._docs)


class _InMemoryCollection:
    """Enough of a MongoDB collection for the metrics store.

    update_one upserts with $set, $setOnInsert, $inc, $push and $addToSet (with $each);
    paths may index arrays ("messages.3.rating"); queries match equality, array
    membership and $gt/$gte/$lt/$lte; find takes a projection and supports sort and limit.
    """

    def __init__(self) -> None:
        self.docs: Dict[Any, Dict[str, Any]] = {}

    def create_index(self, *args: Any, **kwargs: Any) -> None:
        return None

    def _matches(self, doc: Dict[str, Any], query: Dict[str, Any]) -> bool:
        return all(_value_matches(_get_path(doc, k), v) for k, v in query.items())

    def _apply(self, doc: Dict[str, Any], update: Dict[str, Any], inserting: bool) -> None:
        for op, fields in update.items():
            for path, value in fields.items():
                current = _get_path(doc, path)
                if op == "$set" or (op == "$setOnInsert" and inserting):
                    _set_path(doc, path, copy.deepcopy(value))
                elif op == "$inc":
                    _set_path(doc, path, (0 if current is _MISSING else current) + value)
                elif op in ("$push", "$addToSet"):
                    items = value["$each"] if isinstance(value, dict) and "$each" in value else [value]
                    target = [] if current is _MISSING else current
                    for item in items:
                        if op == "$push" or item not in target:
                            target.append(copy.deepcopy(item))
                    _set_path(doc, path, target)
                elif op != "$setOnInsert":
                    raise NotImplementedError(op)

    def update_one(self, query: Dict[str, Any], update: Dict[str, Any], upsert: bool = False) -> _UpdateResult:
        for doc in self.docs.values():
            if self._matches(doc, query):
                self._apply(doc, update, inserting=False)
                return _UpdateResult(matched_count=1)
        if not upsert:
            return _UpdateResult()
        doc = {k: copy.deepcopy(v) for k, v in query.items() if not isinstance(v, dict)}
        if doc["_id"] in self.docs:
            raise DuplicateKeyError("E11000 duplicate key error")
        self._apply(doc, update, inserting=True)
        self.docs[doc["_id"]] = doc
        return _UpdateResult(upserted_id=doc["_id"])

    def find(self, query: Optional[Dict[str, Any]] = None, projection: Optional[Dict[str, Any]] = None) -> _Cursor:
        found = []
        for doc in self.docs.values():
            if self._matches(doc, query or {}):
                doc = copy.deepcopy(doc)
                if projection and any(projection.values()):
                    doc = {k: v for k, v in doc.items() if k == "_id" or projection.get(k)}
                elif projection:
                    doc = {k: v for k, v in doc.items() if k not in projection}
                found.append(doc)
        return _Cursor(found)

    def find_one(self, query: Dict[str, Any], projection: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
        return next(iter(self.find(query, projection)), None)

    def delete_one(self, query: Dict[str, Any]) -> _UpdateResult:
        for key, doc in list(self.docs.items()):
            if self._matches(doc, query):
                del self.docs[key]
                return _UpdateResult(deleted_count=1)
        return _UpdateResult()


def _memory_metrics_repo() -> MetricsRepository:
    """Metrics kept in memory: tests never touch the real database."""
    return MetricsRepository(
        slots=_InMemoryCollection(), conversations=_InMemoryCollection(), settings=_InMemoryCollection()
    )


def _make_fake_embedder(dim: int):
    """Deterministic unit-like vectors of the requested dimension for fast offline tests."""

    def _embed(texts: Sequence[str]):
        vectors = []
        for text in texts:
            digest = hashlib.sha256(text.encode("utf-8")).digest()
            vec = [((digest[i % len(digest)] / 255.0) - 0.5) for i in range(dim)]
            vectors.append(vec)
        return vectors

    return _embed


class _MockGroqLLMService(GroqLLMService):
    """Offline mock — never calls the real Groq API."""

    def __init__(self) -> None:  # don't call super() to avoid loading real key
        self._api_key: Optional[str] = "mock-key"
        self._default_model = "qwen/qwen3.8-27b"

    def is_configured(self) -> bool:
        return True

    def chat(self, messages, model=None, temperature=0.3, max_tokens=1024, **kwargs):
        # Reflect the last user message back as a mock answer
        user_msg = next((m["content"] for m in reversed(messages) if m["role"] == "user"), "")
        return {
            "content": f"[MOCK GROQ] Answer for: {user_msg[:60]}",
            "model": model or self._default_model,
            "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
        }

    def complete(self, prompt, system_prompt=None, model=None, temperature=0.2, max_tokens=1024, **kwargs):
        # Extract name/role/tone from the LLM prompt to produce a realistic mock system prompt
        import re as _re
        name_m = _re.search(r"assistant name '([^']+)'", prompt)
        role_m = _re.search(r"role '([^']+)'", prompt)
        tone_m = _re.search(r"tone '([^']+)'", prompt)
        name = name_m.group(1) if name_m else "Assistant"
        role = role_m.group(1) if role_m else "Assistant"
        tone = tone_m.group(1) if tone_m else "professional"
        return (
            f"You are {name}, a {role}. "
            f"Your communication style is {tone}. "
            "Answer questions accurately based on the knowledge base provided."
        )

    def stream_chat(self, messages, model=None, temperature=0.3, max_tokens=1024, **kwargs):
        import json as _json
        target_model = model or self._default_model
        for token in ["[MOCK ", "STREAM] ", "Groq ", "answer."]:
            yield f"data: {_json.dumps({'delta': token})}\n\n"
        yield f"data: {_json.dumps({'done': True, 'model': target_model, 'usage': {'prompt_tokens': 10, 'completion_tokens': 4, 'total_tokens': 14}})}\n\n"
        yield "data: [DONE]\n\n"


@pytest.fixture()
def test_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    # Don't let the developer's own .env change the default model the tests expect
    monkeypatch.setenv("GROQ_MODEL", DEFAULT_GROQ_MODEL)
    qdrant = QdrantClient(":memory:")
    store = CustomerStore(data_dir=tmp_path / "customers")
    mock_llm = _MockGroqLLMService()
    manager = KnowledgeBaseManager(
        store=store,
        uploads_dir=tmp_path / "uploads",
        client_factory=lambda: qdrant,
        llm_service=mock_llm,
    )
    user_repo = UserRepository(collection=_InMemoryMongoCollection())

    import services.knowledge_base.manager as mgr_mod

    def _fake_get_embedder(model_name: str):
        canonical = resolve_embedding_model_name(model_name)
        dim = int(get_embedding_model_info(canonical)["dimension"])
        return _make_fake_embedder(dim), dim, canonical

    monkeypatch.setattr(mgr_mod, "get_embedder", _fake_get_embedder)

    widget_repo = WidgetRepository(collection=_InMemoryWidgetCollection())
    limiter = RateLimiter()
    metrics_repo = _memory_metrics_repo()

    app = create_app()
    app.dependency_overrides[get_kb_manager] = lambda: manager
    app.dependency_overrides[get_user_repository] = lambda: user_repo
    app.dependency_overrides[get_widget_repository] = lambda: widget_repo
    app.dependency_overrides[get_widget_rate_limiter] = lambda: limiter
    app.dependency_overrides[get_metrics_repository] = lambda: metrics_repo  # never the real database
    return TestClient(app)


def _signup_and_auth_headers(
    client: TestClient,
    email: str = "alice@example.com",
    password: str = "secret123",
    name: str = "Alice",
    country: str = "India",
    business_name: Optional[str] = "Acme SaaS",
    business_niche: Optional[str] = "B2B Support",
    customer_id: str = "acme_corp",
) -> Dict[str, str]:
    payload: Dict[str, Any] = {
        "email": email,
        "password": password,
        "name": name,
        "country": country,
        "customer_id": customer_id,
    }
    if business_name is not None:
        payload["business_name"] = business_name
    if business_niche is not None:
        payload["business_niche"] = business_niche

    res = client.post("/api/auth/signup", json=payload)
    assert res.status_code == 201
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_health_and_options(test_client: TestClient) -> None:
    health = test_client.get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok"}

    opts = test_client.get("/api/rag/options")
    assert opts.status_code == 200
    data = opts.json()
    strategy_ids = {s["id"] for s in data["chunking_strategies"]}
    assert strategy_ids == {"fixed", "recursive", "semantic", "late", "agentic"}
    retrieval_ids = {r["id"] for r in data["retrieval_strategies"]}
    assert retrieval_ids == {"top_k", "top_p", "both"}
    assert set(data["system_prompt_required_fields"]) == {"name", "role", "tone"}
    model_names = {m["canonical"] for m in data["embedding_models"]}
    assert "all-MiniLM-L6-v2" in model_names
    assert "gemma-2" in model_names
    # Groq LLM options must be present
    assert "llm" in data
    assert data["llm"]["provider"] == "groq"
    assert data["llm"]["default_model"] == "qwen/qwen3.8-27b"
    assert "llm_model" in data["llm"]["configurable_params"]


def test_user_schema_signup_login_and_profile(test_client: TestClient) -> None:
    # Unauthenticated requests must fail with 401
    assert test_client.get("/api/auth/me").status_code == 401
    assert test_client.get("/api/kb/folders").status_code == 401
    assert test_client.get("/api/rag/config").status_code == 401

    # Missing required fields (name, country) must fail validation (422)
    r_missing = test_client.post(
        "/api/auth/signup",
        json={"email": "incomplete@paviq.ai", "password": "strongpassword"},
    )
    assert r_missing.status_code == 422

    # Signup with optional business_name & business_niche omitted
    r_minimal = test_client.post(
        "/api/auth/signup",
        json={
            "email": "solo@paviq.ai",
            "password": "strongpassword",
            "name": "Solo Founder",
            "country": "USA",
        },
    )
    assert r_minimal.status_code == 201
    solo_user = r_minimal.json()["user"]
    assert solo_user["name"] == "Solo Founder"
    assert solo_user["country"] == "USA"
    assert solo_user["business_name"] is None
    assert solo_user["business_niche"] is None
    assert "hashed_password" not in solo_user

    # Signup with all fields including optional business fields
    r_reg = test_client.post(
        "/api/auth/signup",
        json={
            "email": "user@paviq.ai",
            "password": "strongpassword",
            "name": "Nishant",
            "business_name": "PAVIQ AI",
            "business_niche": "SaaS Customer Support",
            "country": "India",
            "customer_id": "tenant_1",
        },
    )
    assert r_reg.status_code == 201
    reg_data = r_reg.json()
    assert reg_data["token_type"] == "bearer"
    assert reg_data["user"]["email"] == "user@paviq.ai"
    assert reg_data["user"]["name"] == "Nishant"
    assert reg_data["user"]["business_name"] == "PAVIQ AI"
    assert reg_data["user"]["business_niche"] == "SaaS Customer Support"
    assert reg_data["user"]["country"] == "India"
    assert reg_data["user"]["customer_id"] == "tenant_1"

    # Duplicate email returns 409
    r_dup = test_client.post(
        "/api/auth/signup",
        json={
            "email": "user@paviq.ai",
            "password": "strongpassword",
            "name": "Dup",
            "country": "India",
        },
    )
    assert r_dup.status_code == 409

    # Wrong password returns 401
    r_bad = test_client.post(
        "/api/auth/login",
        json={"email": "user@paviq.ai", "password": "wrong"},
    )
    assert r_bad.status_code == 401

    # Valid login returns JWT
    r_login = test_client.post(
        "/api/auth/login",
        json={"email": "user@paviq.ai", "password": "strongpassword"},
    )
    assert r_login.status_code == 200
    token = r_login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    # /api/auth/me returns user profile and PATCH /api/auth/me updates fields
    r_me = test_client.get("/api/auth/me", headers=headers)
    assert r_me.status_code == 200
    assert r_me.json()["business_name"] == "PAVIQ AI"

    r_patch = test_client.patch(
        "/api/auth/me",
        headers=headers,
        json={"business_niche": "AI Chatbots", "country": "Canada"},
    )
    assert r_patch.status_code == 200
    assert r_patch.json()["business_niche"] == "AI Chatbots"
    assert r_patch.json()["country"] == "Canada"


def test_chunking_strategies_and_model_aliases() -> None:
    sample = "First paragraph.\n\nSecond paragraph with more details! Third sentence?"
    for strategy in ("fixed", "recursive", "semantic", "late", "agentic"):
        chunker = get_chunker(
            ChunkingConfig(
                strategy=strategy,
                chunk_size=100,
                chunk_overlap=10,
                min_chunk_size=20,
                max_chunk_size=100,
            )
        )
        chunks = list(chunker(sample))
        assert len(chunks) >= 1

    assert resolve_embedding_model_name("all-MiniLM") == "all-MiniLM-L6-v2"
    assert resolve_embedding_model_name("gamma-2") == "gemma-2"
    assert get_embedding_model_info("gemma-2")["dimension"] == 3584


def test_folder_crud_file_upsert_kb_management_and_reindex(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="kb@example.com", customer_id="acme_corp")

    # 1. Create a folder and a nested one
    r_simple = test_client.post("/api/kb/folders", headers=headers, json={"folder_path": "notes"})
    assert r_simple.status_code == 200
    assert "notes" in r_simple.json()["folders"]

    r_nested = test_client.post("/api/kb/folders", headers=headers, json={"folder_path": "hr/policies/2026"})
    assert r_nested.status_code == 200
    assert "hr" in r_nested.json()["folders"]
    assert "hr/policies/2026" in r_nested.json()["folders"]

    # Delete a folder
    r_del_simple = test_client.delete("/api/kb/folders", headers=headers, params={"folder_path": "notes"})
    assert r_del_simple.status_code == 200
    assert "notes" not in r_del_simple.json()["folders"]

    # 2. Upsert file into folder (and re-upsert same filename cleanly replaces chunks)
    r_upload1 = test_client.post(
        "/api/kb/files",
        headers=headers,
        data={"folder_path": "hr/policies/2026", "tags": "hr, leave"},
        files=[("files", ("leave_policy.txt", b"Old leave policy text.", "text/plain"))],
    )
    assert r_upload1.status_code == 200
    doc_id = r_upload1.json()["results"][0]["doc_id"]

    r_upload2 = test_client.post(
        "/api/kb/files",
        headers=headers,
        data={"folder_path": "hr/policies/2026", "tags": "hr, leave, updated"},
        files=[("files", ("leave_policy.txt", b"Employees receive 24 days of paid annual leave.", "text/plain"))],
    )
    assert r_upload2.status_code == 200
    assert r_upload2.json()["results"][0]["doc_id"] == doc_id
    doc_detail = test_client.get(f"/api/kb/documents/{doc_id}", headers=headers).json()
    assert "24 days" in doc_detail["chunks"][0]["text"]

    # Retagging keeps the text and changes only the tags
    r_tags = test_client.patch(f"/api/kb/documents/{doc_id}", headers=headers, json={"tags": ["hr", " leave ", "hr"]})
    assert r_tags.status_code == 200 and r_tags.json()["tags"] == ["hr", "leave"]
    assert "24 days" in r_tags.json()["chunks"][0]["text"]
    assert test_client.patch("/api/kb/documents/missing", headers=headers, json={"tags": []}).status_code == 404

    # 3. Dump knowledge & rename folder
    r_dump = test_client.post(
        "/api/kb/dumps",
        headers=headers,
        json={
            "folder_path": "support/faq",
            "tags": ["billing"],
            "dumps": [
                {"title": "Refund Policy", "text": "Refunds are processed within 5 business days."}
            ],
        },
    )
    assert r_dump.status_code == 200

    r_rename = test_client.patch(
        "/api/kb/folders",
        headers=headers,
        json={"old_folder_path": "support/faq", "new_folder_path": "support/billing_faq"},
    )
    assert r_rename.status_code == 200
    assert "support/billing_faq" in r_rename.json()["folders"]

    # 4. Switch embedding strategy + chunking strategy and reindex KB
    test_client.put(
        "/api/rag/config",
        headers=headers,
        json={
            "chunking": {"strategy": "fixed", "chunk_size": 200, "chunk_overlap": 20},
            "embedding_model": "gemma-2",
        },
    )
    r_reindex = test_client.post("/api/kb/reindex", headers=headers)
    assert r_reindex.status_code == 200
    reindex_data = r_reindex.json()
    assert reindex_data["embedding_model"] == "gemma-2"
    assert reindex_data["chunking_strategy"] == "fixed"
    assert reindex_data["reindexed_files"] == 1
    assert reindex_data["reindexed_dumps"] == 1

    # Verify reindexed docs still exist in new collection with tags preserved
    docs_after = test_client.get("/api/kb/documents", headers=headers).json()
    assert docs_after["total"] == 2

    # 5. Delete document and folder
    assert test_client.delete(f"/api/kb/documents/{doc_id}", headers=headers).status_code == 200
    assert test_client.get(f"/api/kb/documents/{doc_id}", headers=headers).status_code == 404

    r_del_folder = test_client.delete(
        "/api/kb/folders",
        headers=headers,
        params={"folder_path": "support"},
    )
    assert r_del_folder.status_code == 200
    assert "support/billing_faq" not in r_del_folder.json()["folders"]


def test_folder_scope_ignores_same_named_folders(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="scope@example.com", customer_id="scope_corp")
    for folder, text in [
        ("hr/policies", "HR leave policy: employees get 24 days of paid leave."),
        ("hr/policies/2026", "HR 2026 update: paid leave increases to 25 days."),
        ("finance/policies", "Finance expense policy: receipts are required for all claims."),
    ]:
        res = test_client.post("/api/kb/dumps", headers=headers, json={"folder_path": folder, "dumps": [text]})
        assert res.status_code == 200

    # Search scoped to hr/policies covers its subfolder but not finance/policies
    res = _kb_manager(test_client).retrieve_context("scope_corp", "policy", folder_path="hr/policies")
    assert {r["folder_path"] for r in res["results"]} == {"hr/policies", "hr/policies/2026"}

    # Deleting hr/policies removes it and its subfolder, and leaves finance/policies alone
    assert test_client.delete("/api/kb/folders", headers=headers, params={"folder_path": "hr/policies"}).status_code == 200
    docs = test_client.get("/api/kb/documents", headers=headers).json()["documents"]
    assert {d["folder_path"] for d in docs} == {"finance/policies"}


def test_points_stored_before_folder_ancestors_are_backfilled(tmp_path: Path) -> None:
    qdrant = QdrantClient(":memory:")
    manager = KnowledgeBaseManager(
        store=CustomerStore(data_dir=tmp_path / "customers"),
        uploads_dir=tmp_path / "uploads",
        client_factory=lambda: qdrant,
        llm_service=_MockGroqLLMService(),
    )
    collection, dim, _ = manager._collection_for("legacy_corp")
    create_collection(qdrant, collection, dim)

    # Store points the way older versions did, without the folder_ancestors field
    embed = _make_fake_embedder(dim)
    legacy_points = []
    for folder in ["hr/policies", "hr/policies/2026", "finance/policies"]:
        text = f"Document stored in {folder}"
        for point in create_points([text], embed([text]), folder_path=folder):
            point.payload.pop("folder_ancestors", None)
            legacy_points.append(point)
    upsert_points(qdrant, collection, legacy_points)

    manager.delete_folder("legacy_corp", "hr/policies")

    remaining, _ = qdrant.scroll(collection, limit=10, with_payload=True)
    assert {p.payload["folder_path"] for p in remaining} == {"finance/policies"}
    assert remaining[0].payload["folder_ancestors"] == ["finance", "finance/policies"]


def test_system_prompt_required_fields_and_retrieval_strategies(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="rag@example.com", customer_id="beta_user")

    # Empty tone, name, or role in system_prompt must fail validation (422).
    # (Leaving one out is a partial update that keeps the saved value; see
    # test_partial_config_update_keeps_unsent_fields.)
    r_invalid_prompt = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={
            "system_prompt": {
                "mode": "custom",
                "name": "Nova",
                "role": "Support Agent",
                "tone": "   ",
            }
        },
    )
    assert r_invalid_prompt.status_code == 422

    # Configure retrieval strategy: top_k only
    r_topk = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={
            "chunking": {"strategy": "semantic", "min_chunk_size": 100, "max_chunk_size": 500},
            "embedding_model": "gamma-2",
            "retrieval": {"strategy": "top_k", "top_k": 2},
            "system_prompt": {
                "mode": "custom",
                "name": "Nova",
                "role": "Developer Advocate",
                "tone": "friendly",
                "custom_instructions": "Keep answers concise with code examples.",
            },
        },
    )
    assert r_topk.status_code == 200
    assert r_topk.json()["retrieval"]["strategy"] == "top_k"
    assert r_topk.json()["retrieval"]["top_k"] == 2
    assert r_topk.json()["retrieval"]["top_p"] is None

    # Dump 3 items
    r_dump = test_client.post(
        "/api/kb/dumps",
        headers=headers,
        json={
            "folder_path": "docs/api",
            "tags": ["api", "auth"],
            "dumps": [
                {"title": "Auth Guide", "text": "Use Bearer tokens in the Authorization header for API calls."},
                {"title": "Rate Limits", "text": "API requests are limited to 1000 requests per minute."},
                {"title": "Webhooks", "text": "Verify webhook signatures using HMAC-SHA256 headers."},
            ],
        },
    )
    assert r_dump.status_code == 200

    # Retrieval using configured top_k=2 returns at most 2
    r_ret_k = _kb_manager(test_client).retrieve_context("beta_user", "API authentication")
    assert r_ret_k["retrieval_strategy"] == "top_k"
    assert 1 <= r_ret_k["total"] <= 2

    # Switch customer config to top_p only (no top_k)
    r_topp = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={"retrieval": {"strategy": "top_p", "top_p": 0.7}},
    )
    assert r_topp.status_code == 200
    assert r_topp.json()["retrieval"]["strategy"] == "top_p"
    assert r_topp.json()["retrieval"]["top_p"] == 0.7
    assert r_topp.json()["retrieval"]["top_k"] is None

    r_ret_p = _kb_manager(test_client).retrieve_context("beta_user", "API authentication")
    assert r_ret_p["retrieval_strategy"] == "top_p"
    assert r_ret_p["top_k"] is None
    assert r_ret_p["top_p"] == 0.7
    assert r_ret_p["total"] >= 1

    # Switch customer config to BOTH top_k and top_p with custom values
    r_both = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={"retrieval": {"strategy": "both", "top_k": 2, "top_p": 0.9}},
    )
    assert r_both.status_code == 200
    assert r_both.json()["retrieval"]["strategy"] == "both"
    assert r_both.json()["retrieval"]["top_k"] == 2
    assert r_both.json()["retrieval"]["top_p"] == 0.9

    # Auto-generate system prompt from KB (preserves name, role, tone)
    r_auto = test_client.post(
        "/api/rag/system-prompt/auto-generate",
        headers=headers,
        json={"save": True},
    )
    assert r_auto.status_code == 200
    assert "Nova" in r_auto.json()["system_prompt"]
    assert "Developer Advocate" in r_auto.json()["system_prompt"]
    assert "friendly" in r_auto.json()["system_prompt"]

    # The Playground's stream lists its sources first, then the answer
    r_chat = test_client.post("/api/rag/chat/stream", headers=headers, json={"message": "How do I authenticate?"})
    assert r_chat.status_code == 200
    events = _sse_events(r_chat.text)
    assert len(events[0]["sources"]) >= 1 and "score" in events[0]["sources"][0]
    assert "".join(e.get("delta", "") for e in events[1:-1] if isinstance(e, dict))
    assert events[-2]["done"] is True and events[-1] == "[DONE]"
    turn = prepare_chat_turn(_kb_manager(test_client), "beta_user", "How do I authenticate?")
    assert turn.config.system_prompt.mode == "auto" and turn.messages[0]["role"] == "system"


def test_groq_llm_config_params(test_client: TestClient) -> None:
    """Verify that llm_model, temperature, max_tokens can be set via PUT /api/rag/config."""
    headers = _signup_and_auth_headers(
        test_client, email="groq@example.com", customer_id="groq_user"
    )

    # Update LLM config params
    r = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={
            "llm_model": "qwen/qwen3.8-27b",
            "temperature": 0.5,
            "max_tokens": 512,
        },
    )
    assert r.status_code == 200
    data = r.json()
    assert data["llm_model"] == "qwen/qwen3.8-27b"
    assert data["temperature"] == 0.5
    assert data["max_tokens"] == 512

    # Out-of-range temperature must fail (422)
    r_bad = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={"temperature": 5.0},
    )
    assert r_bad.status_code == 422

    # Out-of-range max_tokens must fail (422)
    r_bad2 = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={"max_tokens": 32},
    )
    assert r_bad2.status_code == 422

    # Chat with custom LLM params — mock LLM used so no real API call
    test_client.post(
        "/api/kb/dumps",
        headers=headers,
        json={
            "dumps": ["Groq powers the PAVIQ AI chatbot with ultra-fast inference."],
        },
    )
    # Streaming chat endpoint (/api/rag/chat/stream)
    r_stream = test_client.post(
        "/api/rag/chat/stream",
        headers=headers,
        json={"message": "What powers PAVIQ?"},
    )
    assert r_stream.status_code == 200
    assert r_stream.headers["content-type"].startswith("text/event-stream")
    body = r_stream.text
    assert '"delta": "[MOCK "' in body
    assert '"done": true' in body
    assert "data: [DONE]" in body
    done = [e for e in _sse_events(body) if isinstance(e, dict) and e.get("done")][0]
    assert done["model"] == "qwen/qwen3.8-27b" and done["usage"] is not None


def test_same_size_embedding_switch_only_searches_matching_vectors(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="embed@example.com", customer_id="embed_corp")
    test_client.post(
        "/api/kb/dumps",
        headers=headers,
        json={"dumps": [{"title": "Old", "text": "Refunds take five business days."}]},
    )

    # all-MiniLM-L6-v2 and bge-small-en-v1.5 are both 384-dim, so they share a collection
    r_switch = test_client.put("/api/rag/config", headers=headers, json={"embedding_model": "bge-small-en-v1.5"})
    assert r_switch.status_code == 200
    test_client.post(
        "/api/kb/dumps",
        headers=headers,
        json={"dumps": [{"title": "New", "text": "Shipping takes two business days."}]},
    )

    def _searched_files() -> set:
        res = _kb_manager(test_client).retrieve_context("embed_corp", "business days")
        return {r["file_name"] for r in res["results"]}

    # Vectors from the old model must not be compared with queries embedded by the new one
    assert _searched_files() == {"New"}

    # Reindexing re-embeds everything with the current model, so both are searchable again
    assert test_client.post("/api/kb/reindex", headers=headers).status_code == 200
    assert _searched_files() == {"Old", "New"}


def test_partial_config_update_keeps_unsent_fields(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="partial@example.com", customer_id="partial_corp")

    def _put(body: Dict[str, Any]):
        return test_client.put("/api/rag/config", headers=headers, json=body)

    assert _put({
        "chunking": {"strategy": "fixed", "chunk_size": 200, "chunk_overlap": 20},
        "retrieval": {"top_k": 3, "max_candidates": 77, "score_threshold": 0.4},
    }).status_code == 200

    # Changing only the chunking strategy keeps the saved chunk size and overlap
    chunking = _put({"chunking": {"strategy": "semantic"}}).json()["chunking"]
    assert (chunking["strategy"], chunking["chunk_size"], chunking["chunk_overlap"]) == ("semantic", 200, 20)

    # Sending only top_p switches the strategy to top_p and keeps the other retrieval settings
    retrieval = _put({"retrieval": {"top_p": 0.8}}).json()["retrieval"]
    assert (retrieval["strategy"], retrieval["top_p"], retrieval["top_k"]) == ("top_p", 0.8, None)
    assert (retrieval["max_candidates"], retrieval["score_threshold"]) == (77, 0.4)

    # An explicit null clears a nullable setting
    assert _put({"retrieval": {"score_threshold": None}}).json()["retrieval"]["score_threshold"] is None

    # A partial system prompt keeps the saved name and role
    prompt = _put({"system_prompt": {"mode": "custom", "tone": "friendly"}}).json()["system_prompt"]
    assert (prompt["name"], prompt["role"], prompt["tone"]) == ("PAVIQ Assistant", "Knowledge Base Assistant", "friendly")

    # The merged result is still validated: overlap must stay below the saved chunk size of 200
    assert _put({"chunking": {"chunk_overlap": 300}}).status_code == 422
    assert test_client.get("/api/rag/config", headers=headers).json()["chunking"]["chunk_overlap"] == 20


def test_saving_unchanged_prompt_settings_keeps_generated_prompt(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="prompt@example.com", customer_id="prompt_corp")
    # What the settings page sends on every Save: the whole prompt section, but no generated_prompt
    ui_prompt = {"mode": "auto", "name": "Nova", "role": "Support Agent", "tone": "friendly", "custom_instructions": None}

    r_saved = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={"system_prompt": {**ui_prompt, "generated_prompt": "SAVED AUTO PROMPT"}},
    )
    assert r_saved.json()["resolved_system_prompt"] == "SAVED AUTO PROMPT"

    # Pressing Save again with nothing changed must not throw the generated prompt away
    r_resave = test_client.put("/api/rag/config", headers=headers, json={"system_prompt": ui_prompt})
    assert r_resave.json()["resolved_system_prompt"] == "SAVED AUTO PROMPT"

    # Changing the tone feeds into the auto prompt, so it is regenerated
    r_tone = test_client.put("/api/rag/config", headers=headers, json={"system_prompt": {**ui_prompt, "tone": "concise"}})
    assert r_tone.json()["resolved_system_prompt"] != "SAVED AUTO PROMPT"
    assert "concise" in r_tone.json()["resolved_system_prompt"]


def test_reindex_replaces_old_dump_chunks(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="rechunk@example.com", customer_id="rechunk_corp")
    test_client.put(
        "/api/rag/config",
        headers=headers,
        json={"chunking": {"strategy": "fixed", "chunk_size": 60, "chunk_overlap": 0}},
    )
    r_dump = test_client.post(
        "/api/kb/dumps",
        headers=headers,
        json={"dumps": [{"title": "Refunds", "text": "Refunds take five business days. " * 8}]},
    )
    doc_id = r_dump.json()["doc_ids"][0]
    assert len(test_client.get(f"/api/kb/documents/{doc_id}", headers=headers).json()["chunks"]) > 1

    # A bigger chunk size turns the dump into one chunk; the old smaller chunks must not survive
    test_client.put(
        "/api/rag/config",
        headers=headers,
        json={"chunking": {"strategy": "fixed", "chunk_size": 2000, "chunk_overlap": 0}},
    )
    assert test_client.post("/api/kb/reindex", headers=headers).status_code == 200
    assert len(test_client.get(f"/api/kb/documents/{doc_id}", headers=headers).json()["chunks"]) == 1


def test_groq_model_env_sets_default_llm_model(test_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GROQ_MODEL", "example/env-default-model")
    headers = _signup_and_auth_headers(test_client, email="envmodel@example.com", customer_id="envmodel_corp")

    assert test_client.get("/api/rag/config", headers=headers).json()["llm_model"] == "example/env-default-model"
    assert test_client.get("/api/rag/options").json()["llm"]["default_model"] == "example/env-default-model"


def test_app_refuses_to_start_without_jwt_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
        create_app()


# ---------------------------------------------------------------------------
# Website widget
# ---------------------------------------------------------------------------
def _sse_events(body: str) -> list:
    events = []
    for block in body.split("\n\n"):
        block = block.strip()
        if not block.startswith("data: "):
            continue
        payload = block[len("data: "):]
        events.append(payload if payload == "[DONE]" else json.loads(payload))
    return events


def _kb_manager(client: TestClient) -> KnowledgeBaseManager:
    return client.app.dependency_overrides[get_kb_manager]()


def _live_widget(client: TestClient, headers: Dict[str, str], domains: Sequence[str], **fields: Any) -> str:
    res = client.patch("/api/widget", headers=headers, json={"allowed_domains": list(domains), **fields})
    assert res.status_code == 200, res.text
    return res.json()["public_key"]


def test_widget_domain_rules() -> None:
    assert normalize_domain("https://Shop.Acme.com/cart?x=1") == "shop.acme.com"
    assert normalize_domain("acme.com:443") == "acme.com"
    assert normalize_domain("http://localhost:3000/") == "localhost:3000"
    assert normalize_domain("127.0.0.1:5500") == "127.0.0.1:5500"
    assert normalize_domain("*.Acme.com") == "*.acme.com"
    assert normalize_domain("bücher.de") == "xn--bcher-kva.de"
    assert normalize_domains(["acme.com", "ACME.com", "www.acme.com"]) == ["acme.com", "www.acme.com"]
    for bad in ["", "*", "*.com", "acme", "ftp://acme.com", "javascript:alert(1)", "*.localhost",
                "ac*me.com", "-acme.com", "acme.com:99999", "user@acme.com"]:
        with pytest.raises(DomainError):
            normalize_domain(bad)
    # 0.0.0.0 is what servers print, not a website, and it doesn't mean "every site"
    for zero in ["0.0.0.0", "0.0.0.0:8000", "http://0.0.0.0:8000/"]:
        with pytest.raises(DomainError, match="address bar"):
            normalize_domain(zero)
    # ...but one saved before that rule doesn't stop the customer editing the rest of the list
    assert normalize_domains(["0.0.0.0", "Acme.com"], saved=["0.0.0.0"]) == ["0.0.0.0", "acme.com"]
    with pytest.raises(DomainError):
        normalize_domains([f"site{i}.com" for i in range(21)])

    allowed = ["acme.com", "*.docs.io", "localhost:3000"]
    assert is_origin_allowed("https://acme.com", allowed)
    assert is_origin_allowed("https://www.acme.com", allowed)
    assert is_origin_allowed("http://acme.com:8080", allowed)        # no port in the entry: any port
    assert not is_origin_allowed("https://shop.acme.com", allowed)   # subdomains need *.acme.com
    assert not is_origin_allowed("https://acme.com.evil.com", allowed)
    assert not is_origin_allowed("https://evilacme.com", allowed)
    assert is_origin_allowed("https://docs.io", allowed)
    assert is_origin_allowed("https://eu.help.docs.io", allowed)
    assert not is_origin_allowed("https://notdocs.io", allowed)
    assert is_origin_allowed("http://localhost:3000", allowed)
    assert not is_origin_allowed("http://localhost:5173", allowed)
    for opaque in ["null", None, "", "file://", "chrome-extension://abc"]:
        assert not is_origin_allowed(opaque, allowed)


def test_widget_studio_api_manages_allowed_websites(test_client: TestClient) -> None:
    assert test_client.get("/api/widget").status_code == 401
    headers = _signup_and_auth_headers(
        test_client, email="widget@example.com", customer_id="widget_co", business_name="Widget Co"
    )

    first = test_client.get("/api/widget", headers=headers)
    assert first.status_code == 200
    widget = first.json()
    assert re.fullmatch(r"pvq_live_[a-f0-9]{24}", widget["public_key"])
    assert widget["status"] == "needs_website" and widget["allowed_domains"] == []
    assert widget["appearance"]["title"] == "Widget Co"
    assert widget["script_url"].endswith("/static/widget.js")
    assert test_client.get("/api/widget", headers=headers).json()["public_key"] == widget["public_key"]

    res = test_client.patch(
        "/api/widget", headers=headers,
        json={"allowed_domains": ["https://WidgetCo.com/pricing", "localhost:3000", "widgetco.com"]},
    )
    assert res.status_code == 200
    assert res.json()["allowed_domains"] == ["widgetco.com", "localhost:3000"]
    assert res.json()["status"] == "live"

    bad = test_client.patch("/api/widget", headers=headers, json={"allowed_domains": ["*.com"]})
    assert bad.status_code == 422 and "valid domain" in bad.json()["detail"]

    # Appearance and scope merge: fields not sent keep their values
    res = test_client.patch(
        "/api/widget", headers=headers,
        json={
            "appearance": {"accent_color": "#123456", "suggestions": ["Pricing?", " ", "Refunds?"]},
            "scope": {"folder_path": "/public/"},
        },
    )
    data = res.json()
    assert data["appearance"]["accent_color"] == "#123456"
    assert data["appearance"]["title"] == "Widget Co"
    assert data["appearance"]["suggestions"] == ["Pricing?", "Refunds?"]
    assert data["scope"]["folder_path"] == "public"
    assert data["allowed_domains"] == ["widgetco.com", "localhost:3000"]
    assert test_client.patch("/api/widget", headers=headers, json={"appearance": {"accent_color": "teal"}}).status_code == 422
    assert test_client.patch("/api/widget", headers=headers, json={"appearance": {"title": "  "}}).status_code == 422

    assert test_client.patch("/api/widget", headers=headers, json={"enabled": False}).json()["status"] == "paused"

    rotated = test_client.post("/api/widget/rotate-key", headers=headers).json()
    assert rotated["public_key"] != widget["public_key"]
    assert rotated["allowed_domains"] == ["widgetco.com", "localhost:3000"]


def test_public_widget_only_works_on_allowed_websites(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="site@example.com", customer_id="site_co")
    key = test_client.get("/api/widget", headers=headers).json()["public_key"]
    config_url = f"/api/public/v1/widgets/{key}/config"

    # A new widget allows no websites at all
    res = test_client.get(config_url, headers={"Origin": "https://site.co"})
    assert res.status_code == 403 and res.json()["detail"]["code"] == "origin_not_allowed"

    _live_widget(test_client, headers, ["site.co"])
    ok = test_client.get(config_url, headers={"Origin": "https://www.site.co"})
    assert ok.status_code == 200
    cfg = ok.json()
    assert cfg["title"] and cfg["preview"] is False
    assert not {"customer_id", "allowed_domains", "public_key", "scope", "system_prompt"} & cfg.keys()

    # Other sites, file:// pages and clients without an Origin are refused
    assert test_client.get(config_url, headers={"Origin": "https://evil.example"}).json()["detail"]["code"] == "origin_not_allowed"
    assert test_client.get(config_url, headers={"Origin": "null"}).json()["detail"]["code"] == "origin_required"
    assert test_client.get(config_url).status_code == 403

    # The studio sees where the widget loaded and which sites were refused: a file page
    # ("null") is listed with nothing to allow; a client without an Origin isn't listed
    widget = test_client.get("/api/widget", headers=headers).json()
    assert widget["last_seen"]["origin"] == "https://www.site.co"
    blocked = widget["blocked_origins"]
    assert [b["origin"] for b in blocked] == ["null", "https://evil.example"]  # site.co is allowed now
    assert blocked[0]["suggested_entry"] is None
    assert blocked[1]["suggested_entry"] == "evil.example"

    # Paused: hidden on every site, but the owner can still preview it from the studio
    test_client.patch("/api/widget", headers=headers, json={"enabled": False})
    assert test_client.get(config_url, headers={"Origin": "https://site.co"}).json()["detail"]["code"] == "widget_paused"
    preview = test_client.get(config_url, headers=headers)
    assert preview.status_code == 200 and preview.json()["preview"] is True

    other = _signup_and_auth_headers(test_client, email="other@example.com", customer_id="other_co")
    assert test_client.get(config_url, headers=other).json()["detail"]["code"] == "not_owner"
    assert test_client.get(config_url, headers={"Authorization": "Bearer not-a-token"}).status_code == 401

    assert test_client.get(
        "/api/public/v1/widgets/pvq_live_000000000000000000000000/config", headers={"Origin": "https://site.co"}
    ).status_code == 404
    assert test_client.get("/api/public/v1/widgets/not-a-key/config").status_code == 422

    # After a key rotation the old snippet stops working
    test_client.patch("/api/widget", headers=headers, json={"enabled": True})
    test_client.post("/api/widget/rotate-key", headers=headers)
    assert test_client.get(config_url, headers={"Origin": "https://site.co"}).status_code == 404


def test_studio_explains_widget_setup_mistakes(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="mistakes@example.com", customer_id="mistakes_co")
    key = _live_widget(test_client, headers, ["site.co"])
    config_url = f"/api/public/v1/widgets/{key}/config"

    # Opened by double-clicking the file: refused, and listed until the widget loads on a website
    assert test_client.get(config_url, headers={"Origin": "null"}).status_code == 403
    listed = test_client.get("/api/widget", headers=headers).json()["blocked_origins"]
    assert [b["origin"] for b in listed] == ["null"]
    assert test_client.get(config_url, headers={"Origin": "https://site.co"}).status_code == 200
    assert test_client.get("/api/widget", headers=headers).json()["blocked_origins"] == []

    # 0.0.0.0 typed as "allow everything" is refused with what to enter instead
    res = test_client.patch("/api/widget", headers=headers, json={"allowed_domains": ["site.co", "0.0.0.0"]})
    assert res.status_code == 422 and "address bar" in res.json()["detail"]

    # One saved before that rule doesn't block other edits, and can still be removed
    repo = test_client.app.dependency_overrides[get_widget_repository]()
    repo.update("mistakes_co", {"allowed_domains": ["site.co", "0.0.0.0"]})
    res = test_client.patch(
        "/api/widget", headers=headers, json={"allowed_domains": ["site.co", "0.0.0.0", "localhost:5500"]}
    )
    assert res.status_code == 200 and res.json()["allowed_domains"] == ["site.co", "0.0.0.0", "localhost:5500"]
    res = test_client.patch("/api/widget", headers=headers, json={"allowed_domains": ["site.co", "localhost:5500"]})
    assert res.json()["allowed_domains"] == ["site.co", "localhost:5500"]


def test_public_chat_answers_from_widget_scope_only(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="shop@example.com", customer_id="shop_co")
    test_client.post("/api/kb/dumps", headers=headers, json={
        "folder_path": "public",
        "dumps": [{"title": "Opening hours", "text": "PUBLIC: The shop is open 9am to 6pm, Monday to Saturday."}],
    })
    test_client.post("/api/kb/dumps", headers=headers, json={
        "folder_path": "internal",
        "dumps": [{"title": "Margins", "text": "INTERNAL: Our margin on coffee beans is 62 percent."}],
    })
    key = _live_widget(
        test_client, headers, ["shop.example"],
        scope={"folder_path": "public"}, appearance={"show_sources": True},
    )

    manager = _kb_manager(test_client)
    real_stream = manager.llm_service.stream_chat
    seen_messages: list = []

    def recording_stream(**kwargs: Any):
        seen_messages.append(kwargs["messages"])
        yield from real_stream(**kwargs)

    manager.llm_service.stream_chat = recording_stream  # type: ignore[method-assign]

    res = test_client.post(
        f"/api/public/v1/widgets/{key}/chat",
        headers={"Origin": "https://shop.example"},
        json={
            "message": "and on Sundays?",
            "history": [
                {"role": "user", "content": "When are you open?"},
                {"role": "assistant", "content": "We're open 9am to 6pm, Monday to Saturday."},
            ],
        },
    )
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/event-stream")
    events = _sse_events(res.text)
    assert "".join(e["delta"] for e in events if isinstance(e, dict) and "delta" in e) == "[MOCK STREAM] Groq answer."
    done = next(e for e in events if isinstance(e, dict) and e.get("done"))
    assert done == {"done": True, "sources": [{"title": "Opening hours"}]}  # never "Margins"
    assert events[-1] == "[DONE]"
    for secret in ("INTERNAL", "PUBLIC:", "Context:", "system", "usage", "qwen"):
        assert secret not in res.text

    # The model saw the system prompt, the earlier turns, and only in-scope passages
    messages = seen_messages[0]
    assert messages[0]["role"] == "system"
    assert [m["role"] for m in messages[1:3]] == ["user", "assistant"]
    assert "PUBLIC:" in messages[-1]["content"] and "INTERNAL" not in messages[-1]["content"]
    assert messages[-1]["content"].endswith("Question: and on Sundays?")

    # Sources are hidden unless the widget shows them; visitors can't widen the scope
    _live_widget(test_client, headers, ["shop.example"], appearance={"show_sources": False})
    res = test_client.post(
        f"/api/public/v1/widgets/{key}/chat",
        headers={"Origin": "https://shop.example"},
        json={"message": "Margins?", "folder_path": "internal", "tags": ["x"]},
    )
    assert res.status_code == 200
    assert next(e for e in _sse_events(res.text) if isinstance(e, dict) and e.get("done"))["sources"] == []
    assert "INTERNAL" not in seen_messages[-1][-1]["content"]

    # Refused sites never reach the model
    calls = len(seen_messages)
    blocked = test_client.post(
        f"/api/public/v1/widgets/{key}/chat", headers={"Origin": "https://copycat.example"}, json={"message": "Hi"}
    )
    assert blocked.status_code == 403 and len(seen_messages) == calls
    assert test_client.post(
        f"/api/public/v1/widgets/{key}/chat", headers={"Origin": "https://shop.example"}, json={"message": "   "}
    ).status_code == 422


def test_widget_system_prompt_says_nothing_outside_its_scope(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="scoped@example.com", customer_id="scoped_co")
    for folder, title in (("cafe", "Menu"), ("energy research", "Solar PV notes")):
        test_client.post("/api/kb/dumps", headers=headers, json={
            "folder_path": folder, "dumps": [{"title": title, "text": f"Notes for {folder}."}],
        })
    key = _live_widget(test_client, headers, ["cafe.example"], scope={"folder_path": "cafe"})

    # The auto prompt is written from the whole knowledge base, so it names the other folder
    manager = _kb_manager(test_client)
    cfg = manager.store.get_config("scoped_co")
    cfg.system_prompt.mode = "auto"
    cfg.system_prompt.name = "Cafe Assistant"
    cfg.system_prompt.generated_prompt = (
        "You are Cafe Assistant. The knowledge base covers the cafe and energy research "
        "(Q4_Solar_PV_Systems.pdf, IoT monitoring)."
    )
    manager.store.save_config(cfg)

    real_stream = manager.llm_service.stream_chat
    seen: list = []

    def recording_stream(**kwargs: Any):
        seen.append(kwargs["messages"][0]["content"])
        yield from real_stream(**kwargs)

    manager.llm_service.stream_chat = recording_stream  # type: ignore[method-assign]

    def widget_system_prompt() -> str:
        res = test_client.post(
            f"/api/public/v1/widgets/{key}/chat",
            headers={"Origin": "https://cafe.example"}, json={"message": "What else do you know about?"},
        )
        assert res.status_code == 200
        return seen[-1]

    prompt = widget_system_prompt()
    assert "Cafe Assistant" in prompt and "Answer only from the context" in prompt
    for leak in ("energy", "Solar", "PV", "IoT", ".pdf"):
        assert leak not in prompt, leak

    # The studio Playground still uses the full prompt: it's the owner asking
    assert prepare_chat_turn(manager, "scoped_co", "hi").system_prompt == cfg.system_prompt.generated_prompt

    # A custom prompt is the owner's own words: kept, with the same rules
    cfg.system_prompt.mode = "custom"
    cfg.system_prompt.custom_instructions = "Mention the loyalty card when asked about prices."
    manager.store.save_config(cfg)
    prompt = widget_system_prompt()
    assert "Mention the loyalty card" in prompt and "Answer only from the context" in prompt


def test_changing_widget_scope_starts_conversations_afresh(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="fresh@example.com", customer_id="fresh_co")
    key = _live_widget(test_client, headers, ["site.co"])
    config_url = f"/api/public/v1/widgets/{key}/config"

    def scope_version() -> str:
        return test_client.get(config_url, headers={"Origin": "https://site.co"}).json()["scope_version"]

    assert scope_version() == ""  # never changed: conversations kept before this existed stay
    _live_widget(test_client, headers, ["site.co"], scope={"folder_path": "cafe"})
    first = scope_version()
    assert re.fullmatch(r"[0-9a-f]{12}", first)  # random: says nothing about the folder

    # Looks, sources and re-saving the same scope keep visitors' conversations
    _live_widget(test_client, headers, ["site.co"], scope={"folder_path": "cafe"},
                 appearance={"title": "Cafe help", "show_sources": True})
    assert scope_version() == first
    # Answering from other documents starts them afresh
    _live_widget(test_client, headers, ["site.co"], scope={"folder_path": "energy"})
    assert scope_version() not in ("", first)


def test_public_chat_is_rate_limited(test_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PAVIQ_WIDGET_VISITOR_MSGS_PER_MIN", "2")
    headers = _signup_and_auth_headers(test_client, email="busy@example.com", customer_id="busy_co")
    key = _live_widget(test_client, headers, ["busy.example"])
    url = f"/api/public/v1/widgets/{key}/chat"
    origin = {"Origin": "https://busy.example"}

    assert test_client.post(url, headers=origin, json={"message": "one"}).status_code == 200
    assert test_client.post(url, headers=origin, json={"message": "two"}).status_code == 200
    limited = test_client.post(url, headers=origin, json={"message": "three"})
    assert limited.status_code == 429
    assert limited.json()["detail"]["code"] == "rate_limited"
    assert 1 <= int(limited.headers["retry-after"]) <= 60

    clock = [0.0]
    limiter = RateLimiter(clock=lambda: clock[0])
    rules = [("visitor", 2, 60.0), ("site", 3, 60.0)]
    assert limiter.hit(rules) is None and limiter.hit(rules) is None
    assert limiter.hit(rules) == 60          # visitor limit reached
    assert limiter.hit([("site", 3, 60.0)]) is None   # the refused hit didn't count against the site
    clock[0] = 61.0
    assert limiter.hit(rules) is None        # window passed


def test_stream_failure_becomes_error_event(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="flaky@example.com", customer_id="flaky_co")
    key = _live_widget(test_client, headers, ["flaky.example"])
    manager = _kb_manager(test_client)

    def broken_stream(**kwargs: Any):
        yield 'data: {"delta": "Partial "}\n\n'
        raise RuntimeError("upstream exploded")

    manager.llm_service.stream_chat = broken_stream  # type: ignore[method-assign]

    studio = test_client.post("/api/rag/chat/stream", headers=headers, json={"message": "Hi"})
    assert studio.status_code == 200
    events = _sse_events(studio.text)
    assert "sources" in events[0]
    assert events[1] == {"delta": "Partial "}
    assert events[2] == {"error": "The model stopped before finishing: upstream exploded"}
    assert events[-1] == "[DONE]"

    public = test_client.post(
        f"/api/public/v1/widgets/{key}/chat", headers={"Origin": "https://flaky.example"}, json={"message": "Hi"}
    )
    events = _sse_events(public.text)
    assert events[1] == {"error": "Sorry, something went wrong while answering. Please try again."}
    assert "exploded" not in public.text


# ---------------------------------------------------------------------------
# Database outages: a friendly 503 with a reason instead of a bare 500
# ---------------------------------------------------------------------------
from pymongo.errors import AutoReconnect, ConfigurationError, ServerSelectionTimeoutError

import app as app_module
from services.db_errors import OFFLINE, UNREACHABLE, classify_db_error, describe_db_error

# Error texts as pymongo produced them on a Windows machine that lost its internet connection
SRV_NO_NAMESERVERS = (
    "All nameservers failed to answer the query _mongodb._tcp.cluster0.example.mongodb.net. IN SRV: "
    "Server Do53:10.236.119.233@53 answered [WinError 10051] A socket operation was attempted to an unreachable network"
)
SELECTION_DNS_FAILED = (
    "ac-shard-00-01.example.mongodb.net:27017: [Errno 11001] getaddrinfo failed (configured timeouts: "
    "socketTimeoutMS: 20000.0ms, connectTimeoutMS: 20000.0ms), Timeout: 5.0s, Topology Description: "
    "<TopologyDescription id: 1, topology_type: ReplicaSetNoPrimary, servers: [...]>"
)


def _wrapped_dns_error(cause: Exception) -> ConfigurationError:
    """A ConfigurationError chained to a dnspython error, the way pymongo's SRV resolver raises it."""
    try:
        raise ConfigurationError(str(cause)) from cause
    except ConfigurationError as exc:
        return exc


class _UnreachableCollection:
    """A MongoDB collection whose server can't be reached."""

    def __init__(self, error: Exception) -> None:
        self.error = error

    def __getattr__(self, name: str):
        def fail(*args: Any, **kwargs: Any) -> None:
            raise self.error

        return fail


def test_database_errors_are_classified():
    import dns.resolver

    assert classify_db_error(_wrapped_dns_error(dns.resolver.NoNameservers())) == OFFLINE
    assert classify_db_error(_wrapped_dns_error(dns.resolver.LifetimeTimeout(timeout=5.0, errors=[]))) == OFFLINE
    # The name doesn't exist: the lookup worked, so the address is wrong rather than the internet down
    assert classify_db_error(_wrapped_dns_error(dns.resolver.NXDOMAIN())) == UNREACHABLE
    assert classify_db_error(ConfigurationError("Unknown option fooTimeoutMS")) is None  # a genuine setting error

    assert classify_db_error(ServerSelectionTimeoutError(SELECTION_DNS_FAILED)) == OFFLINE
    assert classify_db_error(AutoReconnect("[WinError 10051] A socket operation was attempted to an unreachable network")) == OFFLINE
    assert classify_db_error(ServerSelectionTimeoutError("connection closed, Timeout: 5.0s")) == UNREACHABLE
    assert classify_db_error(ValueError("not a database error")) is None

    line = describe_db_error(ServerSelectionTimeoutError(SELECTION_DNS_FAILED))
    assert line.startswith("ServerSelectionTimeoutError: ac-shard-00-01")
    assert "Topology Description" not in line  # the log stays one readable line


def test_login_during_outage_explains_the_problem(test_client: TestClient):
    offline = UserRepository(collection=_UnreachableCollection(ServerSelectionTimeoutError(SELECTION_DNS_FAILED)))
    test_client.app.dependency_overrides[get_user_repository] = lambda: offline
    body = {"email": "alice@example.com", "password": "secret123"}

    # A browser on the server's own computer (local development) learns its internet is down
    local = TestClient(test_client.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))
    res = local.post("/api/auth/login", json=body)
    assert res.status_code == 503
    assert res.headers["retry-after"] == "15"
    detail = res.json()["detail"]
    assert detail["code"] == "database_unreachable" and detail["reason"] == OFFLINE
    assert "offline" in detail["message"]
    assert detail["technical"].startswith("ServerSelectionTimeoutError:")

    # Anyone else gets a neutral message without infrastructure details
    res = test_client.post("/api/auth/login", json=body)
    assert res.status_code == 503
    detail = res.json()["detail"]
    assert detail == {
        "code": "database_unreachable",
        "reason": "unavailable",
        "message": "Paviq can't reach its database right now. Please try again in a few minutes.",
    }
    assert "mongodb.net" not in res.text

    # An SRV lookup that fails because no DNS server answers counts as offline too
    import dns.resolver

    srv_error = _wrapped_dns_error(dns.resolver.NoNameservers())
    test_client.app.dependency_overrides[get_user_repository] = lambda: UserRepository(collection=_UnreachableCollection(srv_error))
    assert local.post("/api/auth/login", json=body).json()["detail"]["reason"] == OFFLINE


def test_public_widget_outage_reveals_nothing(test_client: TestClient):
    error = ServerSelectionTimeoutError(SELECTION_DNS_FAILED)
    test_client.app.dependency_overrides[get_widget_repository] = lambda: WidgetRepository(collection=_UnreachableCollection(error))
    res = test_client.get(
        "/api/public/v1/widgets/pvq_live_0123456789abcdef01234567/config",
        headers={"Origin": "https://acme.com"},
    )
    assert res.status_code == 503
    assert res.json() == {"detail": {"code": "temporarily_unavailable", "message": "The assistant is temporarily unavailable. Please try again in a moment."}}
    assert res.headers["access-control-allow-origin"] == "*"  # the widget can read why
    assert "mongodb" not in res.text.lower()


def test_database_health_check(test_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(app_module, "ping_database", lambda: None)
    assert test_client.get("/health/db").json() == {
        "status": "ok", "database": "reachable", "vector_store": "reachable",
    }

    def offline() -> None:
        raise ServerSelectionTimeoutError(SELECTION_DNS_FAILED)

    monkeypatch.setattr(app_module, "ping_database", offline)
    local = TestClient(test_client.app, base_url="http://localhost:8000", client=("127.0.0.1", 50000))
    res = local.get("/health/db")
    assert res.status_code == 503 and res.json()["detail"]["reason"] == OFFLINE


def test_unclassified_configuration_error_stays_a_server_error(test_client: TestClient):
    broken = UserRepository(collection=_UnreachableCollection(ConfigurationError("Unknown option fooTimeoutMS")))
    test_client.app.dependency_overrides[get_user_repository] = lambda: broken
    quiet = TestClient(test_client.app, raise_server_exceptions=False)
    res = quiet.post("/api/auth/login", json={"email": "alice@example.com", "password": "secret123"})
    assert res.status_code == 500


# ---------------------------------------------------------------- Qdrant outages
import httpx
from qdrant_client.http.exceptions import ResponseHandlingException, UnexpectedResponse

import services.knowledge_base.vectors as vectors_module
from services.db_errors import MONGODB, QDRANT, classify_outage

HANDSHAKE_TIMEOUT = "_ssl.c:1126: The handshake operation timed out"


class _UnreachableQdrant:
    """A Qdrant client whose every call fails like the real one when the TLS handshake times out."""

    def __getattr__(self, name: str):
        def fail(*args: Any, **kwargs: Any):
            raise ResponseHandlingException(httpx.ConnectTimeout(HANDSHAKE_TIMEOUT))
        return fail


def test_vector_store_errors_are_classified():
    assert classify_outage(ResponseHandlingException(httpx.ConnectTimeout(HANDSHAKE_TIMEOUT))) == (QDRANT, UNREACHABLE)
    assert classify_outage(ResponseHandlingException(httpx.ConnectError("[Errno 11001] getaddrinfo failed"))) == (QDRANT, OFFLINE)
    assert classify_outage(UnexpectedResponse(503, "Service Unavailable", b"", httpx.Headers())) == (QDRANT, UNREACHABLE)
    assert classify_outage(ServerSelectionTimeoutError(SELECTION_DNS_FAILED)) == (MONGODB, OFFLINE)
    # Qdrant answering with something wrong is a bug or a setting, not the network
    assert classify_outage(ResponseHandlingException(ValueError("Expecting value"))) is None
    assert classify_outage(UnexpectedResponse(404, "Not Found", b"", httpx.Headers())) is None


def test_qdrant_outage_explains_the_problem(test_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    headers = _signup_and_auth_headers(test_client, email="docs@example.com", customer_id="docs_co")
    key = _live_widget(test_client, headers, ["docs.example"])
    _kb_manager(test_client)._client_factory = _UnreachableQdrant

    # The studio on the server's own computer learns which database and why
    local = TestClient(test_client.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 50000))
    res = local.get("/api/kb/documents", headers=headers)
    assert res.status_code == 503 and res.headers["retry-after"] == "15"
    detail = res.json()["detail"]
    assert detail["code"] == "database_unreachable"
    assert (detail["service"], detail["reason"]) == (QDRANT, UNREACHABLE)
    assert "Qdrant" in detail["message"]
    assert detail["technical"] == f"ConnectTimeout: {HANDSHAKE_TIMEOUT}"

    # Anyone else: neutral, without naming the infrastructure
    res = test_client.get("/api/kb/documents", headers=headers)
    assert res.status_code == 503
    assert res.json()["detail"]["reason"] == "unavailable" and "qdrant" not in res.text.lower()

    # Website visitors only hear that the assistant is unavailable
    res = test_client.post(
        f"/api/public/v1/widgets/{key}/chat", headers={"Origin": "https://docs.example"}, json={"message": "Hi"}
    )
    assert res.status_code == 503 and res.json()["detail"]["code"] == "temporarily_unavailable"
    assert "qdrant" not in res.text.lower()

    # The studio's "Try again" keeps failing until Qdrant answers, not just MongoDB
    monkeypatch.setattr(app_module, "ping_database", lambda: None)
    res = local.get("/health/db")
    assert res.status_code == 503 and res.json()["detail"]["service"] == QDRANT


def test_server_reuses_one_qdrant_client(monkeypatch: pytest.MonkeyPatch):
    created: list = []
    monkeypatch.setattr(vectors_module, "get_qdrant_client", lambda: created.append(object()) or created[-1])
    vectors_module.get_shared_qdrant_client.cache_clear()
    try:
        first = vectors_module.get_shared_qdrant_client()
        assert vectors_module.get_shared_qdrant_client() is first and len(created) == 1
    finally:
        vectors_module.get_shared_qdrant_client.cache_clear()


# ---------------------------------------------------------------------------
# Metrics: usage counts, visitors' conversations and topics
# ---------------------------------------------------------------------------
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import services.metrics.store as metrics_store
from pymongo.errors import ConnectionFailure
from services.metrics import (
    VisitorTurn,
    answer_declined,
    asked_for_person,
    build_report,
    extract_keywords,
    resolve_timezone,
    top_keywords,
)


def _metrics_repo(client: TestClient) -> MetricsRepository:
    return client.app.dependency_overrides[get_metrics_repository]()


def _ask(
    client: TestClient,
    key: str,
    origin: str,
    message: str,
    conversation_id: Optional[str] = None,
    message_id: Optional[str] = None,
    page: Optional[str] = None,
):
    body: Dict[str, Any] = {"message": message}
    for name, value in (("conversation_id", conversation_id), ("message_id", message_id), ("page", page)):
        if value:
            body[name] = value
    res = client.post(f"/api/public/v1/widgets/{key}/chat", headers={"Origin": origin}, json=body)
    assert res.status_code == 200, res.text
    assert _sse_events(res.text)[-1] == "[DONE]"
    return res


def test_groq_stream_reports_token_usage() -> None:
    """Groq sends token counts on the last chunk (x_groq.usage); the done event must carry them."""

    def chunk(text: Optional[str], usage: Any = None) -> SimpleNamespace:
        choices = [SimpleNamespace(delta=SimpleNamespace(content=text))] if text is not None else []
        return SimpleNamespace(choices=choices, usage=None, x_groq=SimpleNamespace(usage=usage) if usage else None)

    class _Stream:
        def __init__(self, chunks: list) -> None:
            self._chunks = chunks

        def __enter__(self):
            return iter(self._chunks)

        def __exit__(self, *exc: Any) -> None:
            return None

    final_usage = SimpleNamespace(prompt_tokens=19, completion_tokens=2, total_tokens=21)
    chunks = [chunk("Hel"), chunk("lo"), chunk(None, final_usage)]
    client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **kwargs: _Stream(chunks)))
    )
    events = _sse_events("".join(GroqLLMService(client=client).stream_chat([{"role": "user", "content": "Hi"}])))
    assert events[:2] == [{"delta": "Hel"}, {"delta": "lo"}]
    assert events[2]["usage"] == {"prompt_tokens": 19, "completion_tokens": 2, "total_tokens": 21}
    assert events[-1] == "[DONE]"


def test_keywords_from_visitor_questions() -> None:
    assert extract_keywords("What are your opening hours on Sundays?") == [
        ("opening", "opening"), ("hour", "hours"), ("sunday", "sundays"), ("opening hour", "opening hours"),
    ]
    # Plurals share a key with their singular; common words never become keywords
    assert [k for k, _ in extract_keywords("Prices? What is the price")] == ["price"]
    assert extract_keywords("Hi, can you please tell me how?") == []
    # Words that only say where ("near", "behind") are no topic either
    assert [k for k, _ in extract_keywords("Where can I park my car near the cafe?")] == ["park", "car", "cafe"]
    # Links, email addresses and numbers are dropped, so they never show up as "topics"
    keys = [k for k, _ in extract_keywords("Mail john.doe@gmail.com about order 4471, see https://acme.com/x")]
    assert keys == ["mail", "order"]
    # Other scripts keep whole words (a regex \w would split Hindi at its vowel signs)
    assert extract_keywords("हिंदी में कीमत क्या है") == [("हिंदी", "हिंदी"), ("कीमत", "कीमत")]
    assert [k for k, _ in extract_keywords("solar panel ki price kya hai")] == ["solar", "panel", "price", "solar panel"]


def test_top_keywords_count_conversations_and_prefer_phrases() -> None:
    def conversation(*labels: str) -> Dict[str, Any]:
        pairs = [pair for label in labels for pair in extract_keywords(label)]
        return {"keywords": [k for k, _ in pairs], "labels": dict(pairs)}

    docs = [
        conversation("opening hours", "opening hours"),   # twice in one conversation: counts once
        conversation("Opening hours on Sunday"),
        conversation("refund", "opening times"),
        conversation("refunds"),
    ]
    top = top_keywords(docs)
    assert top[:3] == [
        {"key": "opening", "label": "opening", "conversations": 3},
        # On a tie, the phrase comes first: it says more than a single word
        {"key": "opening hour", "label": "opening hours", "conversations": 2},
        # "refund" and "refunds" are one topic, shown as typed most often (a tie keeps the first seen)
        {"key": "refund", "label": "refund", "conversations": 2},
    ]
    # "hour" only ever appears inside "opening hours", so it isn't listed on its own
    assert all(t["key"] != "hour" for t in top)
    # A phrase seen in one conversation only isn't listed
    assert all(t["key"] != "opening time" for t in top)


def test_metrics_follow_the_owners_local_days() -> None:
    repo = _memory_metrics_repo()

    def ask(at: datetime, question: str = "Opening hours?") -> None:
        repo.record_visitor_turn(VisitorTurn(
            customer_id="tz_co", widget_id="w-1234567890", conversation_id=f"c-{at:%d%H%M}xx", origin=None,
            question=question, answer="9 to 6", matched=1, usage={"prompt_tokens": 5, "completion_tokens": 2},
            wait_ms=800, error=False, at=at,
        ))

    utc = timezone.utc
    ask(datetime(2026, 12, 1, 18, 29, tzinfo=utc))   # 23:59 on 1 December in India
    ask(datetime(2026, 12, 1, 18, 31, tzinfo=utc))   # 00:01 on 2 December in India
    ask(datetime(2026, 11, 24, 6, 0, tzinfo=utc))    # in the comparison period
    ask(datetime(2026, 11, 26, 12, 0, tzinfo=utc))   # after the comparison period's end: in neither
    now = datetime(2026, 12, 3, 6, 0, tzinfo=utc)

    india, label = resolve_timezone("Asia/Kolkata", 330)  # by name, or by offset without tzdata
    assert label in ("Asia/Kolkata", "UTC+05:30")
    report = build_report(repo, "tz_co", 7, india, label, now=now)
    by_date = {d["date"]: d for d in report["daily"]}
    assert report["range"] == {"days": 7, "timezone": label, "start": "2026-11-27", "end": "2026-12-03"}
    assert by_date["2026-12-01"]["questions"] == 1 and by_date["2026-12-02"]["questions"] == 1
    assert report["heatmap"][date(2026, 12, 1).weekday()][23] == 1
    assert report["heatmap"][date(2026, 12, 2).weekday()][0] == 1
    assert report["totals"]["questions"] == 2 and report["previous"]["questions"] == 1
    assert report["totals"]["avg_wait_ms"] == 800
    assert report["totals"]["tokens"] == {"total": 14, "visitors": 14, "tests": 0, "preview": 0, "playground": 0}
    assert report["peak"]["day"] == {"date": "2026-12-01", "conversations": 1}

    # The same moments in UTC fall on one day, in one hour
    report = build_report(repo, "tz_co", 7, timezone.utc, "UTC", now=now)
    assert {d["date"]: d["questions"] for d in report["daily"]}["2026-12-01"] == 2
    assert report["peak"]["hour"] == {"weekday": date(2026, 12, 1).weekday(), "hour": 18, "questions": 2}

    # An unknown zone falls back to the browser's offset
    assert resolve_timezone("Not/A_Zone", -300)[1] == "UTC-05:00"


def test_widget_activity_shows_in_metrics(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="cafe@example.com", customer_id="cafe_co")
    test_client.post("/api/kb/dumps", headers=headers, json={
        "folder_path": "menu",
        "dumps": [{"title": "Menu", "text": "Flat white 180 rupees. Vegan cakes every weekend."}],
    })
    key = _live_widget(test_client, headers, ["cafe.example"])
    origin = "https://cafe.example"

    assert test_client.get(f"/api/public/v1/widgets/{key}/config", headers={"Origin": origin}).status_code == 200
    opened = test_client.post(f"/api/public/v1/widgets/{key}/events", headers={"Origin": origin}, json={"type": "open"})
    assert opened.status_code == 204
    _ask(test_client, key, origin, "Do you have vegan cakes?", "conv-aaaa-1111")
    _ask(test_client, key, origin, "What do vegan cakes cost?", "conv-aaaa-1111")
    _ask(test_client, key, origin, "Where can I park?", "conv-bbbb-2222")

    # The owner's own tests count toward tokens only
    preview = test_client.post(f"/api/public/v1/widgets/{key}/chat", headers=headers, json={"message": "Test"})
    assert preview.status_code == 200
    assert test_client.get(f"/api/public/v1/widgets/{key}/config", headers=headers).status_code == 200
    assert test_client.post(f"/api/public/v1/widgets/{key}/events", headers=headers, json={"type": "open"}).status_code == 204
    assert test_client.post("/api/rag/chat/stream", headers=headers, json={"message": "Test"}).status_code == 200

    res = test_client.get("/api/metrics", headers=headers, params={"days": 7, "tz": "UTC"})
    assert res.status_code == 200, res.text
    report = res.json()
    totals = report["totals"]
    assert {k: totals[k] for k in ("loads", "opens", "conversations", "questions")} == {
        "loads": 1, "opens": 1, "conversations": 2, "questions": 3,
    }
    assert totals["answered"] + totals["unanswered"] == 3 and totals["errors"] == 0
    # Mock stream: 14 tokens per answer
    assert totals["tokens"] == {"total": 42 + 14 + 14, "visitors": 42, "tests": 28, "preview": 14, "playground": 14}
    assert report["engagement"]["open_rate"] == 1.0 and report["engagement"]["questions_per_conversation"] == 1.5
    assert sum(d["conversations"] for d in report["daily"]) == 2 and len(report["daily"]) == 7
    # One conversation each; "vegan cakes" isn't listed as a phrase until a second one asks
    assert report["keywords"] == {
        "items": [
            {"key": "cake", "label": "cakes", "conversations": 1},
            {"key": "cost", "label": "cost", "conversations": 1},
            {"key": "park", "label": "park", "conversations": 1},
            {"key": "vegan", "label": "vegan", "conversations": 1},
        ],
        "conversations": 2,
        "capped": False,
    }

    # History: newest first, without messages; a keyword narrows it
    listing = test_client.get("/api/metrics/conversations", headers=headers, params={"days": 7}).json()
    assert [c["first_question"] for c in listing["items"]] == ["Where can I park?", "Do you have vegan cakes?"]
    assert listing["next"] is None
    cafe = listing["items"][1]
    assert cafe["questions"] == 2 and cafe["origin"] == origin and "messages" not in cafe
    filtered = test_client.get("/api/metrics/conversations", headers=headers, params={"keyword": "cake"}).json()
    assert [c["id"] for c in filtered["items"]] == [cafe["id"]]
    page = test_client.get("/api/metrics/conversations", headers=headers, params={"limit": 1}).json()
    assert len(page["items"]) == 1 and page["next"]
    rest = test_client.get("/api/metrics/conversations", headers=headers, params={"limit": 1, "before": page["next"]}).json()
    assert [c["id"] for c in rest["items"]] == [cafe["id"]]

    transcript = test_client.get(f"/api/metrics/conversations/{cafe['id']}", headers=headers).json()
    assert [m["role"] for m in transcript["messages"]] == ["user", "assistant", "user", "assistant"]
    assert transcript["messages"][0]["text"] == "Do you have vegan cakes?"
    assert transcript["messages"][1]["text"] == "[MOCK STREAM] Groq answer."
    assert transcript["messages"][1]["tokens"] == 14

    # Another customer sees none of it, and can't read or delete it
    other = _signup_and_auth_headers(test_client, email="other@example.com", customer_id="other_co")
    assert test_client.get("/api/metrics", headers=other).json()["totals"]["questions"] == 0
    assert test_client.get("/api/metrics/conversations", headers=other).json()["items"] == []
    assert test_client.get(f"/api/metrics/conversations/{cafe['id']}", headers=other).status_code == 404
    assert test_client.delete(f"/api/metrics/conversations/{cafe['id']}", headers=other).status_code == 404

    # Deleting removes the transcript but not the counts
    assert test_client.delete(f"/api/metrics/conversations/{cafe['id']}", headers=headers).status_code == 204
    assert test_client.get(f"/api/metrics/conversations/{cafe['id']}", headers=headers).status_code == 404
    assert len(test_client.get("/api/metrics/conversations", headers=headers).json()["items"]) == 1
    assert test_client.get("/api/metrics", headers=headers).json()["totals"]["conversations"] == 2

    # Bad input
    assert test_client.get("/api/metrics", headers=headers, params={"days": 14}).status_code == 422
    assert test_client.get("/api/metrics", headers=headers, params={"offset": 2000}).status_code == 422
    assert test_client.get("/api/metrics/conversations", headers=headers, params={"before": "soon"}).status_code == 422
    assert test_client.get("/api/metrics").status_code == 401


def test_widget_events_are_checked_and_limited(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="events@example.com", customer_id="events_co")
    key = _live_widget(test_client, headers, ["events.example"])
    url = f"/api/public/v1/widgets/{key}/events"
    origin = {"Origin": "https://events.example"}

    assert test_client.post(url, headers={"Origin": "https://copycat.example"}, json={"type": "open"}).status_code == 403
    assert test_client.post(url, headers=origin, json={"type": "purchase"}).status_code == 422
    assert test_client.post("/api/public/v1/widgets/pvq_live_unknown000/events", headers=origin, json={"type": "open"}).status_code == 404

    statuses = [test_client.post(url, headers=origin, json={"type": "open"}).status_code for _ in range(31)]
    assert statuses[:30] == [204] * 30 and statuses[30] == 429
    assert test_client.get("/api/metrics", headers=headers).json()["totals"]["opens"] == 30


def test_conversations_expire_and_stay_bounded(test_client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(metrics_store, "MAX_QUESTIONS_PER_CONVERSATION", 2)
    headers = _signup_and_auth_headers(test_client, email="long@example.com", customer_id="long_co")
    key = _live_widget(test_client, headers, ["long.example"])
    for question in ("one?", "two?", "three?"):
        _ask(test_client, key, "https://long.example", question, "conv-long-0001")
    _ask(test_client, key, "https://long.example", "From an old widget")  # no conversation id

    repo = _metrics_repo(test_client)
    stored = repo.conversations.docs
    long_one = next(d for d in stored.values() if d["_id"].endswith(":conv-long-0001"))
    assert long_one["questions"] == 2 and len(long_one["messages"]) == 4   # the third isn't stored...
    totals = test_client.get("/api/metrics", headers=headers).json()["totals"]
    assert totals["questions"] == 4 and totals["conversations"] == 2      # ...but it's counted

    # Both kinds of document carry a date for MongoDB's TTL index to delete them by
    last_at = datetime.fromisoformat(long_one["last_at"])
    assert long_one["expires_at"] - last_at == timedelta(days=90)
    slot = next(iter(repo.slots.docs.values()))
    assert slot["expires_at"] - datetime.fromisoformat(slot["slot"]) == timedelta(days=400)
    assert "text" not in json.dumps(slot, default=str)  # counters never hold what visitors wrote


def test_metrics_failures_never_break_a_chat(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="sturdy@example.com", customer_id="sturdy_co")
    key = _live_widget(test_client, headers, ["sturdy.example"])
    repo = _metrics_repo(test_client)
    repo._slots = _UnreachableCollection(ConnectionFailure("metrics database down"))
    repo._conversations = _UnreachableCollection(ConnectionFailure("metrics database down"))

    origin = {"Origin": "https://sturdy.example"}
    assert test_client.get(f"/api/public/v1/widgets/{key}/config", headers=origin).status_code == 200
    assert test_client.post(f"/api/public/v1/widgets/{key}/events", headers=origin, json={"type": "open"}).status_code == 204
    res = _ask(test_client, key, "https://sturdy.example", "Still there?", "conv-sturdy-01")
    assert "".join(e["delta"] for e in _sse_events(res.text) if isinstance(e, dict) and "delta" in e)


def test_answers_that_lack_the_information_count_as_unanswered(test_client: TestClient) -> None:
    # The widget's instructions say to answer "I don't have that information" when the
    # documents don't contain the answer; retrieval alone returns passages for anything
    for reply in (
        "I don't have that information.",
        "I’m sorry, I don’t have details about parking.",
        "Sorry, there's no information about parking in what I have.",
        "Parking isn't mentioned in the information I have.",
        "I couldn't find anything about that.",
        "मेरे पास इसकी जानकारी नहीं है।",
    ):
        assert answer_declined(reply), reply
    for reply in (
        "We're open 9am to 6pm, Monday to Saturday.",
        "Yes! Vegan cakes every weekend.",
        "Our refund policy: " + "x" * 300 + " I don't have more to add.",  # refusals come first
    ):
        assert not answer_declined(reply), reply

    headers = _signup_and_auth_headers(test_client, email="gaps@example.com", customer_id="gaps_co")
    test_client.post("/api/kb/dumps", headers=headers, json={
        "folder_path": "faq", "dumps": [{"title": "Hours", "text": "Open 9 to 6, Monday to Saturday."}],
    })
    key = _live_widget(test_client, headers, ["gaps.example"])
    manager = _kb_manager(test_client)

    def declining_stream(**kwargs: Any):
        yield f"data: {json.dumps({'delta': 'I don’t have that information.'})}\n\n"
        yield f"data: {json.dumps({'done': True, 'model': 'm', 'usage': {'prompt_tokens': 9, 'completion_tokens': 6}})}\n\n"
        yield "data: [DONE]\n\n"

    manager.llm_service.stream_chat = declining_stream  # type: ignore[method-assign]
    _ask(test_client, key, "https://gaps.example", "Where can I park?", "conv-gaps-0001")

    totals = test_client.get("/api/metrics", headers=headers).json()["totals"]
    assert (totals["answered"], totals["unanswered"]) == (0, 1)  # passages were found, but not the answer
    listing = test_client.get("/api/metrics/conversations", headers=headers, params={"show": "unanswered"}).json()
    assert [c["unanswered"] for c in listing["items"]] == [1]
    reply = test_client.get(f"/api/metrics/conversations/{listing['items'][0]['id']}", headers=headers).json()["messages"][1]
    assert reply["matched"] > 0 and reply["answered"] is False


def _declining_stream(**kwargs: Any):
    """A model reply that says the documents don't hold the answer."""
    yield f"data: {json.dumps({'delta': 'I don’t have that information.'})}\n\n"
    yield f"data: {json.dumps({'done': True, 'model': 'm', 'usage': {'prompt_tokens': 9, 'completion_tokens': 6}})}\n\n"
    yield "data: [DONE]\n\n"


def test_visitors_rate_answers(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="rate@example.com", customer_id="rate_co")
    key = _live_widget(test_client, headers, ["rate.example"])
    origin = "https://rate.example"
    url = f"/api/public/v1/widgets/{key}/feedback"
    _ask(test_client, key, origin, "Opening hours?", "conv-rate-0001", message_id="msg-rate-0001")
    _ask(test_client, key, origin, "Do you deliver?", "conv-rate-0001", message_id="msg-rate-0002")

    def rate(message_id: str, rating: Optional[str], request_headers: Optional[Dict[str, str]] = None) -> int:
        body = {"conversation_id": "conv-rate-0001", "message_id": message_id, "rating": rating}
        return test_client.post(url, headers=request_headers or {"Origin": origin}, json=body).status_code

    def numbers() -> tuple:
        report = test_client.get("/api/metrics", headers=headers).json()
        return report["totals"]["helpful"], report["totals"]["not_helpful"], report["engagement"]["satisfaction"]

    assert numbers() == (0, 0, None)
    assert rate("msg-rate-0001", "up") == 204 and rate("msg-rate-0002", "down") == 204
    assert numbers() == (1, 1, 0.5)
    # Changing a rating moves it, the same rating twice counts once, and null takes it back
    assert rate("msg-rate-0002", "up") == 204 and rate("msg-rate-0002", "up") == 204
    assert numbers() == (2, 0, 1.0)
    assert rate("msg-rate-0001", None) == 204
    assert numbers() == (1, 0, 1.0)

    conversation = test_client.get("/api/metrics/conversations", headers=headers).json()["items"][0]
    assert (conversation["helpful"], conversation["not_helpful"]) == (1, 0)
    transcript = test_client.get(f"/api/metrics/conversations/{conversation['id']}", headers=headers).json()
    assert [m["rating"] for m in transcript["messages"] if m["role"] == "assistant"] == [None, "up"]

    assert rate("msg-rate-0002", "down") == 204
    shown = test_client.get("/api/metrics/conversations", headers=headers, params={"show": "not_helpful"}).json()
    assert [c["not_helpful"] for c in shown["items"]] == [1]

    # Unknown answers and the owner's own preview change nothing; bad input is refused
    assert rate("msg-unknown-01", "up") == 204
    assert rate("msg-rate-0001", "up", request_headers=headers) == 204
    assert numbers() == (0, 1, 0.0)
    assert rate("msg-rate-0001", "love") == 422
    assert rate("bad id!", "up") == 422
    assert rate("msg-rate-0001", "up", request_headers={"Origin": "https://copycat.example"}) == 403
    assert test_client.get("/api/metrics/conversations", headers=headers, params={"show": "everything"}).status_code == 422

    # The share rated counts only answers that offered thumbs: an older widget sends no message id
    assert test_client.get("/api/metrics", headers=headers).json()["engagement"]["rated_rate"] == 0.5
    _ask(test_client, key, origin, "Any parking?", "conv-rate-0002")
    report = test_client.get("/api/metrics", headers=headers).json()
    assert report["totals"]["questions"] == 3 and report["engagement"]["rated_rate"] == 0.5


def test_gaps_pages_and_requests_for_a_person(test_client: TestClient) -> None:
    for question in (
        "Can I talk to a real person?",
        "What's your phone number?",
        "Do you have a customer care number?",
        "How do I get in touch?",
        "kisi se baat karni hai",
        "मुझे आपसे बात करनी है",
    ):
        assert asked_for_person(question), question
    for question in ("What are your opening hours?", "Is the person who baked this vegan?", "Do you sell phone cases?"):
        assert not asked_for_person(question), question

    headers = _signup_and_auth_headers(test_client, email="pages@example.com", customer_id="pages_co")
    test_client.post("/api/kb/dumps", headers=headers, json={
        "folder_path": "menu", "dumps": [{"title": "Menu", "text": "Vegan cakes every weekend."}],
    })
    key = _live_widget(test_client, headers, ["pages.example"])
    origin = "https://pages.example"
    manager = _kb_manager(test_client)
    answering = manager.llm_service.stream_chat

    _ask(test_client, key, origin, "Do you have vegan cakes?", "conv-page-0001", page="/menu")
    manager.llm_service.stream_chat = _declining_stream  # type: ignore[method-assign]
    _ask(test_client, key, origin, "Where can I park my car?", "conv-page-0002", page="/visit?utm_source=mail#map")
    _ask(test_client, key, origin, "Can I park my bike outside?", "conv-page-0003", page="/visit")
    _ask(test_client, key, origin, "Can I talk to a real person?", "conv-page-0004", page="/contact")
    manager.llm_service.stream_chat = answering  # type: ignore[method-assign]

    report = test_client.get("/api/metrics", headers=headers).json()
    gaps = report["gaps"]
    assert gaps["questions"] == 3 and len(gaps["recent"]) == 3
    park = next(item for item in gaps["items"] if item["key"] == "park")
    assert park["questions"] == 2
    assert park["example"] in {"Where can I park my car?", "Can I park my bike outside?"}
    assert all(item["key"] != "vegan" for item in gaps["items"])  # answered: no gap
    # Words from exactly the same questions make one gap, in the question's word order
    person = [item for item in gaps["items"] if "person" in item["keys"]]
    assert len(person) == 1 and person[0]["keys"] == ["talk", "real", "person"]
    # ...and words the question puts side by side read as their phrase
    assert person[0]["label"] == "talk · real person" and person[0]["key"] == "talk"
    assert person[0]["questions"] == 1 and person[0]["example"] == "Can I talk to a real person?"
    texts = [item["example"] for item in gaps["items"]]
    assert len(texts) == len({(t, i["questions"]) for t, i in zip(texts, gaps["items"])})
    # Pages are the website's host and the path: never a query string or fragment
    assert report["pages"]["items"] == [
        {"page": "pages.example/visit", "conversations": 2},
        {"page": "pages.example/contact", "conversations": 1},
        {"page": "pages.example/menu", "conversations": 1},
    ]
    assert report["totals"]["person_requests"] == 1
    assert report["engagement"]["fast_rate"] == 1.0 and report["engagement"]["fast_answer_ms"] == 3000
    visitor_tokens = report["totals"]["tokens"]["visitors"]
    assert report["engagement"]["tokens_per_conversation"] == round(visitor_tokens / 4)

    # A slow answer lowers the share that started fast. Answers timed before fast and slow were
    # counted (only the wait was kept, or an earlier "fast" counter without its "slow" twin)
    # stay out of the share, though their waits still count.
    repo = _metrics_repo(test_client)
    repo.count("pages_co", {"questions": 1, "answered": 1, "waits": 1, "wait_ms": 9000})
    repo.count("pages_co", {"questions": 1, "answered": 1, "waits": 1, "wait_ms": 800, "fast": 1})
    repo.record_visitor_turn(VisitorTurn(
        customer_id="pages_co", widget_id="w-1234567890", conversation_id="conv-page-slow1", origin=origin,
        question="Is the cake fresh?", answer="Baked today.", matched=1, usage=None, wait_ms=5000, error=False,
    ))
    later = test_client.get("/api/metrics", headers=headers).json()
    assert (later["totals"]["fast_answers"], later["totals"]["slow_answers"]) == (4, 1)
    assert later["engagement"]["fast_rate"] == 0.8
    assert later["totals"]["avg_wait_ms"] > report["totals"]["avg_wait_ms"]

    def listing(**params: str) -> list:
        res = test_client.get("/api/metrics/conversations", headers=headers, params=params)
        assert res.status_code == 200, res.text
        return sorted(c["first_question"] for c in res.json()["items"])

    assert listing(page="pages.example/visit") == ["Can I park my bike outside?", "Where can I park my car?"]
    assert listing(show="asked_for_person") == ["Can I talk to a real person?"]
    assert listing(show="unanswered", keyword="park") == ["Can I park my bike outside?", "Where can I park my car?"]
    person = test_client.get("/api/metrics/conversations", headers=headers, params={"show": "asked_for_person"}).json()
    asked = test_client.get(f"/api/metrics/conversations/{person['items'][0]['id']}", headers=headers).json()
    assert asked["person_requests"] == 1 and asked["messages"][0]["asked_for_person"] is True

    # A page that isn't a path is dropped, never a reason to refuse the question
    _ask(test_client, key, origin, "Hello?", "conv-page-0005", page="javascript:alert(1)")
    stored = _metrics_repo(test_client).conversations.docs
    assert next(d for d in stored.values() if d["_id"].endswith(":conv-page-0005"))["page"] is None
    assert not any("?" in (d.get("page") or "") or "#" in (d.get("page") or "") for d in stored.values())


def test_time_saved_uses_the_owners_own_minutes(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="saved@example.com", customer_id="saved_co")
    test_client.post("/api/kb/dumps", headers=headers, json={
        "folder_path": "faq", "dumps": [{"title": "Hours", "text": "Open 9 to 6, Monday to Saturday."}],
    })
    key = _live_widget(test_client, headers, ["saved.example"])
    _ask(test_client, key, "https://saved.example", "When are you open?", "conv-saved-001")
    _ask(test_client, key, "https://saved.example", "Open on Saturday?", "conv-saved-001")

    def report() -> Dict[str, Any]:
        return test_client.get("/api/metrics", headers=headers).json()

    # No figure of ours: until the owner gives theirs, there is no estimate
    assert report()["settings"] == {"minutes_per_question": None} and report()["time_saved_minutes"] is None
    saved = test_client.put("/api/metrics/settings", headers=headers, json={"minutes_per_question": 7.5})
    assert saved.status_code == 200 and saved.json() == {"minutes_per_question": 7.5}
    assert report()["totals"]["answered"] == 2 and report()["time_saved_minutes"] == 15.0

    other = _signup_and_auth_headers(test_client, email="saved2@example.com", customer_id="saved_co2")
    assert test_client.get("/api/metrics", headers=other).json()["settings"] == {"minutes_per_question": None}

    for bad in (0, -5, 481, "lots"):
        assert test_client.put("/api/metrics/settings", headers=headers, json={"minutes_per_question": bad}).status_code == 422
    assert test_client.put("/api/metrics/settings", json={"minutes_per_question": 5}).status_code == 401
    cleared = test_client.put("/api/metrics/settings", headers=headers, json={"minutes_per_question": None})
    assert cleared.json() == {"minutes_per_question": None} and report()["time_saved_minutes"] is None


def test_docs_page_replaces_swagger(test_client: TestClient) -> None:
    """/docs is the written documentation; the generated API explorers are not served."""
    for hidden in ("/redoc", "/openapi.json", "/docs/oauth2-redirect"):
        assert test_client.get(hidden).status_code == 404, hidden

    docs = test_client.get("/docs")
    if not (STUDIO_BUILD / "docs.html").exists():
        # A fresh clone: the docs page is built with the studio (npm run build in frontend/studio)
        assert docs.status_code == 503 and "npm run build" in docs.text
        pytest.skip("the studio isn't built, so its docs page can't be checked")
    assert docs.status_code == 200
    assert "text/html" in docs.headers["content-type"]
    assert "<title>Paviq Docs</title>" in docs.text and "swagger" not in docs.text.lower()
    assert docs.headers["cache-control"] == "no-cache"

    # The generic prompt for AI coding tools ships with the build, for the landing page's button
    prompt = test_client.get("/static/studio/ai-prompt.md")
    assert prompt.status_code == 200
    assert "data-paviq-id" in prompt.text and "https://paviq-server.invalid/static/widget.js" in prompt.text
