// Install snippets for the widget, shared by the studio's Embed screen and the docs page.
// Every platform loads the same widget.js; only where the tag goes changes.
import type { Widget } from "./types.ts" // relative: vite.config.ts loads this file through agent-prompt.ts

export type SnippetParams = { key: string; src: string; api: string | null }

export function scriptTag({ key, src, api }: SnippetParams) {
  return `<script src="${src}" data-paviq-id="${key}"${api ? ` data-api-base="${api}"` : ""} defer></script>`
}

export type SnippetPlatform = { id: string; label: string; lang: string; file?: string; where: string; code: (p: SnippetParams) => string }

export const SNIPPET_PLATFORMS: SnippetPlatform[] = [
  {
    id: "html",
    label: "HTML",
    lang: "html",
    where: "Paste just before </body> on every page, or once in a shared footer or layout template.",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "wordpress",
    label: "WordPress",
    lang: "html",
    where:
      "Install a header and footer plugin (for example WPCode) and paste this into its footer box. Or add it to your theme's footer.php just before </body>; a plugin survives theme updates.",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "shopify",
    label: "Shopify",
    lang: "html",
    file: "layout/theme.liquid",
    where: "Online Store → Themes → ⋯ → Edit code → layout/theme.liquid. Paste just above </body>, then save.",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "builders",
    label: "Wix · Squarespace · Webflow",
    lang: "html",
    where:
      "Wix: Settings → Custom code, placed in Body – end on all pages. Squarespace: Settings → Advanced → Code injection → Footer. Webflow: Site settings → Custom code → Footer code, then publish. Most builders allow custom code only on paid plans.",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "react",
    label: "React",
    lang: "jsx",
    file: "PaviqWidget.jsx",
    where: "Simplest: paste the HTML tag into index.html before </body>. Or render this component once near the root of your app, for example in App.jsx.",
    code: (p) =>
      [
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
    lang: "tsx",
    file: "app/layout.tsx",
    where: "Add the Script tag to app/layout.tsx so the widget loads on every page.",
    code: (p) =>
      [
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
    lang: "tsx",
    file: "pages/_app.tsx",
    where: "Add the Script tag to pages/_app.tsx so the widget loads on every page.",
    code: (p) =>
      [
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
    lang: "html",
    where: "Paste into your root HTML file, just before </body>: index.html (Vue with Vite), src/index.html (Angular) or src/app.html (SvelteKit).",
    code: (p) => `<!-- Paviq chat widget -->\n${scriptTag(p)}`,
  },
  {
    id: "nuxt",
    label: "Nuxt",
    lang: "ts",
    file: "nuxt.config.ts",
    where: "Add this to nuxt.config.ts. The widget then loads on every page.",
    code: (p) =>
      [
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
    lang: "html",
    where: "Tags → New → Custom HTML. Paste this, choose the All Pages trigger, save, then submit and publish the container.",
    code: (p) =>
      [
        "<script>",
        `  window.PaviqSettings = { id: "${p.key}"${p.api ? `, apiBase: "${p.api}"` : ""} };`,
        "</script>",
        `<script src="${p.src}" defer></script>`,
      ].join("\n"),
  },
]

/** pageUrl resolves a relative script_url: pass location.href (this file also loads under Node, without DOM types) */
export function snippetParams(w: Widget, pageUrl: string): SnippetParams {
  const scriptOrigin = new URL(w.script_url, pageUrl).origin
  // Snippets only name the API when it isn't the server that serves widget.js
  return { key: w.public_key, src: w.script_url, api: scriptOrigin === w.api_base ? null : w.api_base }
}
