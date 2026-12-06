/*!
 * Paviq website widget v1.0.0
 *
 * Paste once, before </body>:
 *   <script src="https://YOUR-PAVIQ-HOST/static/widget.js" data-paviq-id="pvq_live_…" defer></script>
 *
 * Options, as script attributes or window.PaviqSettings = { … } set before the script:
 *   data-paviq-id  / id        the widget's public key (required)
 *   data-api-base  / apiBase   where questions are sent; defaults to the server this file came from
 *
 * Once loaded: Paviq.open(), Paviq.close(), Paviq.toggle(), Paviq.reset(), Paviq.destroy(),
 * plus "paviq:ready", "paviq:open" and "paviq:close" events on window.
 *
 * The widget only appears on websites allowed in Paviq Studio → Embed. Everything is drawn
 * inside a Shadow DOM, so the host page's CSS can't change it and its CSS can't leak out.
 */
(function () {
  "use strict";

  if (window.Paviq && window.Paviq.loaded) return; // pasted twice, or a React StrictMode re-run

  var VERSION = "1.0.0";
  var script = document.currentScript || document.querySelector("script[data-paviq-id]");
  var settings = window.PaviqSettings || {};
  var KEY = (script && script.getAttribute("data-paviq-id")) || settings.id || "";
  var API = String(
    settings.apiBase ||
      (script && script.getAttribute("data-api-base")) ||
      (script && script.src ? new URL(script.src, location.href).origin : location.origin)
  ).replace(/\/+$/, "");
  var PREVIEW_TOKEN = settings.previewToken || null; // only the studio preview sets this

  var STORE_KEY = "paviq:" + KEY;
  var HISTORY_MESSAGES = 6;
  var MAX_STORED = 40;
  var IDLE_TIMEOUT_MS = 45000;

  var api = {
    loaded: true,
    version: VERSION,
    open: function () {},
    close: function () {},
    toggle: function () {},
    reset: function () {},
    destroy: function () {},
    isOpen: function () { return false; },
  };
  window.Paviq = api;

  function log(level, message) {
    if (window.console && console[level]) console[level]("[Paviq] " + message);
  }

  if (!KEY) {
    log("warn", "The widget script needs a data-paviq-id attribute. Copy the snippet from Paviq Studio → Embed.");
    return;
  }

  // ---------------------------------------------------------------------------
  // Colour helpers: pick readable text for any accent colour
  // ---------------------------------------------------------------------------
  function hexToRgb(hex) {
    var n = parseInt(String(hex).replace("#", ""), 16);
    if (isNaN(n)) n = 0x00d4b1;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function luminance(rgb) {
    var c = rgb.map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) {
    var x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }

  // ---------------------------------------------------------------------------
  // Safe Markdown: escape everything first, then allow a small set of formatting
  // ---------------------------------------------------------------------------
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function linkify(url) {
    var trail = (url.match(/[.,!?:;]+$/) || [""])[0];
    var href = trail ? url.slice(0, -trail.length) : url;
    return '<a href="' + href + '" target="_blank" rel="noopener noreferrer nofollow">' + href + "</a>" + trail;
  }
  function inline(text) {
    // text is already escaped; leave code spans untouched
    return text
      .split(/(`[^`\n]+`)/)
      .map(function (part, i) {
        if (i % 2) return "<code>" + part.slice(1, -1) + "</code>";
        return part
          .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
          .replace(/(^|[\s(])\*([^*\s][^*\n]*)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>")
          .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer nofollow">$1</a>')
          .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, function (_, lead, url) { return lead + linkify(url); });
      })
      .join("");
  }
  function renderMarkdown(source) {
    var lines = escapeHtml(String(source).replace(/\r\n?/g, "\n")).split("\n");
    var html = "", para = [], list = null, inCode = false, code = [];
    function flushPara() {
      if (para.length) html += "<p>" + para.map(inline).join("<br>") + "</p>";
      para = [];
    }
    function flushList() {
      if (list) {
        html += "<" + list.type + ">" + list.items.map(function (item) { return "<li>" + inline(item) + "</li>"; }).join("") + "</" + list.type + ">";
      }
      list = null;
    }
    lines.forEach(function (line) {
      if (/^\s*```/.test(line)) {
        if (inCode) { html += "<pre><code>" + code.join("\n") + "</code></pre>"; code = []; inCode = false; }
        else { flushPara(); flushList(); inCode = true; }
        return;
      }
      if (inCode) { code.push(line); return; }
      var bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      var numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (bullet || numbered) {
        flushPara();
        var type = bullet ? "ul" : "ol";
        if (!list || list.type !== type) { flushList(); list = { type: type, items: [] }; }
        list.items.push((bullet || numbered)[1]);
        return;
      }
      var heading = line.match(/^\s*#{1,6}\s+(.*)$/);
      if (heading) { flushPara(); flushList(); html += "<p><strong>" + inline(heading[1]) + "</strong></p>"; return; }
      if (!line.trim()) { flushPara(); flushList(); return; }
      if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += " " + line.trim(); return; }
      flushList();
      para.push(line);
    });
    if (inCode) html += "<pre><code>" + code.join("\n") + "</code></pre>"; // still streaming
    flushPara();
    flushList();
    return html;
  }

  // ---------------------------------------------------------------------------
  // Styles (scoped to the shadow root)
  // ---------------------------------------------------------------------------
  var CSS = [
    ":host{all:initial}",
    "*,*::before,*::after{box-sizing:border-box}",
    "[hidden]{display:none!important}",
    ".pv-root{--pv-gap:20px;--pv-bg:#ffffff;--pv-surface:#f2f3f5;--pv-surface-2:#e8eaee;--pv-border:#e4e6ea;--pv-border-strong:#c9cdd4;--pv-text:#15171c;--pv-muted:#5b616d;--pv-danger:#b42318;--pv-danger-soft:#fef1f0;--pv-shadow:0 24px 64px rgba(16,18,24,.22),0 2px 8px rgba(16,18,24,.08);",
    "font-family:ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:14px;line-height:1.5;color:var(--pv-text);-webkit-font-smoothing:antialiased;text-align:left;direction:ltr}",
    ".pv-root[data-theme=dark]{--pv-bg:#111214;--pv-surface:#1b1c1f;--pv-surface-2:#26282c;--pv-border:#2a2c31;--pv-border-strong:#43464d;--pv-text:#f2f3f5;--pv-muted:#a2a7b0;--pv-danger:#ff9a90;--pv-danger-soft:#2b1715;--pv-shadow:0 24px 64px rgba(0,0,0,.6),0 2px 8px rgba(0,0,0,.4)}",
    "@media (prefers-color-scheme:dark){.pv-root[data-theme=auto]{--pv-bg:#111214;--pv-surface:#1b1c1f;--pv-surface-2:#26282c;--pv-border:#2a2c31;--pv-border-strong:#43464d;--pv-text:#f2f3f5;--pv-muted:#a2a7b0;--pv-danger:#ff9a90;--pv-danger-soft:#2b1715;--pv-shadow:0 24px 64px rgba(0,0,0,.6),0 2px 8px rgba(0,0,0,.4)}}",
    "button{font:inherit;color:inherit;margin:0}",
    "button:focus-visible,a:focus-visible,textarea:focus-visible{outline:2px solid var(--pv-focus);outline-offset:2px}",
    ".pv-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",

    /* Launcher bubble */
    ".pv-launcher{position:fixed;right:var(--pv-gap);bottom:var(--pv-gap);z-index:2147483000;display:grid;place-items:center;width:56px;height:56px;padding:0;border:0;border-radius:50%;background:var(--pv-accent);color:var(--pv-on-accent);cursor:pointer;box-shadow:0 0 0 1px rgba(0,0,0,.06),0 8px 24px rgba(16,18,24,.24);transition:transform .2s cubic-bezier(.22,1,.36,1),opacity .2s ease}",
    ".pv-root[data-pos=left] .pv-launcher{right:auto;left:var(--pv-gap)}",
    ".pv-launcher:hover{transform:scale(1.06)}",
    ".pv-launcher:active{transform:scale(.95)}",
    ".pv-launcher:focus-visible{outline-offset:3px}",
    ".pv-launcher svg{grid-area:1/1;width:26px;height:26px;transition:transform .32s cubic-bezier(.22,1,.36,1),opacity .2s ease}",
    ".pv-ico-close{opacity:0;transform:rotate(-90deg) scale(.5)}",
    ".is-open .pv-ico-chat{opacity:0;transform:rotate(90deg) scale(.5)}",
    ".is-open .pv-ico-close{opacity:1;transform:none}",
    ".pv-badge{position:absolute;top:1px;right:1px;width:14px;height:14px;border-radius:50%;background:#e5484d;box-shadow:0 0 0 2px #fff}",

    /* Panel: grows out of the bubble */
    ".pv-panel{position:fixed;right:var(--pv-gap);bottom:calc(var(--pv-gap) + 70px);z-index:2147483000;display:flex;flex-direction:column;width:380px;max-width:calc(100vw - 2 * var(--pv-gap));height:620px;max-height:calc(100vh - 120px);max-height:calc(100dvh - 120px);overflow:hidden;background:var(--pv-bg);color:var(--pv-text);border:1px solid var(--pv-border);border-radius:18px;box-shadow:var(--pv-shadow);",
    "transform-origin:calc(100% - 28px) calc(100% + 42px);transform:scale(.08);opacity:0;visibility:hidden;transition:transform .26s cubic-bezier(.4,0,.6,1),opacity .18s ease .04s,visibility 0s linear .26s}",
    ".pv-root[data-pos=left] .pv-panel{right:auto;left:var(--pv-gap);transform-origin:28px calc(100% + 42px)}",
    ".is-open .pv-panel{transform:none;opacity:1;visibility:visible;transition:transform .42s cubic-bezier(.22,1.2,.36,1),opacity .2s ease,visibility 0s}",

    ".pv-head{display:flex;align-items:center;gap:10px;padding:12px 8px 12px 16px;border-bottom:1px solid var(--pv-border)}",
    ".pv-avatar{display:grid;place-items:center;width:34px;height:34px;flex-shrink:0;border-radius:50%;background:var(--pv-accent);color:var(--pv-on-accent);font-weight:600;font-size:15px}",
    ".pv-head-text{flex:1;min-width:0}",
    ".pv-title{margin:0;font-size:15px;font-weight:600;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
    ".pv-sub{margin:0;font-size:12px;line-height:1.35;color:var(--pv-muted)}",
    ".pv-icon-btn{display:grid;place-items:center;width:38px;height:38px;flex-shrink:0;padding:0;border:0;border-radius:10px;background:transparent;color:var(--pv-muted);cursor:pointer}",
    ".pv-icon-btn:hover{background:var(--pv-surface);color:var(--pv-text)}",
    ".pv-icon-btn svg{width:20px;height:20px}",

    ".pv-log{flex:1;display:flex;flex-direction:column;gap:10px;padding:16px;overflow-y:auto;overscroll-behavior:contain}",
    ".pv-msg{max-width:86%;padding:10px 13px;border-radius:16px;font-size:14px;line-height:1.5;overflow-wrap:anywhere}",
    ".pv-msg-bot{align-self:flex-start;background:var(--pv-surface);border-bottom-left-radius:6px}",
    ".pv-msg-user{align-self:flex-end;background:var(--pv-accent);color:var(--pv-on-accent);border-bottom-right-radius:6px;white-space:pre-wrap}",
    ".pv-msg p{margin:0 0 8px}.pv-msg p:last-child{margin-bottom:0}",
    ".pv-msg ul,.pv-msg ol{margin:0 0 8px;padding-left:20px}.pv-msg ul:last-child,.pv-msg ol:last-child{margin-bottom:0}",
    ".pv-msg li+li{margin-top:2px}",
    ".pv-msg code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;padding:1px 5px;border-radius:5px;background:var(--pv-surface-2)}",
    ".pv-msg pre{margin:0 0 8px;padding:10px;overflow-x:auto;border-radius:8px;background:var(--pv-surface-2)}",
    ".pv-msg pre code{padding:0;background:none}",
    ".pv-msg a{color:inherit;text-decoration:underline;text-underline-offset:2px}",
    ".pv-sources{margin-top:8px;padding-top:8px;border-top:1px solid var(--pv-border-strong);font-size:12px;color:var(--pv-muted)}",
    ".pv-error{align-self:flex-start;max-width:86%;padding:10px 13px;border-radius:16px;border-bottom-left-radius:6px;background:var(--pv-danger-soft);color:var(--pv-danger);font-size:13px}",
    ".pv-retry{display:inline-block;margin-top:6px;padding:4px 10px;border:1px solid currentColor;border-radius:999px;background:transparent;font-size:12px;font-weight:600;cursor:pointer}",
    ".pv-typing{display:flex;gap:4px;align-items:center;padding:14px}",
    ".pv-dot{width:7px;height:7px;border-radius:50%;background:var(--pv-muted);animation:pv-bounce 1.2s infinite ease-in-out}",
    ".pv-dot:nth-child(2){animation-delay:.15s}.pv-dot:nth-child(3){animation-delay:.3s}",
    "@keyframes pv-bounce{0%,60%,100%{transform:translateY(0);opacity:.45}30%{transform:translateY(-4px);opacity:1}}",
    ".pv-chips{display:flex;flex-wrap:wrap;gap:6px}",
    ".pv-chip{padding:7px 12px;border:1px solid var(--pv-border-strong);border-radius:999px;background:var(--pv-bg);font-size:13px;line-height:1.35;text-align:left;cursor:pointer}",
    ".pv-chip:hover{border-color:var(--pv-accent);background:var(--pv-surface)}",

    ".pv-form{display:flex;align-items:flex-end;gap:8px;padding:12px 12px 8px;border-top:1px solid var(--pv-border)}",
    ".pv-input{flex:1;min-width:0;min-height:44px;max-height:132px;margin:0;padding:11px 12px;resize:none;border:1px solid var(--pv-border-strong);border-radius:12px;background:var(--pv-bg);color:var(--pv-text);font:inherit;font-size:14px;line-height:1.45}",
    ".pv-input::placeholder{color:var(--pv-muted);opacity:1}",
    ".pv-input:focus{outline:none;border-color:var(--pv-focus);box-shadow:0 0 0 3px var(--pv-ring)}",
    ".pv-send{display:grid;place-items:center;width:44px;height:44px;flex-shrink:0;padding:0;border:0;border-radius:12px;background:var(--pv-accent);color:var(--pv-on-accent);cursor:pointer}",
    ".pv-send svg{width:20px;height:20px}",
    ".pv-send:disabled{opacity:.45;cursor:not-allowed}",
    ".pv-foot{margin:0;padding:0 12px 10px;font-size:11px;line-height:1.4;text-align:center;color:var(--pv-muted)}",

    /* Phones: the panel takes the whole screen */
    "@media (max-width:480px){",
    ".pv-panel{inset:0;width:100%;max-width:none;height:100%;max-height:none;border:0;border-radius:0;transform-origin:calc(100% - 48px) calc(100% - 48px)}",
    ".pv-root[data-pos=left] .pv-panel{left:0;transform-origin:48px calc(100% - 48px)}",
    ".is-open .pv-launcher{opacity:0;pointer-events:none;transform:scale(.5)}",
    ".pv-head{padding-top:max(12px,env(safe-area-inset-top))}",
    ".pv-input{font-size:16px}", // stops iOS from zooming into the field
    ".pv-foot{padding-bottom:max(10px,env(safe-area-inset-bottom))}",
    "}",

    "@media (prefers-reduced-motion:reduce){",
    ".pv-panel,.is-open .pv-panel{transform:none;transition:opacity .15s ease,visibility 0s linear .15s}",
    ".is-open .pv-panel{transition:opacity .15s ease,visibility 0s}",
    ".pv-launcher,.pv-launcher svg{transition:none}",
    ".pv-launcher:hover,.pv-launcher:active{transform:none}",
    ".pv-dot{animation:none;opacity:.7}",
    "}",
  ].join("");

  var ICONS = {
    chat: '<svg class="pv-ico-chat" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 3C6.48 3 2 6.92 2 11.75c0 2.47 1.17 4.7 3.05 6.29l-.98 3.37a.5.5 0 0 0 .7.59l3.98-1.87c1.03.3 2.12.46 3.25.46 5.52 0 10-3.92 10-8.84S17.52 3 12 3z"/></svg>',
    close: '<svg class="pv-ico-close" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    minimize: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    reset: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.5M20 4v4.5h-4.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  // ---------------------------------------------------------------------------
  // Network
  // ---------------------------------------------------------------------------
  function endpoint(path) {
    return API + "/api/public/v1/widgets/" + encodeURIComponent(KEY) + path;
  }
  function authHeaders(extra) {
    var headers = extra || {};
    if (PREVIEW_TOKEN) headers.Authorization = "Bearer " + PREVIEW_TOKEN;
    return headers;
  }
  function readError(res) {
    return res
      .json()
      .catch(function () { return {}; })
      .then(function (body) {
        var detail = body && body.detail;
        if (detail && typeof detail === "object" && !Array.isArray(detail)) return { code: detail.code, message: detail.message };
        return { code: "http_" + res.status, message: typeof detail === "string" ? detail : "" };
      });
  }

  var LOAD_MESSAGES = {
    origin_not_allowed: function () {
      return "This website (" + location.origin + ") isn't on the allowed list for widget " + KEY +
        ". Add it in Paviq Studio → Embed → Allowed websites, then reload.";
    },
    origin_required: function () {
      return "The widget only runs on pages served from a web address (http or https), not from a file. " +
        "Open the page through a local server, for example http://localhost:3000, and allow that address in Paviq Studio.";
    },
    widget_paused: function () { return "This widget is paused in Paviq Studio → Embed."; },
    unknown_widget: function () { return "No widget has the key " + KEY + ". Copy the snippet again from Paviq Studio → Embed."; },
    preview_expired: function () { return "Your Paviq Studio session has expired. Sign in again to preview."; },
  };

  // ---------------------------------------------------------------------------
  // Widget
  // ---------------------------------------------------------------------------
  function start() {
    fetch(endpoint("/config"), { headers: authHeaders(), credentials: "omit" })
      .then(function (res) {
        if (res.ok) return res.json();
        return readError(res).then(function (err) {
          var message = LOAD_MESSAGES[err.code];
          log(err.code === "widget_paused" ? "info" : "warn", message ? message() : "Couldn't load the widget (" + res.status + "). " + (err.message || ""));
          return null;
        });
      })
      .then(function (config) { if (config) mount(config); })
      .catch(function () {
        log("warn", "Couldn't reach Paviq at " + API + ". Check your connection, or allow this address in your site's Content-Security-Policy (script-src and connect-src).");
      });
  }

  function mount(config) {
    var state = { open: false, busy: false, unread: false, messages: [], controller: null };
    var stored = null;
    try { stored = JSON.parse(sessionStorage.getItem(STORE_KEY) || "null"); } catch (e) { stored = null; }
    if (stored && Array.isArray(stored.messages)) state.messages = stored.messages.slice(-MAX_STORED);

    var isDark = config.theme === "dark" ||
      (config.theme === "auto" && window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
    var accent = hexToRgb(config.accent_color);
    var bg = isDark ? [17, 18, 20] : [255, 255, 255];
    var text = isDark ? [242, 243, 245] : [21, 23, 28];
    var onAccent = contrast(accent, [255, 255, 255]) >= contrast(accent, [11, 12, 14]) ? "#ffffff" : "#0b0c0e";
    var focus = contrast(accent, bg) >= 3 ? config.accent_color : "rgb(" + text.join(",") + ")";

    var host = document.createElement("paviq-widget");
    host.style.setProperty("all", "initial", "important");
    var shadow = host.attachShadow({ mode: "open" });
    try {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS); // works under strict Content-Security-Policy
      shadow.adoptedStyleSheets = [sheet];
    } catch (e) {
      var style = document.createElement("style");
      style.textContent = CSS;
      shadow.appendChild(style);
    }

    var root = document.createElement("div");
    root.className = "pv-root";
    root.setAttribute("data-theme", config.theme || "light");
    root.setAttribute("data-pos", config.position === "left" ? "left" : "right");
    root.style.setProperty("--pv-accent", config.accent_color);
    root.style.setProperty("--pv-on-accent", onAccent);
    root.style.setProperty("--pv-focus", focus);
    root.style.setProperty("--pv-ring", "rgba(" + accent.join(",") + ",.28)");

    var title = config.title || "Assistant";
    root.innerHTML =
      '<div class="pv-panel" id="pv-panel" role="dialog" aria-modal="false" aria-labelledby="pv-title">' +
        '<div class="pv-head">' +
          '<div class="pv-avatar" aria-hidden="true"></div>' +
          '<div class="pv-head-text"><h2 class="pv-title" id="pv-title"></h2><p class="pv-sub"></p></div>' +
          '<button type="button" class="pv-icon-btn" data-action="reset" aria-label="Start a new conversation" title="New conversation">' + ICONS.reset + "</button>" +
          '<button type="button" class="pv-icon-btn" data-action="close" aria-label="Close chat" title="Close">' + ICONS.minimize + "</button>" +
        "</div>" +
        '<div class="pv-log" role="log" aria-live="polite" aria-label="Conversation"></div>' +
        '<p class="pv-sr" role="status" data-status></p>' +
        '<form class="pv-form" novalidate>' +
          '<label class="pv-sr" for="pv-input">Your question</label>' +
          '<textarea class="pv-input" id="pv-input" rows="1" maxlength="1000" placeholder="Ask a question…" autocomplete="off"></textarea>' +
          '<button type="submit" class="pv-send" aria-label="Send">' + ICONS.send + "</button>" +
        "</form>" +
        '<p class="pv-foot">AI answers can be wrong · Powered by Paviq</p>' +
      "</div>" +
      '<button type="button" class="pv-launcher" aria-controls="pv-panel" aria-expanded="false" aria-label="Open chat">' +
        ICONS.chat + ICONS.close + '<span class="pv-badge" hidden></span>' +
      "</button>";
    shadow.appendChild(root);

    var panel = root.querySelector(".pv-panel");
    var logEl = root.querySelector(".pv-log");
    var statusEl = root.querySelector("[data-status]");
    var form = root.querySelector(".pv-form");
    var input = root.querySelector(".pv-input");
    var sendBtn = root.querySelector(".pv-send");
    var launcher = root.querySelector(".pv-launcher");
    var badge = root.querySelector(".pv-badge");
    root.querySelector(".pv-avatar").textContent = title.trim().charAt(0).toUpperCase() || "A";
    root.querySelector(".pv-title").textContent = title;
    root.querySelector(".pv-sub").textContent = config.preview ? "AI assistant · Preview" : "AI assistant";

    // ---- rendering ----------------------------------------------------------
    function nearBottom() { return logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 80; }
    function scrollToBottom() { logEl.scrollTop = logEl.scrollHeight; }

    function botBubble() {
      var el = document.createElement("div");
      el.className = "pv-msg pv-msg-bot";
      logEl.appendChild(el);
      return el;
    }
    function setBotContent(el, content, sources) {
      var stick = nearBottom();
      el.innerHTML = renderMarkdown(content);
      if (sources && sources.length) {
        var src = document.createElement("div");
        src.className = "pv-sources";
        src.textContent = (sources.length === 1 ? "Source: " : "Sources: ") + sources.join(", ");
        el.appendChild(src);
      }
      if (stick) scrollToBottom();
    }
    function addUser(content) {
      var el = document.createElement("div");
      el.className = "pv-msg pv-msg-user";
      el.textContent = content;
      logEl.appendChild(el);
      scrollToBottom();
      return el;
    }
    function addMessage(msg) {
      if (msg.role === "user") return addUser(msg.content);
      var el = botBubble();
      setBotContent(el, msg.content, msg.sources);
      return el;
    }
    function renderChips() {
      var suggestions = (config.suggestions || []).filter(Boolean);
      if (!suggestions.length || state.messages.some(function (m) { return m.role === "user"; })) return;
      var wrap = document.createElement("div");
      wrap.className = "pv-chips";
      suggestions.forEach(function (q) {
        var chip = document.createElement("button");
        chip.type = "button";
        chip.className = "pv-chip";
        chip.textContent = q;
        chip.addEventListener("click", function () { send(q); });
        wrap.appendChild(chip);
      });
      logEl.appendChild(wrap);
    }
    function renderAll() {
      logEl.textContent = "";
      if (config.greeting) setBotContent(botBubble(), config.greeting);
      renderChips();
      state.messages.forEach(addMessage);
      scrollToBottom();
    }
    function save() {
      try {
        sessionStorage.setItem(STORE_KEY, JSON.stringify({ open: state.open, messages: state.messages.slice(-MAX_STORED) }));
      } catch (e) { /* storage blocked: the chat still works, it just won't survive a reload */ }
    }

    // ---- open / close ---------------------------------------------------------
    var coarse = window.matchMedia && matchMedia("(pointer: coarse)").matches;
    function setUnread(on) {
      state.unread = on;
      badge.hidden = !on;
      if (!state.open) launcher.setAttribute("aria-label", on ? "Open chat (new reply)" : "Open chat");
    }
    function setOpen(open, moveFocus) {
      if (state.open === open) return;
      var focusWasInside = shadow.activeElement && panel.contains(shadow.activeElement);
      state.open = open;
      root.classList.toggle("is-open", open);
      launcher.setAttribute("aria-expanded", String(open));
      launcher.setAttribute("aria-label", open ? "Close chat" : "Open chat");
      if (open) {
        setUnread(false);
        scrollToBottom();
        if (moveFocus !== false) {
          requestAnimationFrame(function () {
            (coarse ? root.querySelector('[data-action="close"]') : input).focus({ preventScroll: true });
          });
        }
      } else if (moveFocus !== false && focusWasInside) {
        launcher.focus({ preventScroll: true });
      }
      save();
      window.dispatchEvent(new CustomEvent(open ? "paviq:open" : "paviq:close"));
    }

    // ---- sending --------------------------------------------------------------
    function setBusy(busy) {
      state.busy = busy;
      sendBtn.disabled = busy;
      logEl.setAttribute("aria-busy", String(busy));
      statusEl.textContent = busy ? "Assistant is typing…" : "";
    }
    function showTyping() {
      var el = document.createElement("div");
      el.className = "pv-msg pv-msg-bot pv-typing";
      el.setAttribute("aria-hidden", "true");
      el.innerHTML = '<span class="pv-dot"></span><span class="pv-dot"></span><span class="pv-dot"></span>';
      logEl.appendChild(el);
      scrollToBottom();
      return el;
    }
    function friendlyError(err) {
      if (err.status === 429) return "You're sending messages quickly. Please wait a few seconds and try again.";
      if (err.status === 403) return "This chat isn't available on this site right now.";
      if (err.status === 401) return "Your preview session expired. Sign in to Paviq Studio again.";
      if (err.name === "AbortError") return "The answer took too long. Please try again.";
      if (err.fromStream && err.message) return err.message;
      return "Something went wrong. Check your connection and try again.";
    }
    function showError(err, retryText) {
      var box = document.createElement("div");
      box.className = "pv-error";
      box.setAttribute("role", "alert");
      box.textContent = friendlyError(err);
      if (retryText && err.status !== 403 && err.status !== 401) {
        var retry = document.createElement("button");
        retry.type = "button";
        retry.className = "pv-retry";
        retry.textContent = "Try again";
        retry.addEventListener("click", function () {
          box.remove();
          send(retryText, true);
        });
        box.appendChild(document.createElement("br"));
        box.appendChild(retry);
      }
      logEl.appendChild(box);
      scrollToBottom();
    }

    function send(raw, isRetry) {
      var question = String(raw || "").trim();
      if (!question || state.busy) return;
      var chips = logEl.querySelector(".pv-chips");
      if (chips) chips.remove();
      if (!isRetry) {
        state.messages.push({ role: "user", content: question });
        addUser(question);
        save();
      }
      var history = state.messages
        .slice(0, -1)
        .slice(-HISTORY_MESSAGES)
        .map(function (m) { return { role: m.role, content: String(m.content).slice(0, 1500) }; });

      setBusy(true);
      var typing = showTyping();
      var controller = new AbortController();
      state.controller = controller;
      var idle;
      function armIdle() {
        clearTimeout(idle);
        idle = setTimeout(function () { controller.abort(); }, IDLE_TIMEOUT_MS);
      }
      armIdle();

      var answer = "", sources = [], bubble = null, failure = null, frame = 0;
      function paint() {
        frame = 0;
        if (bubble) setBotContent(bubble, answer);
      }
      function onDelta(delta) {
        if (!bubble) { typing.remove(); bubble = botBubble(); }
        answer += delta;
        if (!frame) frame = requestAnimationFrame(paint);
      }

      fetch(endpoint("/chat"), {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ message: question, history: history }),
        credentials: "omit",
        signal: controller.signal,
      })
        .then(function (res) {
          if (!res.ok) {
            return readError(res).then(function (err) {
              var e = new Error(err.message || "Request failed");
              e.status = res.status;
              throw e;
            });
          }
          var reader = res.body.getReader();
          var decoder = new TextDecoder();
          var buffer = "";
          function pump() {
            return reader.read().then(function (chunk) {
              if (chunk.done) return;
              armIdle();
              buffer += decoder.decode(chunk.value, { stream: true });
              var events = buffer.split("\n\n");
              buffer = events.pop() || "";
              for (var i = 0; i < events.length; i++) {
                var line = events[i].trim();
                if (line.indexOf("data:") !== 0) continue;
                var payload = line.slice(5).trim();
                if (payload === "[DONE]") return;
                var data;
                try { data = JSON.parse(payload); } catch (e) { continue; }
                if (data.error) { failure = new Error(data.error); failure.fromStream = true; }
                else if (data.delta) onDelta(data.delta);
                else if (data.done) sources = (data.sources || []).map(function (s) { return s.title; }).filter(Boolean);
              }
              return pump();
            });
          }
          return pump();
        })
        .catch(function (err) { failure = err; })
        .then(function () {
          clearTimeout(idle);
          // A paint still queued from the last delta would redraw the bubble without its sources
          if (frame) cancelAnimationFrame(frame);
          frame = 0;
          typing.remove();
          if (state.controller !== controller) return; // the conversation was reset meanwhile
          state.controller = null;
          setBusy(false);
          if (answer) {
            if (!bubble) bubble = botBubble();
            setBotContent(bubble, answer, sources);
            state.messages.push({ role: "assistant", content: answer, sources: sources });
          }
          if (failure || !answer) showError(failure || new Error(""), answer ? null : question);
          if (!state.open) setUnread(true);
          save();
        });
    }

    function reset() {
      if (state.controller) state.controller.abort();
      state.controller = null;
      setBusy(false);
      state.messages = [];
      save();
      renderAll();
      input.value = "";
      autosize();
      input.focus({ preventScroll: true });
    }

    function destroy() {
      if (state.controller) state.controller.abort();
      host.remove();
      window.Paviq = undefined;
    }

    // ---- events ---------------------------------------------------------------
    function autosize() {
      input.style.height = "auto";
      input.style.height = Math.min(input.scrollHeight, 132) + "px";
    }
    launcher.addEventListener("click", function () { setOpen(!state.open); });
    root.querySelector('[data-action="close"]').addEventListener("click", function () { setOpen(false); });
    root.querySelector('[data-action="reset"]').addEventListener("click", reset);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var value = input.value;
      if (!value.trim() || state.busy) return;
      input.value = "";
      autosize();
      send(value);
    });
    input.addEventListener("input", autosize);
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event("submit", { cancelable: true }));
      }
    });
    root.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.open) {
        e.stopPropagation();
        setOpen(false);
        launcher.focus({ preventScroll: true });
      }
    });

    document.body.appendChild(host);
    renderAll();
    // Keep the chat open across page loads on larger screens; on phones it would cover the page
    if (stored && stored.open && window.innerWidth > 480) setOpen(true, false);

    api.open = function () { setOpen(true); };
    api.close = function () { setOpen(false); };
    api.toggle = function () { setOpen(!state.open); };
    api.reset = reset;
    api.destroy = destroy;
    api.isOpen = function () { return state.open; };
    window.dispatchEvent(new CustomEvent("paviq:ready"));
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
