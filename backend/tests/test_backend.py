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
from app import create_app
from routes import get_kb_manager
from services.auth.db import UserRepository, get_user_repository
from services.knowledge_base.create_qdrant_collection import create_qdrant_collection
from services.knowledge_base.manager import KnowledgeBaseManager
from services.knowledge_base.upsert import create_points, upsert_points
from services.llm.groq_client import DEFAULT_GROQ_MODEL, GroqLLMService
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

    def as_caller(self, **kwargs):
        return lambda prompt: self.complete(prompt=prompt, **kwargs)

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

    app = create_app()
    app.dependency_overrides[get_kb_manager] = lambda: manager
    app.dependency_overrides[get_user_repository] = lambda: user_repo
    app.dependency_overrides[get_widget_repository] = lambda: widget_repo
    app.dependency_overrides[get_widget_rate_limiter] = lambda: limiter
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
        "/api/auth/register",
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

    # 1. Create folder by folder_name and nested folder_path
    r_simple = test_client.post("/api/kb/folders", headers=headers, json={"folder_name": "notes"})
    assert r_simple.status_code == 200
    assert "notes" in r_simple.json()["folders"]

    r_nested = test_client.post("/api/kb/folders", headers=headers, json={"folder_path": "hr/policies/2026"})
    assert r_nested.status_code == 200
    assert "hr" in r_nested.json()["folders"]
    assert "hr/policies/2026" in r_nested.json()["folders"]

    # Delete folder by path
    r_del_simple = test_client.delete("/api/kb/folders/notes", headers=headers)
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

    # Replace via PUT /api/kb/documents/{doc_id}
    r_replace = test_client.put(
        f"/api/kb/documents/{doc_id}",
        headers=headers,
        files={"file": ("leave_policy.txt", b"Updated: 25 days paid leave.", "text/plain")},
    )
    assert r_replace.status_code == 200
    assert "25 days" in test_client.get(f"/api/kb/documents/{doc_id}", headers=headers).json()["chunks"][0]["text"]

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
            "embedding_strategy": "gemma-2",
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
        params={"folder_name": "support", "include_subfolders": True},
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
    res = test_client.post(
        "/api/rag/retrieve",
        headers=headers,
        json={"query": "policy", "top_k": 10, "folder_path": "hr/policies"},
    )
    assert res.status_code == 200
    assert {r["folder_path"] for r in res.json()["results"]} == {"hr/policies", "hr/policies/2026"}

    # Deleting hr/policies removes it and its subfolder, and leaves finance/policies alone
    assert test_client.delete("/api/kb/folders/hr/policies", headers=headers).status_code == 200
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
    create_qdrant_collection(collection, embedding_size=dim, client=qdrant)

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
    r_ret_k = test_client.post(
        "/api/rag/retrieve",
        headers=headers,
        json={"query": "API authentication"},
    )
    assert r_ret_k.status_code == 200
    assert r_ret_k.json()["retrieval_strategy"] == "top_k"
    assert 1 <= r_ret_k.json()["total"] <= 2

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

    r_ret_p = test_client.post(
        "/api/rag/retrieve",
        headers=headers,
        json={"query": "API authentication"},
    )
    assert r_ret_p.status_code == 200
    assert r_ret_p.json()["retrieval_strategy"] == "top_p"
    assert r_ret_p.json()["top_k"] is None
    assert r_ret_p.json()["top_p"] == 0.7
    assert r_ret_p.json()["total"] >= 1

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

    # Chat endpoint
    r_chat = test_client.post(
        "/api/rag/chat",
        headers=headers,
        json={"message": "How do I authenticate?"},
    )
    assert r_chat.status_code == 200
    chat_data = r_chat.json()
    assert chat_data["prompt_mode"] == "auto"
    assert len(chat_data["sources"]) >= 1
    assert chat_data["messages"][0]["role"] == "system"
    # Groq response fields must be present
    assert "answer" in chat_data
    assert "model" in chat_data
    assert isinstance(chat_data["answer"], str) and len(chat_data["answer"]) > 0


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
    r_chat = test_client.post(
        "/api/rag/chat",
        headers=headers,
        json={"message": "What powers PAVIQ?"},
    )
    assert r_chat.status_code == 200
    chat_data = r_chat.json()
    assert "answer" in chat_data
    assert "model" in chat_data
    assert chat_data["model"] == "qwen/qwen3.8-27b"
    # Mock returns usage dict
    assert chat_data["usage"] is not None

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
        res = test_client.post("/api/rag/retrieve", headers=headers, json={"query": "business days", "top_k": 10})
        assert res.status_code == 200
        return {r["file_name"] for r in res.json()["results"]}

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


def test_app_refuses_to_start_without_jwt_secret(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_security, "_ENV_PATH", tmp_path / "missing.env")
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

    # The studio sees where the widget loaded and which sites were refused
    widget = test_client.get("/api/widget", headers=headers).json()
    assert widget["last_seen"]["origin"] == "https://www.site.co"
    assert [b["origin"] for b in widget["blocked_origins"]] == ["https://evil.example"]  # site.co is allowed now
    assert widget["blocked_origins"][0]["suggested_entry"] == "evil.example"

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
    assert events[0] == {"delta": "Partial "}
    assert events[1] == {"error": "The model stopped before finishing: upstream exploded"}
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
    assert test_client.get("/health/db").json() == {"status": "ok", "database": "reachable"}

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
