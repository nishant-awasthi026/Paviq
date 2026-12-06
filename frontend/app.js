const TOKEN_KEY = "paviq_access_token";

const state = {
  token: localStorage.getItem(TOKEN_KEY) || null,
  user: null,
  selectedFolder: null,
  options: null,
  folders: [],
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

// FastAPI errors arrive as a string, a list of validation errors, or {code, message}
function errorDetail(data) {
  const detail = typeof data === "object" && data ? data.detail : data;
  if (Array.isArray(detail)) return detail.map((d) => d.msg || String(d)).join("; ");
  if (detail && typeof detail === "object") return detail.message || JSON.stringify(detail);
  return detail ? String(detail) : "";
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
    throw new Error(errorDetail(data) || `Request failed (${res.status})`);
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
  state.folders = [];
  widgetState.data = null; // the next account has its own widget
  widgetState.previewKey = null;
  document.getElementById("widget-preview")?.removeAttribute("src");
  localStorage.removeItem(TOKEN_KEY);
  showAuthView();
  if (notify) toast("Logged out", "info");
}

function renderUserProfile() {
  if (!state.user) return;
  document.getElementById("user-name").textContent = state.user.name || "User";
  document.getElementById("user-email").textContent = state.user.email || "";
  document.getElementById("user-tenant").textContent = `ID: ${state.user.customer_id}`;
  document.getElementById("user-avatar").textContent = (state.user.name || "U")[0].toUpperCase();
  const workspaceName = document.getElementById("workspace-name");
  if (workspaceName) workspaceName.textContent = state.user.business_name || state.user.customer_id || "Workspace";
}

const TAB_TITLES = { kb: "Knowledge Base", config: "Configuration", chat: "Playground", embed: "Embed" };

function switchTab(tabName) {
  const fromDrawer = document.getElementById("sidebar")?.classList.contains("open");
  document.querySelectorAll(".nav-item").forEach((btn) => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle("active", isActive);
    if (isActive) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.id !== `panel-${tabName}`);
  });
  if (TAB_TITLES[tabName]) document.title = `${TAB_TITLES[tabName]} · Paviq Studio`;
  window.scrollTo(0, 0);
  if (tabName === "embed") loadWidget().catch((err) => toast(err.message, "error"));
  if (fromDrawer) {
    // Picked from the mobile drawer: close it and land on the new page's heading
    setSidebarOpen(false, false);
    document.querySelector(`#panel-${tabName} .page-title`)?.focus();
  }
}

// ---------------------------------------------------------------------------
// Sidebar drawer (below 900px the sidebar slides in over the page)
// ---------------------------------------------------------------------------
let sidebarReturnFocus = null;

function setSidebarOpen(open, restoreFocus = true) {
  const sidebar = document.getElementById("sidebar");
  if (!sidebar || sidebar.classList.contains("open") === open) return;
  sidebar.classList.toggle("open", open);
  document.querySelectorAll(".sidebar-toggle").forEach((btn) => btn.setAttribute("aria-expanded", String(open)));
  if (open) {
    sidebarReturnFocus = document.activeElement;
    const current = sidebar.querySelector(".nav-item.active") || sidebar.querySelector(".nav-item");
    if (current) current.focus();
  } else {
    if (restoreFocus && sidebarReturnFocus && sidebar.contains(document.activeElement)) sidebarReturnFocus.focus();
    sidebarReturnFocus = null;
  }
}

function setAuthMode(mode) {
  const isSignup = mode === "signup";
  const loginTab = document.getElementById("tab-login-btn");
  const signupTab = document.getElementById("tab-signup-btn");
  loginTab.classList.toggle("active", !isSignup);
  signupTab.classList.toggle("active", isSignup);
  loginTab.setAttribute("aria-selected", String(!isSignup));
  signupTab.setAttribute("aria-selected", String(isSignup));
  document.getElementById("login-form").classList.toggle("hidden", isSignup);
  document.getElementById("signup-form").classList.toggle("hidden", !isSignup);
}

function jumpToUpload() {
  switchTab("kb");
  const card = document.getElementById("upload-card");
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  document.getElementById("upload-files-input").focus({ preventScroll: true });
}

function formatChunks(n) {
  const count = Number(n) || 0;
  return `${count} ${count === 1 ? "chunk" : "chunks"}`;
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
  state.folders = data.folders || [];
  renderWidgetFolderOptions();
  const list = document.getElementById("folder-list");
  const allBtn = document.getElementById("folder-all-btn");
  allBtn.classList.toggle("active", state.selectedFolder === null);

  const kpiFolders = document.getElementById("kpi-folders-count");
  if (kpiFolders) kpiFolders.textContent = (data.folders || []).length;

  list.innerHTML = "";
  list.removeAttribute("aria-busy");
  if (!data.folders || data.folders.length === 0) {
    list.innerHTML = `<li class="empty-inline">No folders yet. Create one above, or type a folder name when you upload.</li>`;
    return;
  }

  for (const fp of data.folders) {
    const li = document.createElement("li");
    li.className = `folder-item ${state.selectedFolder === fp ? "active" : ""}`;
    li.innerHTML = `
      <button type="button" class="folder-name-btn" title="${escapeHtml(fp)}">${escapeHtml(fp)}</button>
      <div class="folder-actions">
        <button type="button" class="btn btn-secondary btn-xs rename-btn" aria-label="Rename ${escapeHtml(fp)}">Rename</button>
        <button type="button" class="btn btn-danger del-btn" aria-label="Delete ${escapeHtml(fp)}">Delete</button>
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
  container.removeAttribute("aria-busy");
  if (!data.documents || data.documents.length === 0) {
    const filtered = Boolean(state.selectedFolder || tagVal);
    container.innerHTML = filtered
      ? `<div class="empty-state">
           <h3>No documents match these filters</h3>
           <p>Nothing in ${state.selectedFolder ? `<span class="mono">${escapeHtml(state.selectedFolder)}</span>` : "this workspace"}${tagVal ? ` is tagged <span class="mono">${escapeHtml(tagVal)}</span>` : ""}.</p>
           <div class="empty-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="clear-filters">Clear filters</button></div>
         </div>`
      : `<div class="empty-state">
           <div class="empty-icon"><svg aria-hidden="true"><use href="#i-file"/></svg></div>
           <h3>No documents yet</h3>
           <p>Upload files or paste text to give your assistant something to answer from.</p>
           <div class="empty-actions"><button type="button" class="btn btn-primary btn-sm" data-action="upload-jump">Upload files</button></div>
         </div>`;
    return;
  }

  for (const doc of data.documents) {
    const row = document.createElement("div");
    row.className = "doc-row";
    const title = doc.file_name || doc.title || doc.doc_id;
    const tagsHtml = (doc.tags || [])
      .map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`)
      .join("");
    const sourceLabel = doc.source_type === "text_dump" ? "Text" : "File";
    row.innerHTML = `
      <div class="doc-main">
        <div class="doc-title"><svg class="icon-sm" aria-hidden="true"><use href="#i-file"/></svg><span class="truncate" title="${escapeHtml(title)}">${escapeHtml(title)}</span></div>
        <div class="doc-meta">
          <span class="badge">${sourceLabel}</span>
          <span>${formatChunks(doc.total_chunks ?? doc.chunk_count)}</span>
          <span class="folder-path">${escapeHtml(doc.folder_path || "No folder")}</span>
          <span class="status status-ok"><span class="dot" aria-hidden="true"></span>Indexed</span>
        </div>
        ${doc.preview ? `<div class="doc-preview">${escapeHtml(doc.preview)}</div>` : ""}
        ${tagsHtml ? `<div class="tag-row">${tagsHtml}</div>` : ""}
      </div>
      <div class="doc-actions">
        <button type="button" class="btn btn-secondary btn-xs inspect-btn">Inspect</button>
        <button type="button" class="btn btn-secondary btn-xs tags-btn">Edit tags</button>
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
      `${doc.folder_path || "No folder"} · ${formatChunks(doc.chunks.length)} · Tags: ${(doc.tags || []).join(", ") || "none"}`;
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
    // In the single-column layout the inspector lands below the list, so bring it into view
    if (docsCard && panel.getBoundingClientRect().top > docsCard.getBoundingClientRect().top + 4) {
      panel.scrollIntoView({ behavior: "smooth", block: "start" });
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
  // Send null for a blank field: config saves are partial, so leaving it out would keep the old value
  retrieval.score_threshold = threshRaw === "" ? null : Number(threshRaw);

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
    toast("Settings saved", "success");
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
          if (data.error) throw new Error(data.error);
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
// Embed: the website widget
// ---------------------------------------------------------------------------
const widgetState = { data: null, platform: "html", snippets: {}, previewKey: null };

function scriptTag({ key, src, api }) {
  return `<script src="${src}" data-paviq-id="${key}"${api ? ` data-api-base="${api}"` : ""} defer></script>`;
}

// Every platform loads the same widget.js; only where the tag goes differs
const SNIPPET_PLATFORMS = [
  {
    id: "html",
    label: "HTML",
    where: "Paste just before </body> on every page, or once in a shared footer or layout template.",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "wordpress",
    label: "WordPress",
    where: "Install a header and footer plugin (for example WPCode) and paste this into its footer box. Or add it to your theme's footer.php just before </body>; a plugin survives theme updates.",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "shopify",
    label: "Shopify",
    where: "Online Store → Themes → ⋯ → Edit code → layout/theme.liquid. Paste just above </body>, then save.",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "builders",
    label: "Wix · Squarespace · Webflow",
    where: "Wix: Settings → Custom code, placed in Body – end on all pages. Squarespace: Settings → Advanced → Code injection → Footer. Webflow: Site settings → Custom code → Footer code, then publish. Most builders allow custom code only on paid plans.",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "react",
    label: "React",
    where: "Simplest: paste the HTML tag into index.html before </body>. Or render this component once near the root of your app, for example in App.jsx.",
    code: (p) => [
      "// PaviqWidget.jsx: render <PaviqWidget /> once, for example in App.jsx",
      'import { useEffect } from "react";',
      "",
      "export default function PaviqWidget() {",
      "  useEffect(() => {",
      '    if (document.querySelector("script[data-paviq-id]")) return; // already added',
      '    const script = document.createElement("script");',
      `    script.src = "${p.src}";`,
      `    script.dataset.paviqId = "${p.key}";`,
      ...(p.api ? [`    script.dataset.apiBase = "${p.api}";`] : []),
      "    script.defer = true;",
      "    document.body.appendChild(script);",
      "  }, []);",
      "  return null;",
      "}",
    ].join("\n"),
  },
  {
    id: "next-app",
    label: "Next.js App Router",
    where: "Add the Script tag to app/layout.tsx so the widget loads on every page.",
    code: (p) => [
      "// app/layout.tsx",
      'import Script from "next/script";',
      "",
      "export default function RootLayout({ children }: { children: React.ReactNode }) {",
      "  return (",
      '    <html lang="en">',
      "      <body>",
      "        {children}",
      "        <Script",
      `          src="${p.src}"`,
      `          data-paviq-id="${p.key}"`,
      ...(p.api ? [`          data-api-base="${p.api}"`] : []),
      '          strategy="afterInteractive"',
      "        />",
      "      </body>",
      "    </html>",
      "  );",
      "}",
    ].join("\n"),
  },
  {
    id: "next-pages",
    label: "Next.js Pages Router",
    where: "Add the Script tag to pages/_app.tsx so the widget loads on every page.",
    code: (p) => [
      "// pages/_app.tsx",
      'import type { AppProps } from "next/app";',
      'import Script from "next/script";',
      "",
      "export default function App({ Component, pageProps }: AppProps) {",
      "  return (",
      "    <>",
      "      <Component {...pageProps} />",
      "      <Script",
      `        src="${p.src}"`,
      `        data-paviq-id="${p.key}"`,
      ...(p.api ? [`        data-api-base="${p.api}"`] : []),
      '        strategy="afterInteractive"',
      "      />",
      "    </>",
      "  );",
      "}",
    ].join("\n"),
  },
  {
    id: "spa",
    label: "Vue · Angular · Svelte",
    where: "Paste into your root HTML file, just before </body>: index.html (Vue with Vite), src/index.html (Angular) or src/app.html (SvelteKit).",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "nuxt",
    label: "Nuxt",
    where: "Add this to nuxt.config.ts. The widget then loads on every page.",
    code: (p) => [
      "// nuxt.config.ts",
      "export default defineNuxtConfig({",
      "  app: {",
      "    head: {",
      "      script: [",
      `        { src: "${p.src}", "data-paviq-id": "${p.key}"${p.api ? `, "data-api-base": "${p.api}"` : ""}, defer: true },`,
      "      ],",
      "    },",
      "  },",
      "});",
    ].join("\n"),
  },
  {
    id: "gtm",
    label: "Google Tag Manager",
    where: "Tags → New → Custom HTML. Paste this, choose the All Pages trigger, save, then submit and publish the container.",
    code: (p) => [
      "<script>",
      `  window.PaviqSettings = { id: "${p.key}"${p.api ? `, apiBase: "${p.api}"` : ""} };`,
      "</script>",
      `<script src="${p.src}" defer></script>`,
    ].join("\n"),
  },
];

function highlightCode(code) {
  return escapeHtml(code)
    .replace(/(&quot;[^&\n]*?&quot;)/g, '<span class="tok-s">$1</span>')
    .replace(/(^|\n)(\s*(?:\/\/[^\n]*|&lt;!--.*?--&gt;))/g, '$1<span class="tok-c">$2</span>');
}

function timeAgo(iso) {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86400);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

function originHost(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

function describeDomain(entry) {
  if (entry.startsWith("*.")) return `${entry.slice(2)} and every subdomain`;
  const [host, port] = entry.split(":");
  if (host === "localhost" || /^\d+(\.\d+){3}$/.test(host)) return port ? `Local testing on port ${port}` : "Local testing, any port";
  const also = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  return port ? `Port ${port} only, also ${also}` : `Also ${also}`;
}

function renderWidgetFolderOptions() {
  const select = document.getElementById("widget-folder");
  if (!select) return;
  const current = select.value || widgetState.data?.scope?.folder_path || "";
  const folders = [...state.folders];
  if (current && !folders.includes(current)) folders.unshift(current); // saved folder may have been renamed
  select.innerHTML = `<option value="">All documents</option>${folders
    .map((fp) => `<option value="${escapeHtml(fp)}">${escapeHtml(fp)}${state.folders.includes(fp) ? "" : " (not found)"}</option>`)
    .join("")}`;
  select.value = current;
}

function renderWidgetStats(w) {
  const status = {
    live: `<span class="status status-ok"><span class="dot"></span>Live</span>`,
    needs_website: `<span class="status status-warn"><span class="dot"></span>Add a website</span>`,
    paused: `<span class="status"><span class="dot"></span>Paused</span>`,
  }[w.status];
  document.getElementById("widget-status").innerHTML = status || escapeHtml(w.status);
  document.getElementById("widget-domain-count").textContent = w.allowed_domains.length;
  const seen = document.getElementById("widget-last-seen");
  if (w.last_seen?.origin) {
    seen.textContent = `${originHost(w.last_seen.origin)} · ${timeAgo(w.last_seen.at)}`;
    seen.title = `${w.last_seen.origin}, ${new Date(w.last_seen.at).toLocaleString()}`;
  } else {
    seen.textContent = "Not installed yet";
    seen.title = "Shows the last website the widget loaded on";
  }
  const keyEl = document.getElementById("widget-key");
  keyEl.textContent = w.public_key;
  keyEl.title = w.public_key;
  document.getElementById("widget-enabled-toggle").checked = w.enabled;
}

function renderDomains(w) {
  const list = document.getElementById("domain-list");
  list.innerHTML = "";
  if (!w.allowed_domains.length) {
    list.innerHTML = `<li class="empty-inline domain-empty"><span class="status status-warn"><span class="dot"></span>No websites yet.</span><span>The widget won't appear anywhere until you add one.</span></li>`;
    return;
  }
  for (const entry of w.allowed_domains) {
    const li = document.createElement("li");
    li.className = "domain-row";
    li.innerHTML = `
      <svg class="icon-sm" aria-hidden="true"><use href="#i-globe"/></svg>
      <div class="domain-main">
        <span class="domain-name mono" title="${escapeHtml(entry)}">${escapeHtml(entry)}</span>
        <span class="domain-hint">${escapeHtml(describeDomain(entry))}</span>
      </div>
      <button type="button" class="btn btn-ghost btn-xs" aria-label="Remove ${escapeHtml(entry)}">Remove</button>`;
    li.querySelector("button").addEventListener("click", () => removeDomain(entry));
    list.appendChild(li);
  }
}

function renderBlocked(w) {
  const items = w.blocked_origins || [];
  document.getElementById("blocked-origins").classList.toggle("hidden", items.length === 0);
  const list = document.getElementById("blocked-list");
  list.innerHTML = "";
  for (const item of items) {
    const li = document.createElement("li");
    li.className = "domain-row";
    li.innerHTML = `
      <div class="domain-main">
        <span class="domain-name mono" title="${escapeHtml(item.origin)}">${escapeHtml(item.origin)}</span>
        <span class="domain-hint">Refused ${escapeHtml(timeAgo(item.at))}</span>
      </div>`;
    if (item.suggested_entry) {
      const allow = document.createElement("button");
      allow.type = "button";
      allow.className = "btn btn-secondary btn-xs";
      allow.textContent = "Allow";
      allow.setAttribute("aria-label", `Allow ${item.suggested_entry}`);
      allow.addEventListener("click", () => addDomain(item.suggested_entry));
      li.appendChild(allow);
    }
    list.appendChild(li);
  }
}

function snippetParams(w) {
  const scriptOrigin = new URL(w.script_url, location.href).origin;
  // Snippets only name the API when it isn't the server that serves widget.js
  return { key: w.public_key, src: w.script_url, api: scriptOrigin === w.api_base ? null : w.api_base };
}

function renderSnippets(w) {
  const params = snippetParams(w);
  const tabs = document.getElementById("snippet-tabs");
  const panels = document.getElementById("snippet-panels");
  tabs.innerHTML = "";
  panels.innerHTML = "";
  widgetState.snippets = {};
  for (const platform of SNIPPET_PLATFORMS) {
    const selected = platform.id === widgetState.platform;
    const code = platform.code(params);
    widgetState.snippets[platform.id] = code;

    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "code-tab";
    tab.id = `snippet-tab-${platform.id}`;
    tab.dataset.platform = platform.id;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `snippet-panel-${platform.id}`);
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    tab.textContent = platform.label;
    tabs.appendChild(tab);

    const panel = document.createElement("div");
    panel.className = "code-panel";
    panel.id = `snippet-panel-${platform.id}`;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
    panel.tabIndex = 0;
    panel.hidden = !selected;
    panel.innerHTML = `<p class="code-where">${escapeHtml(platform.where)}</p><pre><code>${highlightCode(code)}</code></pre>`;
    panels.appendChild(panel);
  }
  document.getElementById("csp-host").textContent = new URL(w.script_url, location.href).origin;
}

function selectSnippet(platformId, focus = false) {
  widgetState.platform = platformId;
  document.querySelectorAll("#snippet-tabs .code-tab").forEach((tab) => {
    const selected = tab.dataset.platform === platformId;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focus) tab.focus();
  });
  document.querySelectorAll("#snippet-panels .code-panel").forEach((panel) => {
    panel.hidden = panel.id !== `snippet-panel-${platformId}`;
  });
}

async function copySnippet() {
  const code = widgetState.snippets[widgetState.platform];
  if (!code) return;
  const label = document.querySelector("#snippet-copy-btn span");
  try {
    await navigator.clipboard.writeText(code);
    label.textContent = "Copied";
    toast("Snippet copied", "success");
  } catch {
    // Clipboard blocked (for example on plain http): select the code so Ctrl+C works
    const pre = document.querySelector(`#snippet-panel-${widgetState.platform} pre`);
    const range = document.createRange();
    range.selectNodeContents(pre);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    label.textContent = "Press Ctrl+C";
  }
  setTimeout(() => (label.textContent = "Copy"), 2000);
}

function fillWidgetForm(w) {
  const a = w.appearance;
  document.getElementById("widget-title").value = a.title;
  document.getElementById("widget-greeting").value = a.greeting;
  document.getElementById("widget-accent").value = a.accent_color;
  document.getElementById("widget-accent-hex").value = a.accent_color;
  document.getElementById("widget-position").value = a.position;
  document.getElementById("widget-theme").value = a.theme;
  document.getElementById("widget-suggestions").value = (a.suggestions || []).join("\n");
  document.getElementById("widget-show-sources").checked = a.show_sources;
  const folder = document.getElementById("widget-folder");
  folder.value = "";
  renderWidgetFolderOptions();
  folder.value = w.scope.folder_path || "";
}

function reloadPreview() {
  const frame = document.getElementById("widget-preview");
  if (!widgetState.data) return;
  const key = encodeURIComponent(widgetState.data.public_key);
  frame.src = `/static/widget-preview.html?key=${key}&t=${Date.now()}`;
  widgetState.previewKey = widgetState.data.public_key;
}

function applyWidget(w, { fillForm = false } = {}) {
  widgetState.data = w;
  renderWidgetStats(w);
  renderDomains(w);
  renderBlocked(w);
  renderSnippets(w);
  if (fillForm) fillWidgetForm(w);
  if (widgetState.previewKey !== w.public_key) reloadPreview();
}

async function loadWidget() {
  const first = !widgetState.data;
  const w = await apiFetch("/api/widget");
  // Later visits refresh status and domains but keep any unsaved edits in the form
  applyWidget(w, { fillForm: first });
}

async function patchWidget(body) {
  const w = await apiFetch("/api/widget", { method: "PATCH", body: JSON.stringify(body) });
  applyWidget(w);
  return w;
}

function showDomainError(message) {
  const input = document.getElementById("domain-input");
  const error = document.getElementById("domain-error");
  error.textContent = message;
  error.hidden = !message;
  if (message) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
}

async function addDomain(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    showDomainError("Enter a domain, for example acme.com");
    return;
  }
  showDomainError("");
  const before = widgetState.data.allowed_domains;
  try {
    const w = await patchWidget({ allowed_domains: [...before, raw] });
    document.getElementById("domain-input").value = "";
    const added = w.allowed_domains.find((d) => !before.includes(d));
    toast(added ? `${added} can now use the widget` : "That website is already allowed", "success");
  } catch (err) {
    showDomainError(err.message);
  }
}

async function removeDomain(entry) {
  const last = widgetState.data.allowed_domains.length === 1;
  const warning = last
    ? `Remove ${entry}? It's your only allowed website, so the widget will stop working everywhere.`
    : `Remove ${entry}? The widget will stop working there right away.`;
  if (!confirm(warning)) return;
  try {
    await patchWidget({ allowed_domains: widgetState.data.allowed_domains.filter((d) => d !== entry) });
    toast(`Removed ${entry}`, "success");
  } catch (err) {
    toast(err.message, "error");
  }
}

function readWidgetForm() {
  const hex = document.getElementById("widget-accent-hex").value.trim();
  const suggestions = document
    .getElementById("widget-suggestions")
    .value.split("\n")
    .map((q) => q.trim())
    .filter(Boolean);
  return {
    appearance: {
      title: document.getElementById("widget-title").value.trim(),
      greeting: document.getElementById("widget-greeting").value.trim(),
      accent_color: /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : document.getElementById("widget-accent").value,
      position: document.getElementById("widget-position").value,
      theme: document.getElementById("widget-theme").value,
      show_sources: document.getElementById("widget-show-sources").checked,
      suggestions,
    },
    scope: { folder_path: document.getElementById("widget-folder").value || null },
  };
}

async function saveWidgetSettings() {
  const body = readWidgetForm();
  if (!body.appearance.title) {
    toast("Give the widget a title", "error");
    document.getElementById("widget-title").focus();
    return;
  }
  if (body.appearance.suggestions.length > 3) {
    toast("Add up to 3 suggested questions", "error");
    document.getElementById("widget-suggestions").focus();
    return;
  }
  const btn = document.getElementById("widget-save-btn");
  const done = btnLoad(btn, "Saving…");
  try {
    const w = await patchWidget(body);
    fillWidgetForm(w);
    reloadPreview();
    toast("Widget settings saved", "success");
  } catch (err) {
    toast(err.message, "error");
  } finally {
    done();
  }
}

// ---------------------------------------------------------------------------
// Event Listeners
// ---------------------------------------------------------------------------
document.addEventListener("DOMContentLoaded", () => {
  // Auth tab toggles
  document.getElementById("tab-login-btn").addEventListener("click", () => setAuthMode("login"));
  document.getElementById("tab-signup-btn").addEventListener("click", () => setAuthMode("signup"));
  // Arrow keys move between the two auth tabs
  document.querySelector(".auth-tabs").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const next = document.getElementById("tab-login-btn").classList.contains("active") ? "signup" : "login";
    setAuthMode(next);
    document.getElementById(next === "signup" ? "tab-signup-btn" : "tab-login-btn").focus();
  });
  // "Start free" on the landing page links to /app#signup
  if (location.hash === "#signup") document.getElementById("tab-signup-btn").click();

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

  // Mobile drawer: open from any page's menu button, close on scrim, close button or Esc
  document.querySelectorAll(".sidebar-toggle").forEach((btn) => {
    btn.addEventListener("click", () => setSidebarOpen(true));
  });
  document.querySelectorAll("[data-sidebar-close]").forEach((el) => {
    el.addEventListener("click", () => setSidebarOpen(false));
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setSidebarOpen(false);
  });

  // "Upload files" in the top bar and in the empty state
  document.getElementById("kb-upload-jump").addEventListener("click", jumpToUpload);
  document.getElementById("documents-list").addEventListener("click", (e) => {
    const action = e.target.closest("[data-action]")?.dataset.action;
    if (action === "upload-jump") jumpToUpload();
    if (action === "clear-filters") {
      state.selectedFolder = null;
      document.getElementById("docs-tag-filter").value = "";
      loadFolders();
      loadDocuments();
    }
  });

  // KB actions
  document.getElementById("kb-refresh-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Refreshing…");
    try { await refreshKnowledgeBase(); } finally { done(); }
  });

  document.getElementById("kb-reindex-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Reindexing…");
    try {
      const res = await apiFetch("/api/kb/reindex", { method: "POST" });
      toast(`Reindexed ${res.reindexed_files} file(s) and ${res.reindexed_dumps} text entr${res.reindexed_dumps === 1 ? "y" : "ies"}`, "success");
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
      statusEl.textContent = `Indexed ${res.files} file(s) · ${formatChunks(res.total_points)} · ${elapsed}s`;
      timerEl.textContent  = elapsed < 60 ? `${elapsed}s` : `${Math.floor(elapsed/60)}m ${elapsed%60}s`;
      filesInput.value = "";
      toast(`Uploaded ${res.files} file(s) · ${formatChunks(res.total_points)} indexed`, "success");
      await refreshKnowledgeBase();
      // hide progress bar after 3 s
      setTimeout(() => {
        progressEl.classList.add("hidden");
        submitBtn.disabled = false;
        submitBtn.textContent = "Upload";
      }, 3000);
    } catch (err) {
      clearInterval(timer);
      statusEl.textContent = "Upload failed";
      timerEl.textContent  = `${elapsed}s`;
      toast(err.message, "error");
      submitBtn.disabled = false;
      submitBtn.textContent = "Upload";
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
      toast(`Text saved · ${formatChunks(res.points ?? 1)} indexed`, "success");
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
      toast("Changes discarded", "info");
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
        res.llm_used ? "System prompt generated from your documents" : "System prompt generated from a template (the LLM was unavailable)",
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
      `<div class="chat-empty muted"><strong>Ask your first question</strong>The assistant answers only from your knowledge base, so try something your documents cover.</div>`;
    document.getElementById("chat-sources").innerHTML =
      `<p class="muted small-text">Sources appear here after you ask a question.</p>`;
  });

  // ---- Embed --------------------------------------------------------------
  document.getElementById("domain-form").addEventListener("submit", (e) => {
    e.preventDefault();
    addDomain(document.getElementById("domain-input").value);
  });
  document.getElementById("domain-input").addEventListener("input", () => showDomainError(""));

  const snippetTabs = document.getElementById("snippet-tabs");
  snippetTabs.addEventListener("click", (e) => {
    const tab = e.target.closest(".code-tab");
    if (tab) selectSnippet(tab.dataset.platform);
  });
  snippetTabs.addEventListener("keydown", (e) => {
    const ids = SNIPPET_PLATFORMS.map((p) => p.id);
    const index = ids.indexOf(widgetState.platform);
    const next = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: ids.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    selectSnippet(ids[(next + ids.length) % ids.length], true);
  });
  document.getElementById("snippet-copy-btn").addEventListener("click", copySnippet);

  const accentPicker = document.getElementById("widget-accent");
  const accentHex = document.getElementById("widget-accent-hex");
  accentPicker.addEventListener("input", () => (accentHex.value = accentPicker.value));
  accentHex.addEventListener("input", () => {
    const hex = accentHex.value.trim();
    if (/^#[0-9a-f]{6}$/i.test(hex)) accentPicker.value = hex.toLowerCase();
  });

  document.getElementById("widget-settings-form").addEventListener("submit", (e) => {
    e.preventDefault();
    saveWidgetSettings();
  });
  document.getElementById("widget-save-btn").addEventListener("click", saveWidgetSettings);
  document.getElementById("widget-discard-btn").addEventListener("click", () => {
    if (!widgetState.data) return;
    fillWidgetForm(widgetState.data);
    toast("Changes discarded", "info");
  });

  document.getElementById("widget-enabled-toggle").addEventListener("change", async (e) => {
    const enabled = e.target.checked;
    try {
      await patchWidget({ enabled });
      toast(enabled ? "Widget is on" : "Widget paused. It's hidden on every site until you turn it back on.", "success");
    } catch (err) {
      e.target.checked = !enabled;
      toast(err.message, "error");
    }
  });

  document.getElementById("widget-rotate-btn").addEventListener("click", async (e) => {
    if (!confirm("Replace the widget key? The widget stops working on every site until you paste the new snippet.")) return;
    const done = btnLoad(e.currentTarget, "Replacing…");
    try {
      await apiFetch("/api/widget/rotate-key", { method: "POST" }).then((w) => applyWidget(w));
      toast("New key created. Paste the updated snippet on your site.", "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      done();
    }
  });
  document.getElementById("widget-preview-reload").addEventListener("click", reloadPreview);

  // Back from pasting the snippet in another tab: show what the website reported meanwhile
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible" || !widgetState.data) return;
    if (document.getElementById("panel-embed").classList.contains("hidden")) return;
    try {
      const w = await apiFetch("/api/widget");
      // Nothing new: only the "x minutes ago" text moves on, and nothing is rebuilt under the focus
      if (JSON.stringify(w) === JSON.stringify(widgetState.data)) return renderWidgetStats(w);
      const focusId = document.activeElement?.id;
      applyWidget(w);
      if (focusId && document.activeElement === document.body) document.getElementById(focusId)?.focus();
    } catch {
      // Keep what's on screen; apiFetch already handles a lapsed sign-in
    }
  });

  initApp();
});
