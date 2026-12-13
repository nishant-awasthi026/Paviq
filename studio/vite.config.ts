import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import { buildAgentPrompt, PROMPT_ORIGIN } from "./src/lib/agent-prompt.ts";

// The Paviq API server serves the build: /app returns frontend/studio/index.html, /docs returns
// frontend/studio/docs.html, and /static serves everything in frontend/, so the build lands in
// frontend/studio/.
// `npm run dev` proxies the API to a local server (PAVIQ_API, default http://127.0.0.1:8000).
const api = process.env.PAVIQ_API || "http://127.0.0.1:8000";

// The landing page's "Copy prompt" button reads this file and swaps PROMPT_ORIGIN for its own
// address, so the prompt has one source: src/lib/agent-prompt.ts.
function aiPromptFile(): Plugin {
  return {
    name: "paviq-ai-prompt",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "ai-prompt.md", source: buildAgentPrompt({ params: null, origin: PROMPT_ORIGIN }) + "\n" });
    },
  };
}

export default defineConfig({
  base: "/static/studio/",
  plugins: [react(), tailwindcss(), aiPromptFile()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  build: {
    outDir: "../frontend/studio",
    emptyOutDir: true,
    assetsDir: "assets",
    // Two pages share one bundle of components: the studio (/app) and the docs (/docs)
    rollupOptions: { input: { studio: path.resolve(__dirname, "index.html"), docs: path.resolve(__dirname, "docs.html") } },
  },
  server: {
    proxy: {
      "/api": api,
      "/health": api,
      "/static/widget.js": api,
      "/static/widget-preview.html": api,
      "/static/tutorial": api,
      "/static/vendor": api,
      "/static/tutorial3d.js": api,
      "/static/logo-mark.png": api,
    },
  },
});
