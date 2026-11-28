import hashlib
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

from app import create_app
from routes import get_kb_manager
from services.auth.db import UserRepository, get_user_repository
from services.knowledge_base.manager import KnowledgeBaseManager
from services.llm.groq_client import GroqLLMService
from services.rag.config import (
    ChunkingConfig,
    CustomerStore,
    get_chunker,
    get_embedding_model_info,
    resolve_embedding_model_name,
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

    app = create_app()
    app.dependency_overrides[get_kb_manager] = lambda: manager
    app.dependency_overrides[get_user_repository] = lambda: user_repo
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


def test_system_prompt_required_fields_and_retrieval_strategies(test_client: TestClient) -> None:
    headers = _signup_and_auth_headers(test_client, email="rag@example.com", customer_id="beta_user")

    # Missing tone, name, or role in system_prompt must fail validation (422)
    r_invalid_prompt = test_client.put(
        "/api/rag/config",
        headers=headers,
        json={
            "system_prompt": {
                "mode": "custom",
                "name": "Nova",
                "role": "Support Agent",
                # missing tone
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
