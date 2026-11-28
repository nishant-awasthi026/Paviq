const TOKEN_KEY = "paviq_access_token";

const state = {
  token: localStorage.getItem(TOKEN_KEY) || null,
  user: null,
  selectedFolder: null,
  options: null,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function toast(message, type = "info") {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) {
    headers.set("Authorization", `Bearer ${state.token}`);
  }
  if (!(options.body instanceof FormData) && options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    logout(false);
    throw new Error("Session expired. Please login again.");
  }

  const contentType = res.headers.get("content-type") || "";
  const data = contentType.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) {
    const detail = typeof data === "object" && data?.detail ? data.detail : String(data);
    throw new Error(detail || `Request failed (${res.status})`);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Loading helper — disables a button and shows a spinner + label while async
// work is in flight. Returns a restore function.
// ---------------------------------------------------------------------------
const SPINNER = `<span class="btn-spinner"></span>`;

function btnLoad(btn, label) {
  btn._origHTML = btn.innerHTML;
  btn._origDisabled = btn.disabled;
  btn.disabled = true;
  btn.innerHTML = `${SPINNER}${label}`;
  return () => {
    btn.innerHTML = btn._origHTML;
    btn.disabled = btn._origDisabled || false;
  };
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------------------
// Auth & Navigation
// ---------------------------------------------------------------------------
function showAuthView() {
  document.getElementById("auth-view").classList.remove("hidden");
  document.getElementById("app-view").classList.add("hidden");
}

function showAppView() {
  document.getElementById("auth-view").classList.add("hidden");
  document.getElementById("app-view").classList.remove("hidden");
}

function logout(notify = true) {
  state.token = null;
  state.user = null;
  localStorage.removeItem(TOKEN_KEY);
  showAuthView();
  if (notify) toast("Logged out", "info");
}

function renderUserProfile() {
  if (!state.user) return;
  document.getElementById("user-name").textContent = state.user.name || "User";
  document.getElementById("user-email").textContent = state.user.email || "";
  document.getElementById("user-tenant").textContent = `tenant: ${state.user.customer_id}`;
  document.getElementById("user-avatar").textContent = (state.user.name || "U")[0].toUpperCase();
}

function switchTab(tabName) {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.id !== `panel-${tabName}`);
  });
}

async function initApp() {
  if (!state.token) {
    showAuthView();
    return;
  }
  try {
    state.user = await apiFetch("/api/auth/me");
    renderUserProfile();
    showAppView();
    await Promise.all([loadOptions(), loadConfig(), refreshKnowledgeBase()]);
  } catch (err) {
    toast(err.message, "error");
    showAuthView();
  }
}

// ---------------------------------------------------------------------------
// Knowledge Base
// ---------------------------------------------------------------------------
async function refreshKnowledgeBase() {
  await Promise.all([loadFolders(), loadDocuments()]);
}

async function loadFolders() {
  const data = await apiFetch("/api/kb/folders");
  const list = document.getElementById("folder-list");
  const allBtn = document.getElementById("folder-all-btn");
  allBtn.classList.toggle("active", state.selectedFolder === null);

  const kpiFolders = document.getElementById("kpi-folders-count");
  if (kpiFolders) kpiFolders.textContent = (data.folders || []).length;

  list.innerHTML = "";
  if (!data.folders || data.folders.length === 0) {
    list.innerHTML = `<li class="muted small-text">No folders yet.</li>`;
    return;
  }

  for (const fp of data.folders) {
    const li = document.createElement("li");
    li.className = `folder-item ${state.selectedFolder === fp ? "active" : ""}`;
    li.innerHTML = `
      <button type="button" class="folder-name-btn" title="${escapeHtml(fp)}">${escapeHtml(fp)}</button>
      <div class="folder-actions">
        <button type="button" class="btn btn-secondary btn-xs rename-btn">Rename</button>
        <button type="button" class="btn btn-danger del-btn">Del</button>
      </div>
    `;
    li.querySelector(".folder-name-btn").addEventListener("click", () => {
      state.selectedFolder = fp;
      document.getElementById("upload-folder-input").value = fp;
      document.getElementById("dump-folder-input").value = fp;
      loadFolders();
      loadDocuments();
    });
    li.querySelector(".rename-btn").addEventListener("click", async (e) => {
      const next = prompt(`Rename folder "${fp}" to:`, fp);
      if (!next || next.trim() === fp) return;
      const done = btnLoad(e.currentTarget, "…");
      try {
        await apiFetch("/api/kb/folders", {
          method: "PATCH",
          body: JSON.stringify({ old_folder_path: fp, new_folder_path: next.trim() }),
        });
        if (state.selectedFolder === fp) state.selectedFolder = next.trim();
        toast("Folder renamed", "success");
        await refreshKnowledgeBase();
      } catch (err) {
        toast(err.message, "error");
      } finally { done(); }
    });
    li.querySelector(".del-btn").addEventListener("click", async (e) => {
      if (!confirm(`Delete folder "${fp}" and all documents inside it?`)) return;
      const done = btnLoad(e.currentTarget, "…");
      try {
        await apiFetch(`/api/kb/folders?folder_path=${encodeURIComponent(fp)}&include_subfolders=true`, {
          method: "DELETE",
        });
        if (state.selectedFolder === fp) state.selectedFolder = null;
        toast("Folder deleted", "success");
        await refreshKnowledgeBase();
      } catch (err) {
        toast(err.message, "error");
      } finally { done(); }
    });
    list.appendChild(li);
  }
}

async function loadDocuments() {
  const params = new URLSearchParams();
  if (state.selectedFolder) params.set("folder_path", state.selectedFolder);
  const tagVal = document.getElementById("docs-tag-filter").value.trim();
  if (tagVal) params.set("tags", tagVal);

  const qs = params.toString() ? `?${params.toString()}` : "";
  const data = await apiFetch(`/api/kb/documents${qs}`);
  document.getElementById("docs-count").textContent = data.total ?? 0;
  const kpiDocs = document.getElementById("kpi-docs-count");
  if (kpiDocs) kpiDocs.textContent = data.total ?? 0;

  const container = document.getElementById("documents-list");
  container.innerHTML = "";
  if (!data.documents || data.documents.length === 0) {
    container.innerHTML = `<p class="muted small-text">No documents found.</p>`;
    return;
  }

  for (const doc of data.documents) {
    const row = document.createElement("div");
    row.className = "doc-row";
    const title = doc.file_name || doc.title || doc.doc_id;
    const tagsHtml = (doc.tags || [])
      .map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`)
      .join("");
    row.innerHTML = `
      <div>
        <div class="doc-title">${escapeHtml(title)}</div>
        <div class="doc-meta">
          Folder: ${escapeHtml(doc.folder_path || "root")} • Chunks: ${doc.chunk_count ?? 0} • ID: ${escapeHtml(doc.doc_id.slice(0, 8))}...
        </div>
        ${doc.preview ? `<div class="doc-preview">${escapeHtml(doc.preview)}</div>` : ""}
        ${tagsHtml ? `<div class="tag-row">${tagsHtml}</div>` : ""}
      </div>
      <div class="doc-actions">
        <button type="button" class="btn btn-secondary btn-xs inspect-btn">Inspect</button>
        <button type="button" class="btn btn-secondary btn-xs tags-btn">Tags</button>
        <button type="button" class="btn btn-danger del-doc-btn">Delete</button>
      </div>
    `;

    row.querySelector(".inspect-btn").addEventListener("click", async (e) => {
      const done = btnLoad(e.currentTarget, "Loading…");
      try { await inspectDocument(doc.doc_id); } finally { done(); }
    });
    row.querySelector(".tags-btn").addEventListener("click", async (e) => {
      const nextTags = prompt("Enter comma-separated tags:", (doc.tags || []).join(", "));
      if (nextTags === null) return;
      const tags = nextTags.split(",").map((t) => t.trim()).filter(Boolean);
      const done = btnLoad(e.currentTarget, "…");
      try {
        await apiFetch(`/api/kb/documents/${encodeURIComponent(doc.doc_id)}`, {
          method: "PATCH",
          body: JSON.stringify({ tags }),
        });
        toast("Document tags updated", "success");
        await loadDocuments();
      } catch (err) {
        toast(err.message, "error");
      } finally { done(); }
    });
    row.querySelector(".del-doc-btn").addEventListener("click", async (e) => {
      if (!confirm(`Delete "${title}"?`)) return;
      const done = btnLoad(e.currentTarget, "…");
      try {
        await apiFetch(`/api/kb/documents/${encodeURIComponent(doc.doc_id)}`, { method: "DELETE" });
        toast("Document deleted", "success");
        document.getElementById("doc-inspector").classList.add("hidden");
        await loadDocuments();
      } catch (err) {
        toast(err.message, "error");
      } finally { done(); }
    });
    container.appendChild(row);
  }
}

async function inspectDocument(docId) {
  try {
    const doc = await apiFetch(`/api/kb/documents/${encodeURIComponent(docId)}`);
    const panel = document.getElementById("doc-inspector");
    document.getElementById("inspector-title").textContent = doc.file_name || doc.doc_id;
    document.getElementById("inspector-meta").textContent =
      `Folder: ${doc.folder_path || "root"} | Chunks: ${doc.chunks.length} | Tags: ${(doc.tags || []).join(", ") || "none"}`;
    const chunksEl = document.getElementById("inspector-chunks");
    chunksEl.innerHTML = "";
    doc.chunks.forEach((c, idx) => {
      const div = document.createElement("div");
      div.className = "chunk-card";
      div.innerHTML = `<div class="chunk-num">Chunk ${idx + 1} / ${doc.chunks.length}</div>${escapeHtml(c.text)}`;
      chunksEl.appendChild(div);
    });
    panel.classList.remove("hidden");
    const docsCard = document.getElementById("docs-bento-card");
    if (docsCard) {
      docsCard.classList.remove("span-12");
      docsCard.classList.add("span-7");
    }
  } catch (err) {
    toast(err.message, "error");
  }
}

// ---------------------------------------------------------------------------
// RAG & Prompt Config
// ---------------------------------------------------------------------------
async function loadOptions() {
  state.options = await apiFetch("/api/rag/options");
  const embSelect = document.getElementById("cfg-embedding-model");
  embSelect.innerHTML = "";
  for (const m of state.options.embedding_models || []) {
    const opt = document.createElement("option");
    opt.value = m.canonical;
    opt.textContent = `${m.canonical} (${m.tier}, ${m.dimension}d)`;
    embSelect.appendChild(opt);
  }
}

function syncRetrievalInputsVisibility() {
  const strat = document.getElementById("cfg-retrieval-strategy").value;
  document.getElementById("cfg-topk-wrap").classList.toggle("hidden", strat === "top_p");
  document.getElementById("cfg-topp-wrap").classList.toggle("hidden", strat === "top_k");
}

async function loadConfig() {
  const cfg = await apiFetch("/api/rag/config");
  document.getElementById("cfg-chunk-strategy").value = cfg.chunking?.strategy || "recursive";
  document.getElementById("cfg-chunk-size").value = cfg.chunking?.chunk_size ?? 500;
  document.getElementById("cfg-chunk-overlap").value = cfg.chunking?.chunk_overlap ?? 50;
  document.getElementById("cfg-min-chunk-size").value = cfg.chunking?.min_chunk_size ?? 100;
  document.getElementById("cfg-max-chunk-size").value = cfg.chunking?.max_chunk_size ?? 1000;

  document.getElementById("cfg-embedding-model").value = cfg.embedding_model || "all-MiniLM-L6-v2";
  document.getElementById("cfg-llm-model").value = cfg.llm_model || "qwen/qwen3.8-27b";
  document.getElementById("cfg-temperature").value = cfg.temperature ?? 0.3;
  document.getElementById("cfg-max-tokens").value = cfg.max_tokens ?? 1024;

  const ret = cfg.retrieval || {};
  document.getElementById("cfg-retrieval-strategy").value = ret.strategy || "top_k";
  document.getElementById("cfg-top-k").value = ret.top_k ?? 5;
  document.getElementById("cfg-top-p").value = ret.top_p ?? 0.85;
  document.getElementById("cfg-max-candidates").value = ret.max_candidates ?? 50;
  document.getElementById("cfg-score-threshold").value = ret.score_threshold ?? "";
  document.getElementById("cfg-deduplicate").checked = ret.deduplicate ?? true;
  document.getElementById("cfg-include-subfolders").checked = ret.include_subfolders ?? true;
  syncRetrievalInputsVisibility();

  const sp = cfg.system_prompt || {};
  document.getElementById("cfg-prompt-mode").value = sp.mode || "auto";
  document.getElementById("cfg-prompt-name").value = sp.name || "PAVIQ Assistant";
  document.getElementById("cfg-prompt-role").value = sp.role || "Knowledge Base Assistant";
  document.getElementById("cfg-prompt-tone").value = sp.tone || "professional";
  document.getElementById("cfg-prompt-instructions").value = sp.custom_instructions || "";
  document.getElementById("cfg-resolved-prompt").value = cfg.resolved_system_prompt || "";

  const kpiChunker = document.getElementById("kpi-chunker");
  const kpiEmb = document.getElementById("kpi-embedding");
  if (kpiChunker) kpiChunker.textContent = cfg.chunking?.strategy || "recursive";
  if (kpiEmb) kpiEmb.textContent = cfg.embedding_model || "all-MiniLM-L6-v2";
}

async function saveConfig() {
  const strategy = document.getElementById("cfg-retrieval-strategy").value;
  const retrieval = {
    strategy,
    max_candidates: Number(document.getElementById("cfg-max-candidates").value),
    deduplicate: document.getElementById("cfg-deduplicate").checked,
    include_subfolders: document.getElementById("cfg-include-subfolders").checked,
  };
  if (strategy === "top_k" || strategy === "both") {
    retrieval.top_k = Number(document.getElementById("cfg-top-k").value);
  }
  if (strategy === "top_p" || strategy === "both") {
    retrieval.top_p = Number(document.getElementById("cfg-top-p").value);
  }
  const threshRaw = document.getElementById("cfg-score-threshold").value.trim();
  if (threshRaw !== "") retrieval.score_threshold = Number(threshRaw);

  const payload = {
    chunking: {
      strategy: document.getElementById("cfg-chunk-strategy").value,
      chunk_size: Number(document.getElementById("cfg-chunk-size").value),
      chunk_overlap: Number(document.getElementById("cfg-chunk-overlap").value),
      min_chunk_size: Number(document.getElementById("cfg-min-chunk-size").value),
      max_chunk_size: Number(document.getElementById("cfg-max-chunk-size").value),
    },
    embedding_model: document.getElementById("cfg-embedding-model").value,
    llm_model: document.getElementById("cfg-llm-model").value.trim(),
    temperature: Number(document.getElementById("cfg-temperature").value),
    max_tokens: Number(document.getElementById("cfg-max-tokens").value),
    retrieval,
    system_prompt: {
      mode: document.getElementById("cfg-prompt-mode").value,
      name: document.getElementById("cfg-prompt-name").value.trim(),
      role: document.getElementById("cfg-prompt-role").value.trim(),
      tone: document.getElementById("cfg-prompt-tone").value.trim(),
      custom_instructions: document.getElementById("cfg-prompt-instructions").value.trim() || null,
    },
  };

  try {
    const updated = await apiFetch("/api/rag/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
    document.getElementById("cfg-resolved-prompt").value = updated.resolved_system_prompt || "";
    const kpiChunker = document.getElementById("kpi-chunker");
    const kpiEmb = document.getElementById("kpi-embedding");
    if (kpiChunker) kpiChunker.textContent = updated.chunking?.strategy || payload.chunking.strategy;
    if (kpiEmb) kpiEmb.textContent = updated.embedding_model || payload.embedding_model;
    toast("RAG & Prompt config saved", "success");
  } catch (err) {
    toast(err.message, "error");
  }
}

// ---------------------------------------------------------------------------
// Chat & Streaming
// ---------------------------------------------------------------------------
function appendChatBubble(role, text, meta = "") {
  const container = document.getElementById("chat-messages");
  const empty = container.querySelector(".chat-empty");
  if (empty) empty.remove();

  const bubble = document.createElement("div");
  bubble.className = `chat-bubble ${role}`;
  const contentEl = document.createElement("div");
  contentEl.className = "chat-bubble-text";
  contentEl.textContent = text;
  bubble.appendChild(contentEl);

  const metaEl = document.createElement("div");
  metaEl.className = "chat-bubble-meta";
  metaEl.textContent = meta;
  if (meta) bubble.appendChild(metaEl);

  container.appendChild(bubble);
  container.scrollTop = container.scrollHeight;
  return { bubble, contentEl, metaEl };
}

function renderSources(results) {
  const el = document.getElementById("chat-sources");
  el.innerHTML = "";
  if (!results || results.length === 0) {
    el.innerHTML = `<p class="muted small-text">No matching chunks retrieved.</p>`;
    return;
  }
  results.forEach((item, idx) => {
    const div = document.createElement("div");
    div.className = "source-item";
    div.innerHTML = `
      <div class="source-head">
        <span class="source-label">#${idx + 1} ${escapeHtml(item.file_name || item.doc_id || "Chunk")}</span>
        <span class="source-score">${Number(item.score || 0).toFixed(3)}</span>
      </div>
      <div>${escapeHtml(item.text || "")}</div>
    `;
    el.appendChild(div);
  });
}

async function handleChatSubmit(e) {
  e.preventDefault();
  const input = document.getElementById("chat-input");
  const message = input.value.trim();
  if (!message) return;

  const folder = document.getElementById("chat-folder-filter").value.trim() || null;
  const tagsRaw = document.getElementById("chat-tags-filter").value.trim();
  const tags = tagsRaw ? tagsRaw.split(",").map((t) => t.trim()).filter(Boolean) : null;
  const useStream = document.getElementById("chat-stream-toggle").checked;

  const body = { message };
  if (folder) body.folder_path = folder;
  if (tags && tags.length) body.tags = tags;

  input.value = "";
  appendChatBubble("user", message);
  const sendBtn = document.getElementById("chat-send-btn");
  const doneLoading = btnLoad(sendBtn, useStream ? "Streaming…" : "Thinking…");

  try {
    // Also fetch retrieval debug sources in parallel for the side panel
    apiFetch("/api/rag/retrieve", {
      method: "POST",
      body: JSON.stringify({ query: message, folder_path: folder, tags }),
    })
      .then((ret) => renderSources(ret.results))
      .catch(() => {});

    if (!useStream) {
      const res = await apiFetch("/api/rag/chat", {
        method: "POST",
        body: JSON.stringify(body),
      });
      const usageStr = res.usage?.total_tokens ? ` | ${res.usage.total_tokens} tokens` : "";
      appendChatBubble("assistant", res.answer, `model: ${res.model}${usageStr}`);
      renderSources(res.sources);
    } else {
      const assistantBubble = appendChatBubble("assistant", "", "streaming...");
      const res = await fetch("/api/rag/chat/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${state.token}`,
        },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || `Stream failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let accumulated = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() || "";

        for (const evt of events) {
          const line = evt.trim();
          if (!line.startsWith("data: ")) continue;
          const payload = line.slice(6).trim();
          if (payload === "[DONE]") break;

          const data = JSON.parse(payload);
          if (data.delta) {
            accumulated += data.delta;
            assistantBubble.contentEl.textContent = accumulated;
            const msgBox = document.getElementById("chat-messages");
            msgBox.scrollTop = msgBox.scrollHeight;
          } else if (data.done) {
            const usageStr = data.usage?.total_tokens ? ` | ${data.usage.total_tokens} tokens` : "";
            assistantBubble.metaEl.textContent = `model: ${data.model}${usageStr}`;
            if (!assistantBubble.metaEl.parentElement) {
              assistantBubble.bubble.appendChild(assistantBubble.metaEl);
            }
          }
        }
      }
    }
  } catch (err) {
    toast(err.message, "error");
    appendChatBubble("assistant", `Error: ${err.message}`);
  } finally {
    doneLoading();
  }
}

// ---------------------------------------------------------------------------
// Event Listeners
// ---------------------------------------------------------------------------
document.addEventListener("DOMContentLoaded", () => {
  // Auth tab toggles
  document.getElementById("tab-login-btn").addEventListener("click", () => {
    document.getElementById("tab-login-btn").classList.add("active");
    document.getElementById("tab-signup-btn").classList.remove("active");
    document.getElementById("login-form").classList.remove("hidden");
    document.getElementById("signup-form").classList.add("hidden");
  });

  document.getElementById("tab-signup-btn").addEventListener("click", () => {
    document.getElementById("tab-signup-btn").classList.add("active");
    document.getElementById("tab-login-btn").classList.remove("active");
    document.getElementById("signup-form").classList.remove("hidden");
    document.getElementById("login-form").classList.add("hidden");
  });

  // Login submit
  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.currentTarget.querySelector("button[type=submit]");
    const done = btnLoad(btn, "Signing in…");
    try {
      const res = await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: document.getElementById("login-email").value.trim(),
          password: document.getElementById("login-password").value,
        }),
      });
      state.token = res.access_token;
      localStorage.setItem(TOKEN_KEY, state.token);
      toast("Signed in", "success");
      await initApp();
    } catch (err) {
      toast(err.message, "error");
    } finally { done(); }
  });

  // Signup submit
  document.getElementById("signup-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.currentTarget.querySelector("button[type=submit]");
    const done = btnLoad(btn, "Creating account…");
    const payload = {
      name: document.getElementById("signup-name").value.trim(),
      country: document.getElementById("signup-country").value.trim(),
      email: document.getElementById("signup-email").value.trim(),
      password: document.getElementById("signup-password").value,
    };
    const bName = document.getElementById("signup-business-name").value.trim();
    const bNiche = document.getElementById("signup-business-niche").value.trim();
    if (bName) payload.business_name = bName;
    if (bNiche) payload.business_niche = bNiche;

    try {
      const res = await apiFetch("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      state.token = res.access_token;
      localStorage.setItem(TOKEN_KEY, state.token);
      toast("Account created!", "success");
      await initApp();
    } catch (err) {
      toast(err.message, "error");
    } finally { done(); }
  });

  // Sidebar navigation & logout
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  document.getElementById("logout-btn").addEventListener("click", () => logout(true));

  // KB actions
  document.getElementById("kb-refresh-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Refreshing…");
    try { await refreshKnowledgeBase(); } finally { done(); }
  });

  document.getElementById("kb-reindex-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Reindexing…");
    try {
      const res = await apiFetch("/api/kb/reindex", { method: "POST" });
      toast(`Reindexed ${res.reindexed_files} file(s) & ${res.reindexed_dumps} dump(s)`, "success");
      await refreshKnowledgeBase();
    } catch (err) {
      toast(err.message, "error");
    } finally { done(); }
  });

  document.getElementById("folder-all-btn").addEventListener("click", () => {
    state.selectedFolder = null;
    loadFolders();
    loadDocuments();
  });

  document.getElementById("create-folder-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("new-folder-input");
    const folderPath = input.value.trim();
    if (!folderPath) return;
    const btn = e.currentTarget.querySelector("button[type=submit]");
    const done = btnLoad(btn, "Creating…");
    try {
      await apiFetch("/api/kb/folders", {
        method: "POST",
        body: JSON.stringify({ folder_path: folderPath }),
      });
      input.value = "";
      toast("Folder created", "success");
      await loadFolders();
    } catch (err) {
      toast(err.message, "error");
    } finally { done(); }
  });

  document.getElementById("upload-file-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const filesInput = document.getElementById("upload-files-input");
    if (!filesInput.files.length) return;
    const fd = new FormData();
    for (const f of filesInput.files) fd.append("files", f);
    fd.append("folder_path", document.getElementById("upload-folder-input").value.trim());
    fd.append("tags", document.getElementById("upload-tags-input").value.trim());

    // --- show progress indicator & start timer ---
    const progressEl  = document.getElementById("upload-progress");
    const timerEl     = document.getElementById("upload-timer");
    const statusEl    = document.getElementById("upload-status-text");
    const submitBtn   = document.getElementById("upload-submit-btn");

    let elapsed = 0;
    progressEl.classList.remove("hidden");
    submitBtn.disabled = true;
    submitBtn.textContent = "Uploading…";
    statusEl.textContent = `Uploading ${filesInput.files.length} file(s)…`;
    timerEl.textContent  = "0s";

    const timer = setInterval(() => {
      elapsed++;
      timerEl.textContent = elapsed < 60
        ? `${elapsed}s`
        : `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`;
    }, 1000);

    try {
      const res = await apiFetch("/api/kb/files", { method: "POST", body: fd });
      clearInterval(timer);
      statusEl.textContent = `Done in ${elapsed}s — ${res.files} file(s), ${res.total_points} vectors`;
      timerEl.textContent  = elapsed < 60 ? `${elapsed}s` : `${Math.floor(elapsed/60)}m ${elapsed%60}s`;
      filesInput.value = "";
      toast(`Uploaded ${res.files} file(s) (${res.total_points} points)`, "success");
      await refreshKnowledgeBase();
      // hide progress bar after 3 s
      setTimeout(() => {
        progressEl.classList.add("hidden");
        submitBtn.disabled = false;
        submitBtn.textContent = "Upload & Upsert";
      }, 3000);
    } catch (err) {
      clearInterval(timer);
      statusEl.textContent = "Upload failed";
      timerEl.textContent  = `${elapsed}s`;
      toast(err.message, "error");
      submitBtn.disabled = false;
      submitBtn.textContent = "Upload & Upsert";
      setTimeout(() => progressEl.classList.add("hidden"), 3000);
    }
  });

  document.getElementById("dump-text-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("dump-title-input").value.trim();
    const folder = document.getElementById("dump-folder-input").value.trim();
    const tags = document
      .getElementById("dump-tags-input")
      .value.split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const text = document.getElementById("dump-content-input").value.trim();
    if (!title || !text) return;

    const btn = e.currentTarget.querySelector("button[type=submit]");
    const done = btnLoad(btn, "Saving…");
    try {
      const res = await apiFetch("/api/kb/dumps", {
        method: "POST",
        body: JSON.stringify({
          folder_path: folder,
          tags,
          dumps: [{ title, text }],
        }),
      });
      document.getElementById("dump-title-input").value = "";
      document.getElementById("dump-content-input").value = "";
      toast(`Saved text dump (${res.points ?? 1} points)`, "success");
      await refreshKnowledgeBase();
    } catch (err) {
      toast(err.message, "error");
    } finally { done(); }
  });

  document.getElementById("docs-filter-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Filtering…");
    try { await loadDocuments(); } finally { done(); }
  });
  document.getElementById("inspector-close-btn").addEventListener("click", () => {
    document.getElementById("doc-inspector").classList.add("hidden");
    const docsCard = document.getElementById("docs-bento-card");
    if (docsCard) {
      docsCard.classList.remove("span-7");
      docsCard.classList.add("span-12");
    }
  });

  // Config actions
  document.getElementById("cfg-retrieval-strategy").addEventListener("change", syncRetrievalInputsVisibility);
  document.getElementById("config-reload-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Reloading…");
    try {
      await loadConfig();
      toast("Config reloaded", "info");
    } catch (err) {
      toast(err.message, "error");
    } finally { done(); }
  });
  document.getElementById("config-save-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Saving…");
    try { await saveConfig(); } finally { done(); }
  });
  document.getElementById("auto-gen-prompt-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Generating…");
    try {
      // Save current name/role/tone first so auto-gen uses them
      await saveConfig();
      const res = await apiFetch("/api/rag/system-prompt/auto-generate", {
        method: "POST",
        body: JSON.stringify({ save: true }),
      });
      document.getElementById("cfg-prompt-mode").value = "auto";
      document.getElementById("cfg-resolved-prompt").value = res.system_prompt || "";
      toast(
        res.llm_used ? "System prompt auto-generated!" : "System prompt auto-generated!",
        "success"
      );
    } catch (err) {
      toast(err.message, "error");
    } finally { done(); }
  });

  // Chat actions
  document.getElementById("chat-form").addEventListener("submit", handleChatSubmit);
  document.getElementById("chat-clear-btn").addEventListener("click", () => {
    document.getElementById("chat-messages").innerHTML =
      `<div class="chat-empty muted">Your AI assistant is ready.<br/>Ask it anything — it only knows what you've uploaded.</div>`;
    document.getElementById("chat-sources").innerHTML =
      `<p class="muted small-text">Every answer will be traced back to the exact document it came from.</p>`;
  });

  initApp();
});
