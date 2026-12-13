// One map of the docs: the sidebar, the "On this page" rail and search all read it, and every
// id here is an element id in sections.tsx.
export type DocSub = { id: string; title: string; keywords?: string }
export type DocItem = { id: string; title: string; keywords?: string; subs: DocSub[] }
export type DocGroup = { group: string; items: DocItem[] }

export const NAV: DocGroup[] = [
  {
    group: "Get started",
    items: [
      {
        id: "introduction",
        title: "Introduction",
        keywords: "what is paviq overview",
        subs: [
          { id: "how-answers-work", title: "How an answer is made", keywords: "rag retrieval sources citations" },
          { id: "the-three-steps", title: "The three steps" },
        ],
      },
      {
        id: "quickstart",
        title: "Quickstart",
        keywords: "getting started setup first",
        subs: [
          { id: "qs-upload", title: "Upload a document" },
          { id: "qs-test", title: "Test it in the Playground" },
          { id: "qs-embed", title: "Allow your website and paste the tag" },
        ],
      },
      {
        id: "ai-prompt",
        title: "Prompt for AI coding tools",
        keywords: "claude code cursor codex copilot llm agent vibe",
        subs: [{ id: "ai-prompt-text", title: "What the prompt says" }],
      },
    ],
  },
  {
    group: "Build",
    items: [
      {
        id: "knowledge-base",
        title: "Knowledge base",
        keywords: "documents upload files pdf docx folders tags passages chunks",
        subs: [
          { id: "kb-files", title: "File types", keywords: "pdf word excel powerpoint markdown text" },
          { id: "kb-folders", title: "Folders and tags" },
          { id: "kb-paste", title: "Paste text" },
          { id: "kb-passages", title: "Passages and reindexing", keywords: "chunks reindex" },
        ],
      },
      {
        id: "configuration",
        title: "Configuration",
        keywords: "settings system prompt retrieval chunking models temperature",
        subs: [
          { id: "cfg-prompt", title: "System prompt", keywords: "tone role name instructions auto custom" },
          { id: "cfg-retrieval", title: "Retrieval", keywords: "top-k top-p threshold candidates" },
          { id: "cfg-advanced", title: "Advanced: chunking and models", keywords: "embedding language model groq temperature tokens" },
        ],
      },
      {
        id: "playground",
        title: "Playground",
        keywords: "test chat ask sources composition",
        subs: [
          { id: "pg-sources", title: "Sources and relevance" },
          { id: "pg-gaps", title: "Knowledge gaps", keywords: "unanswered missing" },
        ],
      },
    ],
  },
  {
    group: "Ship",
    items: [
      {
        id: "embed",
        title: "Embed and allowed websites",
        keywords: "security domains origin allowlist copied script scraped",
        subs: [
          { id: "embed-allowed", title: "Allowed websites", keywords: "domain wildcard subdomain localhost" },
          { id: "embed-why", title: "Why a copied tag doesn't work", keywords: "origin header security" },
          { id: "embed-refused", title: "Refused websites" },
          { id: "embed-controls", title: "Status, scope and key", keywords: "pause folder rotate replace key" },
          { id: "embed-appearance", title: "Appearance", keywords: "title greeting colour theme position suggestions" },
        ],
      },
      {
        id: "install",
        title: "Install by platform",
        keywords: "wordpress shopify react next nuxt vue angular svelte wix squarespace webflow gtm html",
        subs: [
          { id: "install-snippets", title: "Snippets" },
          { id: "install-csp", title: "Content-Security-Policy", keywords: "csp script-src connect-src" },
          { id: "install-local", title: "Testing on your computer", keywords: "localhost file" },
        ],
      },
      {
        id: "widget",
        title: "Widget reference",
        keywords: "javascript api attributes events open close shadow dom",
        subs: [
          { id: "widget-options", title: "Options", keywords: "data-paviq-id data-api-base PaviqSettings" },
          { id: "widget-api", title: "JavaScript API", keywords: "Paviq.open toggle reset destroy" },
          { id: "widget-events", title: "Events", keywords: "paviq:ready paviq:open paviq:close" },
          { id: "widget-behaviour", title: "How it behaves", keywords: "session storage shadow dom ratings" },
        ],
      },
    ],
  },
  {
    group: "Measure",
    items: [
      {
        id: "metrics",
        title: "Metrics",
        keywords: "analytics conversations heatmap gaps tokens pages",
        subs: [
          { id: "metrics-what", title: "What it shows" },
          { id: "metrics-privacy", title: "What is kept, and for how long", keywords: "retention 90 days privacy" },
        ],
      },
    ],
  },
  {
    group: "Reference",
    items: [
      {
        id: "api",
        title: "REST API",
        keywords: "endpoints http bearer token routes",
        subs: [
          { id: "api-auth", title: "Signing in", keywords: "bearer token login jwt" },
          { id: "api-endpoints", title: "Endpoints" },
          { id: "api-errors", title: "Errors", keywords: "codes detail 403 404 429" },
        ],
      },
      {
        id: "limits",
        title: "Limits and data",
        keywords: "rate limit quotas size retention",
        subs: [],
      },
      {
        id: "troubleshooting",
        title: "Troubleshooting",
        keywords: "faq problems widget not showing errors",
        subs: [],
      },
    ],
  },
]

export const SECTIONS = NAV.flatMap((g) => g.items)
