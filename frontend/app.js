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
  // While the connection dialog is open, it already explains why things fail
  if (type === "error" && document.getElementById("network-dialog")?.open) return;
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

  const res = await send(path, { ...options, headers });
  if (res.status === 401) {
    logout(false);
    throw new Error("Session expired. Please login again.");
  }

  const data = await readBody(res);
  if (!res.ok) throw responseError(res, data);
  return data;
}

// fetch() only rejects when nothing came back: the browser is offline or the server is down
async function send(path, options) {
  try {
    return await fetch(path, options);
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw networkError(navigator.onLine ? "server" : "browser");
  }
}

async function readBody(res) {
  const contentType = res.headers.get("content-type") || "";
  return contentType.includes("application/json") ? res.json() : res.text();
}

function responseError(res, data) {
  const detail = data && typeof data === "object" ? data.detail : null;
  if (res.status === 503 && detail?.code === "database_unreachable") {
    return networkError(detail.reason || "unavailable", detail.technical || "", detail.service);
  }
  if (res.status === 502 || res.status === 504) return networkError("server"); // a proxy found no server behind it
  return new Error(errorDetail(data) || `Request failed (${res.status})`);
}

// ---------------------------------------------------------------------------
// Connection problems: one dialog for an offline browser, a server that doesn't
// answer, and a server that can't reach its database. It keeps checking and
// closes by itself once the connection is back.
// ---------------------------------------------------------------------------
const NETWORK_PROBLEMS = {
  browser: {
    title: "You're offline",
    text: "Your browser lost its network connection. Check your Wi-Fi or network cable.",
  },
  server: {
    title: "Can't reach Paviq",
    text: "The Paviq server isn't responding. Check your internet connection. If you run Paviq yourself, check that the server is still running.",
  },
  offline: {
    title: "No internet connection",
    text: "This computer seems to be offline, so Paviq can't reach its database. Check your Wi-Fi or network cable.",
  },
  unreachable: {
    title: "Can't reach the database",
    text: "Paviq is running, but its database isn't answering. Check your internet connection, then that MongoDB is running and allows this computer's IP address (MongoDB Atlas → Network Access).",
  },
  unavailable: {
    title: "Paviq can't reach its database",
    text: "The problem is on our side, not with your connection. Please try again in a few minutes.",
  },
};
// Qdrant holds the documents; the texts above are about MongoDB, the main database
const QDRANT_PROBLEMS = {
  offline: {
    title: "No internet connection",
    text: "This computer seems to be offline, so Paviq can't reach Qdrant, where your documents are stored. Check your Wi-Fi or network cable.",
  },
  unreachable: {
    title: "Can't reach your documents",
    text: "Paviq is running, but Qdrant, where your documents are stored, isn't answering. Check your internet connection, then that your Qdrant cluster is running and Qdrant_Cluster_Endpoint in .env is right.",
  },
};
const RETRY_EVERY_MS = 15000;
const network = { timer: null, checking: false, onRestore: null };

function problemCopy(kind, service) {
  return (service === "qdrant" && QDRANT_PROBLEMS[kind]) || NETWORK_PROBLEMS[kind] || NETWORK_PROBLEMS.server;
}

function networkError(kind, technical = "", service = "") {
  showNetworkProblem(kind, technical, service);
  const err = new Error(problemCopy(kind, service).title);
  err.network = true;
  return err;
}

function showNetworkProblem(kind, technical = "", service = "") {
  const copy = problemCopy(kind, service);
  const dialog = document.getElementById("network-dialog");
  document.getElementById("network-title").textContent = copy.title;
  document.getElementById("network-text").textContent = copy.text;
  document.getElementById("network-technical").textContent = technical;
  document.getElementById("network-details").hidden = !technical;
  if (!dialog.open) {
    document.getElementById("network-status").textContent = "We'll keep checking and reconnect automatically.";
    dialog.showModal();
  }
  clearInterval(network.timer);
  network.timer = setInterval(() => checkConnection(), RETRY_EVERY_MS);
}

async function checkConnection({ manual = false } = {}) {
  if (network.checking) return;
  network.checking = true;
  const dialog = document.getElementById("network-dialog");
  const status = document.getElementById("network-status");
  status.textContent = "Checking the connection…";
  try {
    if (!navigator.onLine) return showNetworkProblem("browser");
    const res = await fetch("/health/db", { cache: "no-store" });
    if (res.ok) {
      const wasOpen = dialog.open;
      dialog.close();
      if (wasOpen) toast("You're back online", "success");
      const restore = network.onRestore;
      network.onRestore = null;
      if (restore) restore();
      return;
    }
    if (res.status === 502 || res.status === 504) return showNetworkProblem("server");
    const detail = (await res.json().catch(() => null))?.detail || {};
    showNetworkProblem(detail.reason || "unavailable", detail.technical || "", detail.service);
  } catch {
    showNetworkProblem(navigator.onLine ? "server" : "browser");
  } finally {
    network.checking = false;
    if (dialog.open) {
      status.textContent = manual
        ? "Still no connection. We'll try again every 15 seconds."
        : "Still no connection. We'll keep trying automatically.";
    }
  }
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
// Each view holds a <main>; the hidden attribute keeps exactly one of them exposed
function setView(id, shown) {
  const view = document.getElementById(id);
  view.classList.toggle("hidden", !shown);
  view.hidden = !shown;
}

function showAuthView() {
  setView("auth-view", true);
  setView("app-view", false);
}

function showAppView() {
  setView("auth-view", false);
  setView("app-view", true);
}

function logout(notify = true) {
  state.token = null;
  state.user = null;
  state.folders = [];
  widgetState.data = null; // the next account has its own widget
  widgetState.previewKey = null;
  document.getElementById("widget-preview")?.removeAttribute("src");
  resetMetrics();
  pauseTutorial();
  localStorage.removeItem(TOKEN_KEY);
  showAuthView();
  animateAuthIn();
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

const TAB_TITLES = { tutorial: "Tutorial", kb: "Knowledge Base", config: "Configuration", chat: "Playground", embed: "Embed", metrics: "Metrics" };

function switchTab(tabName) {
  const fromDrawer = document.getElementById("sidebar")?.classList.contains("open");
  const shown = document.querySelector(".tab-panel:not(.hidden)");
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
  hideTooltip();
  if (tabName === "embed") loadWidget().catch((err) => toast(err.message, "error"));
  if (tabName === "metrics") loadMetrics();
  if (tabName === "tutorial") openTutorial();
  else pauseTutorial();
  const panel = document.getElementById(`panel-${tabName}`);
  if (panel && panel !== shown) animatePanelIn(panel);
  if (fromDrawer) {
    // Picked from the mobile drawer: close it and land on the new page's heading
    setSidebarOpen(false, false);
    document.querySelector(`#panel-${tabName} .page-title`)?.focus();
  }
}

// ---------------------------------------------------------------------------
// Motion (GSAP). Optional everywhere: without GSAP, or for people who ask for
// reduced motion, pages change at once instead of animating.
// ---------------------------------------------------------------------------
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const canAnimate = () => Boolean(window.gsap) && !reducedMotion.matches;
const scrollBehavior = () => (reducedMotion.matches ? "auto" : "smooth");

// Reduced motion keeps the cue that something changed: a short fade that doesn't move
function fadeIn(targets) {
  if (!window.gsap || !targets.length) return;
  gsap.killTweensOf(targets);
  gsap.fromTo(targets, { opacity: 0 }, { opacity: 1, duration: 0.16, ease: "none", clearProps: "opacity" });
}

// A page that has just opened settles in, so it's clear what changed
function animatePanelIn(panel) {
  if (!panel) return;
  const parts = panel.querySelectorAll(":scope > .topbar .topbar-text, :scope > .page > *");
  if (!canAnimate()) return fadeIn(parts);
  gsap.killTweensOf(parts);
  gsap.fromTo(parts, { opacity: 0, y: 6 }, {
    opacity: 1, y: 0, duration: 0.3, ease: "power2.out", stagger: { amount: 0.16 }, clearProps: "opacity,transform",
  });
}

function animateAuthIn() {
  if (!canAnimate()) return;
  const parts = document.querySelectorAll(".auth-inner > *, .auth-aside");
  gsap.fromTo(parts, { opacity: 0, y: 10 }, {
    opacity: 1, y: 0, duration: 0.5, ease: "power3.out", stagger: 0.06, clearProps: "opacity,transform",
  });
}

// ---------------------------------------------------------------------------
// Tutorial: five steps, a 3D stage of them (three.js, loaded the first time the
// tab opens) and screenshots of the real pages with numbered arrows.
// ---------------------------------------------------------------------------
const TUTORIAL_STEPS = 5;
const tutorial = { step: 0, scene: null, loading: null, unavailable: false, timeline: null, opened: false };

function webglAvailable() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext(); // only a probe: free its context now
    return Boolean(gl);
  } catch {
    return false;
  }
}

function hideTutorialStage() {
  tutorial.unavailable = true;
  if (tutorial.scene) tutorial.scene.dispose();
  tutorial.scene = null;
  document.getElementById("tutorial-stage").hidden = true;
}

function loadTutorialScene() {
  if (tutorial.scene || tutorial.loading || tutorial.unavailable) return;
  if (!webglAvailable()) {
    hideTutorialStage(); // the steps below don't need it
    return;
  }
  const stage = document.getElementById("tutorial-stage");
  tutorial.loading = import("/static/tutorial3d.js")
    .then(({ createTutorialScene }) => {
      tutorial.scene = createTutorialScene(stage, {
        reducedMotion,
        onPick: (step) => showTutorialStep(step, { announce: true }),
        onLost: hideTutorialStage,
      });
      tutorial.scene.show(tutorial.step);
      if (!document.getElementById("panel-tutorial").classList.contains("hidden")) tutorial.scene.start();
    })
    .catch((err) => {
      console.warn("The tutorial's 3D view isn't available here:", err);
      hideTutorialStage();
    })
    .finally(() => {
      tutorial.loading = null;
    });
}

function openTutorial() {
  showTutorialStep(tutorial.step, { first: !tutorial.opened });
  tutorial.opened = true;
  if (tutorial.scene) tutorial.scene.start();
  // The 3D stage loads after the tab has painted, so the tap is answered first
  else requestAnimationFrame(() => setTimeout(loadTutorialScene, 0));
}

function pauseTutorial() {
  if (tutorial.scene) tutorial.scene.stop();
}

function showTutorialStep(index, { announce: speak = false, first = false } = {}) {
  const step = Math.max(0, Math.min(TUTORIAL_STEPS - 1, index));
  const previous = tutorial.step;
  tutorial.step = step;

  document.querySelectorAll("#tutorial-steps .tutorial-step").forEach((btn) => {
    const i = Number(btn.dataset.step);
    if (i === step) btn.setAttribute("aria-current", "step");
    else btn.removeAttribute("aria-current");
    btn.classList.toggle("is-done", i < step);
  });

  if (tutorial.timeline) tutorial.timeline.progress(1).kill();
  tutorial.timeline = null;
  const panels = [...document.querySelectorAll("#panel-tutorial [data-step-panel]")];
  panels.forEach((p, i) => { p.hidden = i !== step; });
  const panel = panels[step];
  buildShot(panel);

  const prev = document.getElementById("tutorial-prev");
  const next = document.getElementById("tutorial-next");
  const prevHadFocus = document.activeElement === prev;
  prev.disabled = step === 0;
  if (prevHadFocus && prev.disabled) next.focus(); // never strand focus on a button that just went away
  document.getElementById("tutorial-next-label").textContent = step === TUTORIAL_STEPS - 1 ? "Back to step 1" : "Next step";

  if (tutorial.scene) tutorial.scene.show(step);
  if (speak) {
    const title = panel.querySelector(".tutorial-heading").textContent;
    document.getElementById("tutorial-live").textContent = `Step ${step + 1} of ${TUTORIAL_STEPS}: ${title}`;
  }
  if (first || step !== previous) animateTutorialStep(panel, step >= previous ? 1 : -1);

  // The next screenshot is fetched ahead, so the step after this one appears at once
  const upcoming = panels[step + 1]?.querySelector(".shot-frame img");
  if (upcoming && !upcoming.complete) upcoming.loading = "eager";
}

// Draw the numbered outlines and arrows over a step's screenshot, from its list items
function buildShot(panel) {
  const frame = panel?.querySelector(".shot-frame");
  if (!frame) return;
  // Laid out now, not left to the ResizeObserver: the step's animation draws the arrows
  // along these paths as soon as it starts
  if (frame.dataset.built) {
    layoutShot(frame);
    return;
  }
  frame.dataset.built = "1";
  // Positions in the markup are percentages of the image; the layer's units are
  // 100 across and 62.5 down, because the screenshots are 16:10
  const id = `shot-mask-${panel.dataset.stepPanel}`;
  const svg = svgEl("svg", { class: "shot-layer", viewBox: "0 0 100 62.5", "aria-hidden": "true", focusable: "false" });
  const mask = svgEl("mask", { id });
  mask.append(svgEl("rect", { x: 0, y: 0, width: 100, height: 62.5, fill: "#fff" }));
  const defs = svgEl("defs");
  defs.append(mask);
  svg.append(defs, svgEl("rect", { class: "shot-scrim", x: 0, y: 0, width: 100, height: 62.5, mask: `url(#${id})` }));

  panel.querySelectorAll(".tutorial-points li").forEach((li, i) => {
    const [x1, y1, x2, y2] = li.dataset.box.split(" ").map(Number);
    const [px, py] = li.dataset.pin.split(" ").map(Number);
    const box = { x: x1, y: y1 * 0.625, w: x2 - x1, h: (y2 - y1) * 0.625 };
    const rect = { x: box.x, y: box.y, width: box.w, height: box.h };
    mask.append(svgEl("rect", { ...rect, fill: "#000" })); // a clear window in the dimming

    const group = svgEl("g", { class: "shot-mark" });
    const outline = svgEl("rect", { ...rect, class: "shot-box" });
    const arrow = svgEl("path", { class: "shot-arrow" });
    const head = svgEl("path", { class: "shot-head" });
    group.append(outline, arrow, head);
    svg.append(group);

    const pin = document.createElement("span");
    pin.className = "shot-pin";
    pin.textContent = String(i + 1);
    pin.setAttribute("aria-hidden", "true");
    pin.style.left = `${px}%`;
    pin.style.top = `${py}%`;
    frame.append(pin);

    li._shot = { box, pin: { x: px, y: py * 0.625 }, group, outline, arrow, head, pinEl: pin, bend: i % 2 ? -1 : 1 };
    const hot = (on) => {
      frame.classList.toggle("has-hot", on);
      li.classList.toggle("is-hot", on);
      group.classList.toggle("is-hot", on);
      pin.classList.toggle("is-hot", on);
    };
    li.addEventListener("mouseenter", () => hot(true));
    li.addEventListener("mouseleave", () => hot(false));
  });
  frame.append(svg);
  new ResizeObserver(() => layoutShot(frame)).observe(frame);
  layoutShot(frame);
}

// Sizes follow the rendered image, so lines stay 2px and arrows stop just short of their target
function layoutShot(frame) {
  const width = frame.clientWidth;
  if (!width) return;
  const unit = 100 / width; // viewBox units per CSS pixel
  // Every read before any write, so the attribute changes don't force a layout per point
  const shots = [...frame.closest("[data-step-panel]").querySelectorAll(".tutorial-points li")]
    .map((li) => li._shot)
    .filter(Boolean)
    .map((s) => [s, s.pinEl.offsetWidth]);
  shots.forEach(([s, pinWidth]) => {
    s.outline.setAttribute("rx", 4 * unit);
    s.outline.setAttribute("stroke-width", 2 * unit);
    s.arrow.setAttribute("stroke-width", 2 * unit);
    const radius = (pinWidth / 2 || 12) * unit;
    // The nearest point of the outline to the pin; no arrow when the pin sits on the outline
    const tx = Math.min(Math.max(s.pin.x, s.box.x), s.box.x + s.box.w);
    const ty = Math.min(Math.max(s.pin.y, s.box.y), s.box.y + s.box.h);
    const dx = tx - s.pin.x;
    const dy = ty - s.pin.y;
    const distance = Math.hypot(dx, dy);
    if (distance < radius + 8 * unit) {
      s.arrow.setAttribute("d", "");
      s.head.setAttribute("d", "");
      return;
    }
    const ux = dx / distance;
    const uy = dy / distance;
    const start = { x: s.pin.x + ux * (radius + 3 * unit), y: s.pin.y + uy * (radius + 3 * unit) };
    const tip = { x: tx - ux * 3 * unit, y: ty - uy * 3 * unit };
    const length = Math.hypot(tip.x - start.x, tip.y - start.y);
    const bend = Math.min(length * 0.22, 26 * unit) * s.bend;
    const control = { x: (start.x + tip.x) / 2 - uy * bend, y: (start.y + tip.y) / 2 + ux * bend };
    // Arrowhead along the curve's last direction
    const hx = tip.x - control.x;
    const hy = tip.y - control.y;
    const hl = Math.hypot(hx, hy) || 1;
    const ax = hx / hl;
    const ay = hy / hl;
    const size = 8 * unit;
    const base = { x: tip.x - ax * size, y: tip.y - ay * size };
    s.arrow.setAttribute("d", `M${start.x} ${start.y}Q${control.x} ${control.y} ${base.x + ax * unit} ${base.y + ay * unit}`);
    s.head.setAttribute("d", `M${tip.x} ${tip.y}L${base.x - ay * size * 0.55} ${base.y + ax * size * 0.55}L${base.x + ay * size * 0.55} ${base.y - ax * size * 0.55}Z`);
    const total = s.arrow.getTotalLength();
    s.arrow.style.strokeDasharray = `${total} ${total}`;
  });
}

function animateTutorialStep(panel, direction) {
  if (!canAnimate()) return fadeIn(panel.querySelectorAll(".tutorial-copy > *"));
  const marks = [...panel.querySelectorAll(".shot-mark")];
  const arrows = marks.map((g) => g.querySelector(".shot-arrow")).filter((a) => a.getAttribute("d"));
  const tl = gsap.timeline({ defaults: { ease: "power3.out" }, onComplete: () => { tutorial.timeline = null; } });
  tl.fromTo(panel.querySelectorAll(".tutorial-copy > *"), { opacity: 0, x: 16 * direction }, {
    opacity: 1, x: 0, duration: 0.42, stagger: 0.04, clearProps: "opacity,transform",
  })
    .fromTo(panel.querySelector(".shot-frame"), { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.45, clearProps: "opacity,transform" }, 0.05)
    .fromTo(panel.querySelector(".shot-scrim"), { opacity: 0 }, { opacity: 1, duration: 0.5, clearProps: "opacity" }, 0.3)
    .fromTo(panel.querySelectorAll(".shot-box"), { opacity: 0 }, { opacity: 1, duration: 0.3, stagger: 0.14, clearProps: "opacity" }, 0.4)
    .fromTo(panel.querySelectorAll(".shot-pin"), { opacity: 0, scale: 0.4 }, {
      opacity: 1, scale: 1, duration: 0.4, ease: "back.out(2.2)", stagger: 0.14, clearProps: "opacity,transform",
    }, 0.45)
    .fromTo(arrows, { strokeDashoffset: (i, el) => el.getTotalLength() }, {
      strokeDashoffset: 0, duration: 0.5, ease: "power2.inOut", stagger: 0.14, clearProps: "strokeDashoffset",
    }, 0.55)
    .fromTo(panel.querySelectorAll(".shot-head"), { opacity: 0 }, { opacity: 1, duration: 0.2, stagger: 0.14, clearProps: "opacity" }, 0.95);
  tutorial.timeline = tl;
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
  setView("login-panel", !isSignup);
  setView("signup-panel", isSignup);
}

function jumpToUpload() {
  switchTab("kb");
  const card = document.getElementById("upload-card");
  if (!card) return;
  card.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
  document.getElementById("upload-files-input").focus({ preventScroll: true });
}

function formatChunks(n) {
  const count = Number(n) || 0;
  return `${count} ${count === 1 ? "chunk" : "chunks"}`;
}

async function initApp() {
  if (!state.token) {
    showAuthView();
    animateAuthIn();
    return;
  }
  try {
    state.user = await apiFetch("/api/auth/me");
    renderUserProfile();
    showAppView();
    animatePanelIn(document.querySelector(".tab-panel:not(.hidden)"));
    await Promise.all([loadOptions(), loadConfig(), refreshKnowledgeBase()]);
  } catch (err) {
    if (err.network) {
      // The dialog explains the problem; load everything again once the connection is back
      network.onRestore = initApp;
      if (document.getElementById("app-view").classList.contains("hidden")) showAuthView();
      return;
    }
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
        await apiFetch(`/api/kb/folders?folder_path=${encodeURIComponent(fp)}`, {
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
      panel.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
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

  const folder = document.getElementById("chat-folder-filter").value.trim();
  const tags = document.getElementById("chat-tags-filter").value.split(",").map((t) => t.trim()).filter(Boolean);
  const body = { message };
  if (folder) body.folder_path = folder;
  if (tags.length) body.tags = tags;

  input.value = "";
  appendChatBubble("user", message);
  const doneLoading = btnLoad(document.getElementById("chat-send-btn"), "Streaming…");
  const reply = appendChatBubble("assistant", "", "streaming...");
  // One text node that grows as the answer arrives, instead of rewriting the whole bubble per word
  const answer = reply.contentEl.appendChild(document.createTextNode(""));
  const msgBox = document.getElementById("chat-messages");
  let scrollQueued = false;
  const scrollToEnd = () => {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      msgBox.scrollTop = msgBox.scrollHeight;
    });
  };

  try {
    // One request: the stream starts with the passages the answer uses, then the answer
    const res = await send("/api/rag/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${state.token}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw responseError(res, await readBody(res));

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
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
        if (data.sources) {
          renderSources(data.sources);
        } else if (data.delta) {
          answer.appendData(data.delta);
          scrollToEnd();
        } else if (data.done) {
          const usageStr = data.usage?.total_tokens ? ` | ${data.usage.total_tokens} tokens` : "";
          reply.metaEl.textContent = `model: ${data.model}${usageStr}`;
          if (!reply.metaEl.parentElement) reply.bubble.appendChild(reply.metaEl);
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

// Saved before the server started refusing it: looks like "allow everything" but matches no website
function isUnusableDomain(entry) {
  return entry.split(":")[0] === "0.0.0.0";
}

function describeDomain(entry) {
  if (isUnusableDomain(entry)) return "Matches no website. Remove it and add the address from your browser's address bar.";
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
  const option = (fp, note = "") => `<option value="${escapeHtml(fp)}">${escapeHtml(fp)}${note}</option>`;
  // The saved folder may have been renamed or deleted since
  const missing = current && !state.folders.includes(current) ? option(current, " (not found)") : "";
  select.innerHTML = `<option value="">All documents</option>${missing}${state.folders.map((fp) => option(fp)).join("")}`;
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
        <span class="domain-hint${isUnusableDomain(entry) ? " domain-hint-warn" : ""}">${escapeHtml(describeDomain(entry))}</span>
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
    // Browsers send the origin "null" from a page opened as a file: nothing to allow, so explain instead
    const fromFile = item.origin === "null";
    const name = fromFile ? "A page opened from a file (file://)" : item.origin;
    const refused = `Refused ${timeAgo(item.at)}`;
    const hint = fromFile
      ? `${refused}. Pages opened from a file have no web address. Open yours through a local web server, such as VS Code's Live Server, then allow the address it shows.`
      : refused;
    const li = document.createElement("li");
    li.className = "domain-row";
    li.innerHTML = `
      <div class="domain-main">
        <span class="domain-name${fromFile ? "" : " mono"}" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
        <span class="domain-hint">${escapeHtml(hint)}</span>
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
  renderLocalSnippetNote(w);
}

function isLoopbackHost(hostname) {
  return hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "[::1]"
    || hostname === "0.0.0.0" || /^127(\.\d{1,3}){3}$/.test(hostname);
}

// A loopback address means each visitor's own computer, so such a snippet only works on this machine
function renderLocalSnippetNote(w) {
  const local = [w.script_url, w.api_base]
    .map((url) => new URL(url, location.href))
    .find((url) => isLoopbackHost(url.hostname));
  document.getElementById("local-snippet-note").hidden = !local;
  if (local) document.getElementById("local-snippet-host").textContent = local.host;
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
// ---------------------------------------------------------------------------
// Metrics: chats per day, busiest times, topics, tokens and conversation history.
// Charts are hand-made SVG and HTML. Every chart has a table view, and keyboard
// users read the same values the hover tooltips show.
// ---------------------------------------------------------------------------
function freshHistory() {
  // show: "all", "unanswered", "not_helpful" or "asked_for_person"; keyword or page narrows it further
  return { items: [], next: null, keyword: null, page: null, show: "all", request: 0 };
}

const metricsState = {
  days: 7,
  data: null,              // the last /api/metrics answer
  request: 0,              // only the newest request may draw
  history: freshHistory(),
  tables: new Set(),       // charts shown as tables
  focus: {},               // bar charts: the bar read with the keyboard
  conversationId: null,    // the conversation open in the dialog
  widths: {},              // bar charts are redrawn when their width changes
};

const numberFormat = new Intl.NumberFormat();
const compactFormat = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const percentFormat = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 0 });
const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const longDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const hourFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

// Monday first, like the API's heatmap (1 January 2024 was a Monday)
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i));
const WEEKDAY_SHORT = WEEKDAYS.map((d) => weekdayShort.format(d));
const WEEKDAY_LONG = WEEKDAYS.map((d) => weekdayLong.format(d));

const formatCount = (n) => numberFormat.format(Number(n) || 0);
const formatTokens = (n) => ((Number(n) || 0) >= 10000 ? compactFormat.format(n) : formatCount(n));
const formatPercent = (rate) => (rate == null ? "—" : percentFormat.format(rate));
const formatSeconds = (ms) => (ms == null ? "—" : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
const minuteFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const formatMinutes = (m) => `${minuteFormat.format(m)} min`;
// Team time: minutes up to an hour, then hours
function formatDuration(minutes) {
  if (minutes == null) return "—";
  if (minutes < 60) return formatMinutes(Math.round(minutes * 10) / 10);
  const hours = minutes / 60;
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: hours < 10 ? 1 : 0 }).format(hours)} h`;
}
const plural = (n, one, many) => `${formatCount(n)} ${Number(n) === 1 ? one : many}`;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const hourLabel = (h) => hourFormat.format(new Date(2024, 0, 1, h));
const hourRange = (h) => `${hourLabel(h)}–${hourLabel((h + 1) % 24)}`;

// The API's days are the owner's local dates, like "2026-12-06"
function parseDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// Small DOM builders: visitors' words only ever reach the page as text, never as HTML
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child != null && child !== false) node.append(child);
  }
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) if (value != null) node.setAttribute(key, value);
  if (text != null) node.textContent = text;
  return node;
}

function icon(id) {
  const svg = svgEl("svg", { "aria-hidden": "true" });
  svg.append(svgEl("use", { href: `#${id}` }));
  return svg;
}

function announce(text) {
  const live = document.getElementById("chart-live");
  live.textContent = "";
  requestAnimationFrame(() => (live.textContent = text));
}

function metricsParams(extra = {}) {
  const params = new URLSearchParams({
    days: String(metricsState.days),
    offset: String(-new Date().getTimezoneOffset()), // used if the server doesn't know the zone
  });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone) params.set("tz", zone);
  for (const [key, value] of Object.entries(extra)) {
    if (value != null && value !== false && value !== "") params.set(key, String(value));
  }
  return params.toString();
}

// ---- Loading -----------------------------------------------------------------
async function loadMetrics() {
  const id = ++metricsState.request;
  const page = document.getElementById("metrics-page");
  if (metricsState.data) page.classList.add("is-refreshing"); // keep the last numbers, dimmed
  page.setAttribute("aria-busy", "true");
  const history = loadConversations({ reset: true });
  try {
    const data = await apiFetch(`/api/metrics?${metricsParams()}`);
    if (id !== metricsState.request) return;
    metricsState.data = data;
    renderMetrics(data);
  } catch (err) {
    if (id === metricsState.request && !err.network) toast(err.message, "error");
  } finally {
    if (id === metricsState.request) {
      page.classList.remove("is-refreshing");
      page.removeAttribute("aria-busy");
    }
  }
  await history;
}

function renderMetrics(data) {
  const t = data.totals;
  const zone = String(data.range.timezone || "").replace(/_/g, " ");
  document.getElementById("metrics-range-note").textContent =
    `${dateFormat.format(parseDay(data.range.start))} – ${dateFormat.format(parseDay(data.range.end))} · days and hours in ${zone}`;
  document.getElementById("metrics-empty").classList.toggle("hidden", Boolean(t.loads || t.opens || t.questions));
  renderKpis(data);
  renderEngagement(data);
  renderQuality(data);
  renderGaps(data);
  renderTopics(data);
  renderPages(data);
  renderChatsChart(data);
  renderTokensChart(data);
  renderHeatmap(data);
  for (const id of metricsState.tables) renderTable(id);
}

// ---- Stat tiles ----------------------------------------------------------------
function deltaNote(current, previous) {
  const days = metricsState.days;
  if (!previous) return current ? `None in the previous ${days} days` : " ";
  const change = Math.round(((current - previous) / previous) * 100);
  if (change === 0) return `Same as the previous ${days} days`;
  const up = change > 0;
  return [
    el("span", { class: "delta-arrow", "aria-hidden": "true", text: up ? "▲" : "▼" }),
    el("span", { class: "sr-only", text: up ? "Up " : "Down " }),
    `${Math.abs(change)}% vs previous ${days} days`,
  ];
}

function setKpi(id, value, note) {
  document.getElementById(id).textContent = value;
  document.getElementById(`${id}-note`).replaceChildren(...[note].flat());
}

function renderKpis(data) {
  const t = data.totals;
  const p = data.previous;
  const covered = t.answered + t.unanswered;
  setKpi("kpi-conversations", formatCount(t.conversations), deltaNote(t.conversations, p.conversations));
  setKpi("kpi-questions", formatCount(t.questions), deltaNote(t.questions, p.questions));
  setKpi(
    "kpi-answered",
    formatPercent(data.engagement.answered_rate),
    covered ? `${formatCount(t.answered)} of ${plural(covered, "question", "questions")}` : "No questions yet",
  );
  const rated = t.helpful + t.not_helpful;
  setKpi(
    "kpi-satisfaction",
    formatPercent(data.engagement.satisfaction),
    rated ? `${formatCount(t.helpful)} of ${plural(rated, "rating", "ratings")}` : "No ratings yet",
  );
  // An estimate from the owner's own minutes: without them there is no number to show
  const minutes = data.settings?.minutes_per_question;
  const editMinutes = (text, label) =>
    el("button", { class: "link-btn", type: "button", text, "aria-label": label, onclick: openTimeSaved });
  setKpi(
    "kpi-saved",
    minutes ? formatDuration(data.time_saved_minutes) : "—",
    minutes
      ? [
          `${plural(t.answered, "answered question", "answered questions")} × ${formatMinutes(minutes)} · `,
          editMinutes("Change", "Change the minutes per question"),
        ]
      : editMinutes("Set your minutes per question", null),
  );
  setKpi(
    "kpi-tokens",
    formatTokens(t.tokens.total),
    `Visitors ${formatTokens(t.tokens.visitors)} · your tests ${formatTokens(t.tokens.tests)}`,
  );
}

// ---- Engagement ----------------------------------------------------------------
function renderEngagement(data) {
  const t = data.totals;
  const e = data.engagement;
  const steps = [
    { label: "Saw the chat bubble", value: t.loads, note: "Page views with the widget on them" },
    { label: "Opened the chat", value: t.opens, note: e.open_rate == null ? "" : `${formatPercent(e.open_rate)} of page views` },
    { label: "Asked a question", value: t.conversations, note: e.start_rate == null ? "" : `${formatPercent(e.start_rate)} of opened chats` },
  ];
  const max = Math.max(1, ...steps.map((s) => s.value));
  document.getElementById("engagement-funnel").replaceChildren(
    ...steps.map((step, i) =>
      el(
        "li",
        { class: `funnel-step-${i + 1}` },
        el("div", { class: "funnel-head" }, el("span", { text: step.label }), el("strong", { text: formatCount(step.value) })),
        el(
          "div",
          { class: "funnel-track", "aria-hidden": "true" },
          el("span", {
            class: "funnel-bar",
            style: step.value ? `width: ${Math.max(1, (step.value / max) * 100)}%` : "width: 0; min-width: 0",
          }),
        ),
        step.note ? el("p", { class: "funnel-note", text: step.note }) : null,
      ),
    ),
  );

  const perChat = e.questions_per_conversation;
  document.getElementById("engagement-stats").replaceChildren(
    miniStat("Questions per conversation", perChat == null ? "—" : perChat.toLocaleString()),
    miniStat("Asked for a person", historyLink(t.person_requests, "question", "questions", "asked_for_person")),
  );
}

function miniStat(label, value) {
  return el("div", {}, el("dt", { text: label }), el("dd", {}, value));
}

// A count that opens the conversations behind it
function historyLink(count, one, many, show) {
  if (!count) return "None";
  return el("button", { class: "link-btn", type: "button", text: plural(count, one, many), onclick: () => showHistory({ show }) });
}

// ---- Answer quality --------------------------------------------------------------
function renderQuality(data) {
  const t = data.totals;
  const e = data.engagement;
  const fastSeconds = (e.fast_answer_ms || 3000) / 1000;
  document.getElementById("quality-stats").replaceChildren(
    miniStat("Questions it couldn't answer", historyLink(t.unanswered, "question", "questions", "unanswered")),
    miniStat("Answers rated not helpful", historyLink(t.not_helpful, "answer", "answers", "not_helpful")),
    miniStat("Answers visitors rated", formatPercent(e.rated_rate)),
    miniStat(`Started answering within ${fastSeconds} s`, formatPercent(e.fast_rate)),
    miniStat("Average wait for the first words", formatSeconds(t.avg_wait_ms)),
    miniStat("Answers that failed", t.errors ? plural(t.errors, "answer", "answers") : "None"),
  );
}

// ---- Knowledge gaps --------------------------------------------------------------
function renderGaps(data) {
  const list = document.getElementById("gap-list");
  const { items, questions, recent, capped } = data.gaps;
  if (items.length) {
    list.replaceChildren(...items.map(gapItem));
  } else if (recent.length) {
    // Questions too short to have a topic: show them as asked
    list.replaceChildren(...recent.map((text) => el("li", { class: "gap" }, el("p", { class: "gap-example", text: `“${text}”` }))));
  } else {
    const text = !data.totals.questions
      ? "Gaps show up here once visitors ask questions."
      : data.totals.unanswered
        ? "The conversations with questions it couldn't answer have been deleted."
        : "None in this period: your assistant answered every question.";
    list.replaceChildren(el("li", { class: "empty-inline", text }));
  }
  document.getElementById("gaps-note").textContent = questions
    ? `From ${plural(questions, "question", "questions")} it couldn't answer${capped ? ", in the latest conversations" : ""}.`
    : "";
}

// A gap's words come from the same questions: "park · car · cafe" on screen, a list when spoken
function gapItem(item) {
  const spoken = (item.labels || [item.label]).join(", ");
  return el(
    "li",
    { class: "gap" },
    el(
      "div",
      { class: "gap-head" },
      el(
        "span",
        { class: "gap-label" },
        el("span", { "aria-hidden": "true", text: item.label }),
        el("span", { class: "sr-only", text: spoken }),
      ),
      el("span", { class: "gap-count", text: plural(item.questions, "question", "questions") }),
    ),
    el("p", { class: "gap-example", text: `“${item.example}”` }),
    el("button", {
      class: "link-btn",
      type: "button",
      text: "See these conversations",
      "aria-label": `See the conversations about ${spoken} that it couldn't answer`,
      onclick: () => {
        showHistory({ show: "unanswered", keyword: { key: item.key, label: spoken }, page: null });
        announce(`Conversations below now show unanswered questions about ${spoken}.`);
      },
    }),
  );
}

// A list row's count. The button is named by its visible text, so the noun is added for
// screen readers only: "cafe 3 conversations", which also matches what voice users see.
function rowCount(count) {
  return el(
    "span",
    { class: "topic-count" },
    formatCount(count),
    el("span", { class: "sr-only", text: count === 1 ? " conversation" : " conversations" }),
  );
}

// ---- Top pages -------------------------------------------------------------------
// One website: show paths alone. Several: keep each page's host.
function pageLabels(pages) {
  const hosts = new Set(pages.map((page) => page.split("/")[0]));
  if (hosts.size !== 1) return new Map(pages.map((page) => [page, page]));
  const host = [...hosts][0];
  return new Map(pages.map((page) => [page, page.slice(host.length) || "/"]));
}

function renderPages(data) {
  const list = document.getElementById("page-list");
  const note = document.getElementById("pages-note");
  const { items, conversations } = data.pages;
  if (!items.length) {
    list.replaceChildren(el("li", { class: "empty-inline", text: "Pages show up here once visitors start conversations." }));
    note.textContent = "";
    return;
  }
  const max = Math.max(...items.map((item) => item.conversations));
  const labels = pageLabels(items.map((item) => item.page));
  list.replaceChildren(
    ...items.map((item) =>
      el(
        "li",
        {},
        el(
          "button",
          {
            class: "topic",
            type: "button",
            title: item.page,
            dataset: { page: item.page },
            "aria-pressed": String(item.page === metricsState.history.page),
            onclick: () => setHistoryPage(metricsState.history.page === item.page ? null : item.page),
          },
          el("span", { class: "topic-label", text: labels.get(item.page) }),
          el("span", { class: "topic-bar", "aria-hidden": "true" }, el("span", { style: `width: ${(item.conversations / max) * 100}%` })),
          rowCount(item.conversations),
        ),
      ),
    ),
  );
  note.textContent = `From ${plural(conversations, "conversation", "conversations")}. The number is how many started there.`;
}

// ---- Topics --------------------------------------------------------------------
function renderTopics(data) {
  const list = document.getElementById("topic-list");
  const note = document.getElementById("topics-note");
  const { items, conversations, capped } = data.keywords;
  if (!items.length) {
    list.replaceChildren(
      el("li", {
        class: "empty-inline",
        text: conversations ? "No topic comes up more than once yet." : "Topics appear here once visitors ask questions.",
      }),
    );
    note.textContent = "";
    return;
  }
  const max = Math.max(...items.map((item) => item.conversations));
  const active = metricsState.history.keyword?.key;
  list.replaceChildren(
    ...items.map((item) =>
      el(
        "li",
        {},
        el(
          "button",
          {
            class: "topic",
            type: "button",
            dataset: { key: item.key },
            "aria-pressed": String(item.key === active),
            onclick: () => setHistoryKeyword(metricsState.history.keyword?.key === item.key ? null : item),
          },
          el("span", { class: "topic-label", text: item.label }),
          el("span", { class: "topic-bar", "aria-hidden": "true" }, el("span", { style: `width: ${(item.conversations / max) * 100}%` })),
          rowCount(item.conversations),
        ),
      ),
    ),
  );
  note.textContent = capped
    ? `From the latest ${formatCount(conversations)} conversations.`
    : `From ${plural(conversations, "conversation", "conversations")}. The number is how many mention it.`;
}

// ---- Bar charts ------------------------------------------------------------------
const PLOT_HEIGHT = 176;
const MARGIN = { top: 26, right: 8, bottom: 30, left: 44 };

// A y-axis that ends on a round number, with at most four steps of whole numbers
function niceScale(value, maxSteps = 4) {
  const top = Math.max(1, value);
  for (let exp = Math.max(0, Math.floor(Math.log10(top)) - 1); ; exp++) {
    for (const m of [1, 2, 5]) {
      const step = m * 10 ** exp;
      const steps = Math.ceil(top / step);
      if (steps <= maxSteps) return { max: steps * step, step };
    }
  }
}

// Rounded at the data end, square at the baseline
function barPath(x, y, w, h, r) {
  r = Math.min(r, w / 2, h);
  if (r <= 0) return `M${x},${y}h${w}v${h}h${-w}Z`;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function showTooltip(tip, x, y) {
  const box = document.getElementById("chart-tooltip");
  box.replaceChildren(el("strong", { text: tip.title }), ...tip.lines.map((line) => el("div", { class: "tip-row" }, line)));
  box.hidden = false;
  const { width, height } = box.getBoundingClientRect();
  let top = y - height - 12;
  if (top < 8) top = y + 16;
  box.style.left = `${clamp(x - width / 2, 8, window.innerWidth - width - 8)}px`;
  box.style.top = `${top}px`;
}

function hideTooltip() {
  document.getElementById("chart-tooltip").hidden = true;
}

function chartEmpty(container, text) {
  container.replaceChildren(el("div", { class: "chart-empty", text }));
  container.removeAttribute("tabindex");
  container.removeAttribute("role");
  container.removeAttribute("aria-label");
  container.onkeydown = container.onfocus = container.onblur = null;
}

/**
 * rows: [{ date, values: [series1, series2?] }]. Stacked when there are two series.
 * describe(row) -> { title, lines, text }: the tooltip, and what screen readers hear.
 */
function drawBarChart(container, { key, label, rows, describe, yFormat, peakIndex, peakLabel }) {
  const width = Math.max(260, Math.round(container.clientWidth));
  metricsState.widths[key] = width;
  const plotW = width - MARGIN.left - MARGIN.right;
  const height = MARGIN.top + PLOT_HEIGHT + MARGIN.bottom; // the axis labels are inside the box
  const totals = rows.map((row) => row.values.reduce((a, b) => a + b, 0));
  const { max, step } = niceScale(Math.max(...totals));
  const y = (v) => MARGIN.top + PLOT_HEIGHT - (v / max) * PLOT_HEIGHT;
  const slot = plotW / rows.length;
  const barW = Math.max(1, Math.min(24, slot - (slot >= 6 ? 2 : 1))); // thin bars, a 2px gap
  const svg = svgEl("svg", { width, height, viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true" });

  for (let v = 0; v <= max; v += step) {
    const yy = Math.round(y(v)) + 0.5;
    svg.append(svgEl("line", { class: v === 0 ? "viz-axis" : "viz-grid", x1: MARGIN.left, x2: width - MARGIN.right, y1: yy, y2: yy }));
    svg.append(svgEl("text", { class: "viz-tick", x: MARGIN.left - 8, y: yy + 4, "text-anchor": "end" }, yFormat(v)));
  }

  const hover = svgEl("rect", { class: "viz-hover", y: MARGIN.top, width: slot, height: PLOT_HEIGHT, rx: 3, visibility: "hidden" });
  svg.append(hover);

  rows.forEach((row, i) => {
    const x = MARGIN.left + i * slot + (slot - barW) / 2;
    let base = MARGIN.top + PLOT_HEIGHT;
    let below = false;
    row.values.forEach((value, s) => {
      if (!value) return;
      const top = base - (value / max) * PLOT_HEIGHT;
      const bottom = below ? base - 2 : base; // a 2px surface gap between stacked parts
      const h = Math.max(1, bottom - top);
      const isTop = row.values.slice(s + 1).every((v) => !v);
      svg.append(svgEl("path", { class: `viz-series-${s + 1}`, d: barPath(x, bottom - h, barW, h, isTop ? 4 : 0) }));
      base = top;
      below = true;
    });
  });

  // Day labels: as many as fit, always including today
  const every = Math.ceil(rows.length / Math.max(2, Math.floor(plotW / 64)));
  rows.forEach((row, i) => {
    if ((rows.length - 1 - i) % every) return;
    const cx = clamp(MARGIN.left + i * slot + slot / 2, MARGIN.left + 16, width - MARGIN.right - 16);
    const text = rows.length <= 7 ? weekdayShort.format(parseDay(row.date)) : dateFormat.format(parseDay(row.date));
    svg.append(svgEl("text", { class: "viz-tick", x: cx, y: MARGIN.top + PLOT_HEIGHT + 19, "text-anchor": "middle" }, text));
  });

  // One direct label: the busiest day
  if (peakIndex != null && peakIndex >= 0 && totals[peakIndex] > 0) {
    const cx = clamp(MARGIN.left + peakIndex * slot + slot / 2, MARGIN.left + 12, width - MARGIN.right - 12);
    svg.append(svgEl("text", { class: "viz-label", x: cx, y: y(totals[peakIndex]) - 8, "text-anchor": "middle" }, peakLabel));
  }

  container.replaceChildren(svg);
  container.tabIndex = 0;
  container.setAttribute("role", "group");
  container.setAttribute("aria-roledescription", "chart");
  container.setAttribute("aria-label", `${label}. Use the left and right arrow keys to read each day.`);

  const show = (i, speak = false) => {
    if (i == null) {
      hover.setAttribute("visibility", "hidden");
      hideTooltip();
      return;
    }
    hover.setAttribute("x", MARGIN.left + i * slot);
    hover.setAttribute("visibility", "visible");
    const box = svg.getBoundingClientRect();
    const scale = box.width / width;
    const tip = describe(rows[i]);
    showTooltip(tip, box.left + (MARGIN.left + i * slot + slot / 2) * scale, box.top + y(totals[i]) * scale);
    if (speak) announce(tip.text);
  };
  const focusIndex = () => metricsState.focus[key] ?? (peakIndex >= 0 ? peakIndex : rows.length - 1);

  svg.addEventListener("pointermove", (e) => {
    const box = svg.getBoundingClientRect();
    const i = Math.floor(((e.clientX - box.left) * (width / box.width) - MARGIN.left) / slot);
    show(i >= 0 && i < rows.length ? i : null);
  });
  svg.addEventListener("pointerleave", () => show(document.activeElement === container ? focusIndex() : null));
  container.onfocus = () => show(focusIndex(), true);
  container.onblur = () => show(null);
  container.onkeydown = (e) => {
    let i = focusIndex();
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") i -= 1;
    else if (e.key === "ArrowRight" || e.key === "ArrowUp") i += 1;
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = rows.length - 1;
    else if (e.key === "Escape") return show(null);
    else return;
    e.preventDefault();
    metricsState.focus[key] = clamp(i, 0, rows.length - 1);
    show(metricsState.focus[key], true);
  };
}

function renderChatsChart(data) {
  const container = document.getElementById("chats-chart");
  const peak = data.peak.day;
  document.getElementById("chats-chart-desc").textContent = peak
    ? `Conversations visitors started each day. Busiest: ${dayFormat.format(parseDay(peak.date))}, with ${plural(peak.conversations, "chat", "chats")}.`
    : "Conversations visitors started each day.";
  if (!peak) return chartEmpty(container, "No chats in this period yet.");
  const rows = data.daily.map((day) => ({ date: day.date, day, values: [day.conversations] }));
  drawBarChart(container, {
    key: "chats",
    label: "Chats per day, bar chart",
    rows,
    yFormat: formatCount,
    peakIndex: rows.findIndex((row) => row.date === peak.date),
    peakLabel: formatCount(peak.conversations),
    describe: ({ day }) => {
      const date = dayFormat.format(parseDay(day.date));
      const detail = `${plural(day.questions, "question", "questions")}, ${formatCount(day.answered)} answered from your documents`;
      return {
        title: plural(day.conversations, "chat", "chats"),
        lines: [date, detail],
        text: `${date}: ${plural(day.conversations, "chat", "chats")}, ${detail}.`,
      };
    },
  });
}

function swatchLine(series, text) {
  return el("span", { class: "tip-row" }, el("span", { class: `swatch swatch-${series}`, "aria-hidden": "true" }), text);
}

function renderTokensChart(data) {
  const container = document.getElementById("tokens-chart");
  const tokens = data.totals.tokens;
  const perConversation = data.engagement.tokens_per_conversation;
  document.getElementById("tokens-chart-desc").textContent = tokens.total
    ? `${formatCount(tokens.total)} tokens in this period: visitors ${formatCount(tokens.visitors)}, your tests ${formatCount(tokens.tests)} (Embed preview ${formatCount(tokens.preview)}, Playground ${formatCount(tokens.playground)}).` +
      (perConversation != null ? ` About ${formatCount(perConversation)} per visitor conversation.` : "")
    : "Tokens the model used for answers.";
  if (!tokens.total) return chartEmpty(container, "No tokens used in this period yet.");
  const rows = data.daily.map((day) => ({ date: day.date, day, values: [day.visitor_tokens, day.test_tokens] }));
  const totals = rows.map((row) => row.values[0] + row.values[1]);
  const peakIndex = totals.indexOf(Math.max(...totals));
  drawBarChart(container, {
    key: "tokens",
    label: "Tokens per day, stacked bar chart of visitors and your tests",
    rows,
    yFormat: (v) => compactFormat.format(v),
    peakIndex,
    peakLabel: formatTokens(totals[peakIndex]),
    describe: ({ day }) => {
      const date = dayFormat.format(parseDay(day.date));
      const total = day.visitor_tokens + day.test_tokens;
      return {
        title: `${formatCount(total)} tokens`,
        lines: [date, swatchLine(1, `Visitors ${formatCount(day.visitor_tokens)}`), swatchLine(2, `Your tests ${formatCount(day.test_tokens)}`)],
        text: `${date}: ${formatCount(total)} tokens. Visitors ${formatCount(day.visitor_tokens)}, your tests ${formatCount(day.test_tokens)}.`,
      };
    },
  });
}

// ---- Busiest times (heatmap) -------------------------------------------------------
const HEAT_NARROW = 520; // matches the @container heat rule in styles.css

function heatLevel(value, max) {
  return value ? clamp(Math.ceil((value / max) * 5), 1, 5) : 0;
}

// Where an item sits: days down and hours across, or (narrow cards) hours down and days across
function heatPosition(wideRow, wideColumn) {
  return `--wr: ${wideRow}; --wc: ${wideColumn}; --nr: ${wideColumn}; --nc: ${wideRow}`;
}

// A header's short visible label ("Mon", "9a", or none between ticks), with the full words
// as its text for screen readers, so every header has content of its own
function heatHeading(short, full) {
  return [short && el("span", { "aria-hidden": "true", text: short }), el("span", { class: "sr-only", text: full })];
}

function renderHeatmap(data) {
  const wrap = document.getElementById("heatmap");
  const cells = data.heatmap;
  const peak = data.peak.hour;
  const zone = String(data.range.timezone || "").replace(/_/g, " ");
  document.getElementById("heatmap-desc").textContent = `Questions by day of the week and hour, in ${zone}.`;
  document.getElementById("heatmap-peak").textContent = peak
    ? `Busiest: ${WEEKDAY_LONG[peak.weekday]}, ${hourRange(peak.hour)}, with ${plural(peak.questions, "question", "questions")}.`
    : "";
  if (!peak) {
    wrap.replaceChildren(el("div", { class: "chart-empty", text: "No questions in this period yet." }));
    return;
  }
  const max = Math.max(...cells.flat());
  const grid = el(
    "div",
    { class: "heatmap", role: "grid", "aria-label": "Questions by day and hour", "aria-describedby": "heatmap-peak" },
    el(
      "div",
      { class: "heat-row", role: "row" },
      el("span", { class: "heat-item", role: "columnheader", style: heatPosition(1, 1) }, el("span", { class: "sr-only", text: "Day" })),
      Array.from({ length: 24 }, (_, h) =>
        el(
          "span",
          { class: "heat-item heat-hour", role: "columnheader", style: heatPosition(1, h + 2) },
          heatHeading(h % 3 ? "" : hourLabel(h), hourRange(h)),
        ),
      ),
    ),
    cells.map((hours, d) =>
      el(
        "div",
        { class: "heat-row", role: "row" },
        el(
          "span",
          { class: "heat-item heat-day", role: "rowheader", style: heatPosition(d + 2, 1) },
          heatHeading(WEEKDAY_SHORT[d], WEEKDAY_LONG[d]),
        ),
        hours.map((value, h) => {
          const isPeak = peak.weekday === d && peak.hour === h;
          return el("span", {
            class: `heat-item heat-cell heat-${heatLevel(value, max)}${isPeak ? " is-peak" : ""}`,
            role: "gridcell",
            tabindex: isPeak ? "0" : "-1", // one stop in the tab order; arrow keys move inside
            "aria-label": `${WEEKDAY_LONG[d]}, ${hourRange(h)}: ${plural(value, "question", "questions")}`,
            dataset: { d: String(d), h: String(h), value: String(value) },
            style: heatPosition(d + 2, h + 2),
          });
        }),
      ),
    ),
  );

  const tipFor = (cell) => {
    const { d, h, value } = cell.dataset;
    const box = cell.getBoundingClientRect();
    showTooltip(
      { title: plural(value, "question", "questions"), lines: [`${WEEKDAY_LONG[d]}, ${hourRange(Number(h))}`] },
      box.left + box.width / 2,
      box.top,
    );
  };
  grid.addEventListener("pointerover", (e) => {
    const cell = e.target.closest(".heat-cell");
    if (cell) tipFor(cell);
  });
  grid.addEventListener("pointerleave", hideTooltip);
  grid.addEventListener("focusin", (e) => {
    const cell = e.target.closest(".heat-cell");
    if (cell) tipFor(cell);
  });
  grid.addEventListener("focusout", hideTooltip);
  grid.addEventListener("keydown", (e) => {
    const cell = e.target.closest(".heat-cell");
    if (!cell) return;
    let d = Number(cell.dataset.d);
    let h = Number(cell.dataset.h);
    const narrow = wrap.clientWidth <= HEAT_NARROW; // hours run down the card: arrows follow what's on screen
    const across = narrow ? "d" : "h";
    const steps = { ArrowRight: [across, 1], ArrowLeft: [across, -1], ArrowDown: [narrow ? "h" : "d", 1], ArrowUp: [narrow ? "h" : "d", -1] };
    if (steps[e.key]) {
      const [axis, by] = steps[e.key];
      if (axis === "d") d += by;
      else h += by;
    } else if (e.key === "Home" || e.key === "End") {
      const end = e.key === "End";
      if (across === "d") d = end ? 6 : 0;
      else h = end ? 23 : 0;
    } else if (e.key === "Escape") {
      return hideTooltip();
    } else {
      return;
    }
    e.preventDefault();
    const next = grid.querySelector(`.heat-cell[data-d="${clamp(d, 0, 6)}"][data-h="${clamp(h, 0, 23)}"]`);
    grid.querySelectorAll('.heat-cell[tabindex="0"]').forEach((c) => c.setAttribute("tabindex", "-1"));
    next.setAttribute("tabindex", "0");
    next.focus();
  });
  wrap.replaceChildren(grid);
}

// ---- Table views -------------------------------------------------------------------
const TABLES = {
  chats: (data) => ({
    caption: "Chats per day",
    head: ["Day", "Chats", "Questions", "Answered from your documents"],
    rows: data.daily.map((d) => [dayFormat.format(parseDay(d.date)), d.conversations, d.questions, d.answered]),
  }),
  tokens: (data) => ({
    caption: "Tokens per day",
    head: ["Day", "Visitors", "Your tests", "Total"],
    rows: data.daily.map((d) => [dayFormat.format(parseDay(d.date)), d.visitor_tokens, d.test_tokens, d.visitor_tokens + d.test_tokens]),
  }),
  heatmap: (data) => ({
    caption: "Questions by day and hour",
    head: ["Day", ...Array.from({ length: 24 }, (_, h) => hourRange(h))],
    rows: WEEKDAY_LONG.map((name, d) => [name, ...data.heatmap[d]]),
  }),
};

function renderTable(id) {
  const data = metricsState.data;
  const box = document.getElementById(`${id}-table`);
  if (!data) return box.replaceChildren();
  const { caption, head, rows } = TABLES[id](data);
  box.replaceChildren(
    el(
      "table",
      {},
      el("caption", { class: "sr-only", text: caption }),
      el("thead", {}, el("tr", {}, head.map((text) => el("th", { scope: "col", text })))),
      el(
        "tbody",
        {},
        rows.map(([first, ...values]) =>
          el("tr", {}, el("th", { scope: "row", text: first }), values.map((v) => el("td", { text: formatCount(v) }))),
        ),
      ),
    ),
  );
  // A scrolling region must be reachable from the keyboard
  box.tabIndex = 0;
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", `${caption}, table`);
}

function setTableView(id, on) {
  if (on) metricsState.tables.add(id);
  else metricsState.tables.delete(id);
  document.querySelector(`[data-table-toggle="${id}"]`).setAttribute("aria-pressed", String(on));
  const chart = document.getElementById(id === "heatmap" ? "heatmap" : `${id}-chart`);
  chart.classList.toggle("hidden", on);
  document.getElementById(`${id}-table`).classList.toggle("hidden", !on);
  if (id === "heatmap") document.querySelector(".heat-legend").classList.toggle("hidden", on);
  hideTooltip();
  if (on) renderTable(id);
}

// ---- Conversation history ------------------------------------------------------------
async function loadConversations({ reset = false } = {}) {
  const history = metricsState.history;
  const id = ++history.request;
  const params = metricsParams({
    keyword: history.keyword?.key,
    page: history.page,
    show: history.show === "all" ? "" : history.show,
    before: reset ? null : history.next,
    limit: 20,
  });
  try {
    const page = await apiFetch(`/api/metrics/conversations?${params}`);
    if (id !== history.request) return;
    history.items = reset ? page.items : history.items.concat(page.items);
    history.next = page.next;
    renderConversations();
  } catch (err) {
    if (id === history.request && !err.network) toast(err.message, "error");
  }
}

function syncHistoryFilters() {
  const history = metricsState.history;
  document.querySelectorAll("[data-history-filter]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.historyFilter === history.show));
  });
  // A topic or a page narrows the list further: one at a time
  const focus = history.keyword ? ["Topic", history.keyword.label] : history.page ? ["Page", history.page] : null;
  document.getElementById("history-topic").classList.toggle("hidden", !focus);
  document.getElementById("history-filter-kind").textContent = focus ? focus[0] : "Topic";
  document.getElementById("history-topic-label").textContent = focus ? focus[1] : "";
  document.querySelectorAll("#topic-list .topic").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.key === history.keyword?.key));
  });
  document.querySelectorAll("#page-list .topic").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(btn.dataset.page === history.page));
  });
}

const EMPTY_HISTORY = {
  all: "No conversations in this period yet.",
  unanswered: "Your assistant answered every question in this period.",
  not_helpful: "No visitor rated an answer not helpful in this period.",
  asked_for_person: "No visitor asked for a person in this period.",
};

function renderConversations() {
  const history = metricsState.history;
  const list = document.getElementById("conversation-list");
  syncHistoryFilters();
  document.getElementById("conversations-more-btn").classList.toggle("hidden", !history.next);
  if (!history.items.length) {
    const narrowed = history.keyword || history.page;
    const text = !narrowed
      ? EMPTY_HISTORY[history.show]
      : history.show !== "all"
        ? "No conversations in this period match both filters."
        : history.keyword
          ? "No conversations in this period mention this topic."
          : "No conversations in this period started on this page.";
    list.replaceChildren(el("li", { class: "history-empty", text }));
    return;
  }
  list.replaceChildren(...history.items.map(conversationRow));
}

function conversationRow(c) {
  const where = c.page || (c.origin ? originHost(c.origin) : "");
  const meta = [timeAgo(c.last_at), where, plural(c.questions, "question", "questions")].filter(Boolean).join(" · ");
  const badges = [];
  if (c.unanswered) badges.push(el("span", { class: "badge badge-warn" }, icon("i-alert"), `${formatCount(c.unanswered)} unanswered`));
  if (c.not_helpful) badges.push(el("span", { class: "badge badge-warn" }, icon("i-thumb-down"), `${formatCount(c.not_helpful)} not helpful`));
  if (c.errors) badges.push(el("span", { class: "badge badge-danger" }, icon("i-alert"), `${formatCount(c.errors)} failed`));
  if (c.person_requests) badges.push(el("span", { class: "badge" }, icon("i-person"), "Asked for a person"));
  for (const topic of c.topics || []) badges.push(el("span", { class: "badge", text: topic }));
  return el(
    "li",
    {},
    el(
      "button",
      { class: "conversation-row", type: "button", dataset: { id: c.id }, onclick: () => openConversation(c.id) },
      el("span", { class: "conv-question", text: c.first_question || "Conversation" }),
      el("span", { class: "conv-meta", text: meta }),
      badges.length ? el("span", { class: "conv-side" }, badges) : null,
    ),
  );
}

function showHistory(filters, { scroll = true } = {}) {
  Object.assign(metricsState.history, filters);
  loadConversations({ reset: true });
  syncHistoryFilters();
  if (!scroll) return;
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.getElementById("conversations-card").scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
}

function setHistoryKeyword(item) {
  showHistory({ keyword: item, page: null });
  announce(item ? `Conversations below now show the topic ${item.label}.` : "Conversations below show every topic.");
}

function setHistoryPage(page) {
  showHistory({ page, keyword: null });
  announce(page ? `Conversations below now show those started on ${page}.` : "Conversations below show every page.");
}

// ---- One conversation ------------------------------------------------------------------
function messageItem(m) {
  const fromVisitor = m.role === "user";
  const meta = [];
  if (fromVisitor) {
    if (m.asked_for_person) meta.push(el("span", { class: "badge" }, icon("i-person"), "Asked for a person"));
  } else {
    if (m.error) meta.push(el("span", { class: "badge badge-danger" }, icon("i-alert"), "The answer failed"));
    else if (!m.answered) meta.push(el("span", { class: "badge badge-warn" }, icon("i-alert"), "Couldn't answer from your documents"));
    if (m.rating === "up") meta.push(el("span", { class: "badge" }, icon("i-thumb-up"), "Rated helpful"));
    else if (m.rating === "down") meta.push(el("span", { class: "badge badge-warn" }, icon("i-thumb-down"), "Rated not helpful"));
    if (m.wait_ms != null) meta.push(el("span", { text: `First words after ${formatSeconds(m.wait_ms)}` }));
    if (m.tokens) meta.push(el("span", { text: `${formatCount(m.tokens)} tokens` }));
  }
  const at = m.at ? timeFormat.format(new Date(m.at)) : "";
  return el(
    "li",
    { class: `msg msg-${fromVisitor ? "user" : "assistant"}` },
    el("span", { class: "msg-who", text: [fromVisitor ? "Visitor" : "Assistant", at].filter(Boolean).join(" · ") }),
    el("div", { class: "msg-text", text: m.text || "(no text)" }),
    meta.length ? el("div", { class: "msg-meta" }, meta) : null,
  );
}

async function openConversation(id) {
  const dialog = document.getElementById("conversation-dialog");
  const title = document.getElementById("conversation-title");
  const meta = document.getElementById("conversation-meta");
  const messages = document.getElementById("conversation-messages");
  metricsState.conversationId = id;
  title.textContent = "Conversation";
  meta.textContent = "Loading…";
  messages.replaceChildren();
  document.getElementById("conversation-delete-btn").disabled = true;
  if (!dialog.open) dialog.showModal();
  try {
    const c = await apiFetch(`/api/metrics/conversations/${encodeURIComponent(id)}`);
    if (metricsState.conversationId !== id) return;
    const question = c.first_question || "Conversation";
    title.textContent = question.length > 90 ? `${question.slice(0, 89)}…` : question;
    const keepDays = metricsState.data?.retention_days || 90;
    const deleteOn = new Date(new Date(c.last_at).getTime() + keepDays * 86400000);
    meta.textContent = [
      dateTimeFormat.format(new Date(c.started_at)),
      c.page || (c.origin ? originHost(c.origin) : ""),
      plural(c.questions, "question", "questions"),
      `deleted automatically on ${longDateFormat.format(deleteOn)}`,
    ]
      .filter(Boolean)
      .join(" · ");
    messages.replaceChildren(...c.messages.map(messageItem));
    document.getElementById("conversation-delete-btn").disabled = false;
  } catch (err) {
    if (metricsState.conversationId === id) meta.textContent = err.message;
  }
}

async function deleteConversation() {
  const id = metricsState.conversationId;
  if (!id || !confirm("Delete this conversation for good? Its questions and answers are removed; it still counts in the totals.")) return;
  const done = btnLoad(document.getElementById("conversation-delete-btn"), "Deleting…");
  try {
    await apiFetch(`/api/metrics/conversations/${encodeURIComponent(id)}`, { method: "DELETE" });
    document.getElementById("conversation-dialog").close();
    metricsState.history.items = metricsState.history.items.filter((c) => c.id !== id);
    renderConversations();
    document.getElementById("conversations-title").focus();
    toast("Conversation deleted", "success");
    // Topics come from the conversations kept, so they may have changed
    const data = await apiFetch(`/api/metrics?${metricsParams()}`);
    metricsState.data = data;
    renderMetrics(data);
  } catch (err) {
    if (!err.network) toast(err.message, "error");
  } finally {
    done();
  }
}

// Signed out: nothing from this account may stay on screen for the next one
function resetMetrics() {
  metricsState.request += 1;
  metricsState.data = null;
  metricsState.history = freshHistory();
  metricsState.focus = {};
  metricsState.conversationId = null;
  for (const id of ["kpi-conversations", "kpi-questions", "kpi-answered", "kpi-satisfaction", "kpi-saved", "kpi-tokens"]) {
    document.getElementById(id).replaceChildren(el("span", { class: "skeleton", style: "width: 40%; margin-top: 10px" }));
    document.getElementById(`${id}-note`).textContent = " ";
  }
  for (const id of [
    "chats-chart", "tokens-chart", "heatmap", "engagement-funnel", "engagement-stats", "quality-stats", "gap-list",
    "topic-list", "page-list", "conversation-list", "chats-table", "tokens-table", "heatmap-table",
  ]) {
    document.getElementById(id).replaceChildren();
  }
  for (const id of ["metrics-range-note", "heatmap-peak", "topics-note", "gaps-note", "pages-note"]) {
    document.getElementById(id).textContent = "";
  }
  document.getElementById("conversation-dialog").close();
  document.getElementById("time-saved-dialog").close();
  hideTooltip();
}

// ---- The time-saved estimate: the owner's own minutes per question ------------------------
function openTimeSaved() {
  const minutes = metricsState.data?.settings?.minutes_per_question;
  const input = document.getElementById("minutes-per-question");
  input.value = minutes ?? "";
  document.getElementById("time-saved-clear").classList.toggle("hidden", minutes == null);
  setTimeSavedError("");
  document.getElementById("time-saved-dialog").showModal();
  input.focus();
}

function setTimeSavedError(message) {
  const error = document.getElementById("time-saved-error");
  error.textContent = message;
  error.classList.toggle("hidden", !message);
  document.getElementById("minutes-per-question").setAttribute("aria-invalid", String(Boolean(message)));
}

async function saveTimeSaved(minutes) {
  const dialog = document.getElementById("time-saved-dialog");
  const button = minutes == null ? document.getElementById("time-saved-clear") : dialog.querySelector('button[type="submit"]');
  const done = btnLoad(button, "Saving…");
  try {
    const settings = await apiFetch("/api/metrics/settings", {
      method: "PUT",
      body: JSON.stringify({ minutes_per_question: minutes }),
    });
    dialog.close();
    const data = metricsState.data;
    if (data) {
      data.settings = settings;
      const perQuestion = settings.minutes_per_question;
      data.time_saved_minutes = perQuestion ? Math.round(data.totals.answered * perQuestion * 10) / 10 : null;
      renderKpis(data);
    }
    // The button that opened the dialog was redrawn: give focus to the new one
    document.querySelector("#kpi-saved-note .link-btn")?.focus();
    toast(minutes == null ? "Time-saved estimate removed" : "Time-saved estimate updated", "success");
  } catch (err) {
    if (!err.network) setTimeSavedError(err.message);
  } finally {
    done();
  }
}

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
  // Folder and tag limits: always open on wide screens, folded on phones, and the folded
  // line says when a limit is set so a narrowed search never goes unnoticed
  const chatScope = document.getElementById("chat-scope");
  const chatScopeLabel = chatScope.querySelector("summary");
  const wideChat = window.matchMedia("(min-width: 641px)");
  const syncChatScope = () => {
    if (wideChat.matches) chatScope.open = true;
    const set = ["chat-folder-filter", "chat-tags-filter"].some((id) => document.getElementById(id).value.trim());
    chatScopeLabel.textContent = set ? "Limited to a folder or tags" : "Limit to a folder or tags";
  };
  syncChatScope();
  wideChat.addEventListener("change", syncChatScope);
  chatScope.addEventListener("input", syncChatScope);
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

  // ---- Metrics --------------------------------------------------------------
  document.querySelectorAll('input[name="metrics-range"]').forEach((input) => {
    input.addEventListener("change", () => {
      metricsState.days = Number(input.value);
      metricsState.focus = {};
      loadMetrics();
    });
  });
  document.getElementById("metrics-refresh-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Refreshing…");
    try {
      await loadMetrics();
    } finally {
      done();
    }
  });
  document.getElementById("metrics-to-embed").addEventListener("click", () => switchTab("embed"));
  document.querySelectorAll("[data-table-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => setTableView(btn.dataset.tableToggle, btn.getAttribute("aria-pressed") !== "true"));
  });
  document.querySelectorAll("[data-history-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      metricsState.history.show = btn.dataset.historyFilter;
      syncHistoryFilters();
      loadConversations({ reset: true });
    });
  });
  document.getElementById("history-topic-clear").addEventListener("click", () => {
    showHistory({ keyword: null, page: null }, { scroll: false });
    document.getElementById("conversations-title").focus(); // the Clear button has just gone
    announce("Conversations below show every topic and page.");
  });
  document.getElementById("gaps-add-btn").addEventListener("click", () => switchTab("kb"));
  const timeSavedDialog = document.getElementById("time-saved-dialog");
  timeSavedDialog.querySelectorAll("[data-dialog-close]").forEach((btn) => {
    btn.addEventListener("click", () => timeSavedDialog.close());
  });
  timeSavedDialog.addEventListener("click", (e) => {
    if (e.target === timeSavedDialog) timeSavedDialog.close(); // a click on the backdrop
  });
  document.getElementById("time-saved-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = document.getElementById("minutes-per-question");
    const minutes = Number(input.value);
    if (!input.value.trim() || !Number.isFinite(minutes) || minutes < 0.5 || minutes > 480) {
      setTimeSavedError("Enter the minutes as a number from 0.5 to 480.");
      input.focus();
      return;
    }
    saveTimeSaved(minutes);
  });
  document.getElementById("time-saved-clear").addEventListener("click", () => saveTimeSaved(null));
  document.getElementById("conversations-more-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Loading…");
    try {
      await loadConversations();
    } finally {
      done();
    }
  });
  const conversationDialog = document.getElementById("conversation-dialog");
  conversationDialog.querySelectorAll("[data-dialog-close]").forEach((btn) => {
    btn.addEventListener("click", () => conversationDialog.close());
  });
  conversationDialog.addEventListener("click", (e) => {
    if (e.target === conversationDialog) conversationDialog.close(); // a click on the backdrop
  });
  conversationDialog.addEventListener("close", () => (metricsState.conversationId = null));
  document.getElementById("conversation-delete-btn").addEventListener("click", deleteConversation);

  // Bar charts are drawn for their width: draw them again when it changes
  const chartObserver = new ResizeObserver((entries) => {
    requestAnimationFrame(() => {
      const data = metricsState.data;
      if (!data) return;
      for (const entry of entries) {
        const key = entry.target.id === "chats-chart" ? "chats" : "tokens";
        const width = Math.round(entry.target.clientWidth);
        if (!width || width === metricsState.widths[key] || !entry.target.querySelector("svg")) continue;
        (key === "chats" ? renderChatsChart : renderTokensChart)(data);
      }
    });
  });
  chartObserver.observe(document.getElementById("chats-chart"));
  chartObserver.observe(document.getElementById("tokens-chart"));
  window.addEventListener("scroll", hideTooltip, { passive: true }); // it would float away from its bar

  // Back on the tab: show what visitors did meanwhile
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !metricsState.data) return;
    if (!document.getElementById("panel-metrics").classList.contains("hidden")) loadMetrics();
  });

  // Connection dialog
  const networkDialog = document.getElementById("network-dialog");
  document.getElementById("network-retry-btn").addEventListener("click", async (e) => {
    const done = btnLoad(e.currentTarget, "Checking…");
    try {
      await checkConnection({ manual: true });
    } finally {
      done();
    }
  });
  document.getElementById("network-close-btn").addEventListener("click", () => networkDialog.close());
  networkDialog.addEventListener("close", () => {
    clearInterval(network.timer);
    network.timer = null;
  });
  window.addEventListener("offline", () => showNetworkProblem("browser"));
  window.addEventListener("online", () => {
    if (networkDialog.open || network.onRestore) checkConnection();
  });

  // Tutorial: the stepper, Back / Next, and each step's "Open …" button
  document.querySelectorAll("#tutorial-steps .tutorial-step").forEach((btn) => {
    btn.addEventListener("click", () => showTutorialStep(Number(btn.dataset.step), { announce: true }));
  });
  document.getElementById("tutorial-prev").addEventListener("click", () => {
    showTutorialStep(tutorial.step - 1, { announce: true });
  });
  document.getElementById("tutorial-next").addEventListener("click", () => {
    showTutorialStep((tutorial.step + 1) % TUTORIAL_STEPS, { announce: true });
  });
  document.querySelectorAll("#panel-tutorial [data-open-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.openTab;
      switchTab(tab);
      document.querySelector(`#panel-${tab} .page-title`)?.focus();
    });
  });

  initApp();
});
