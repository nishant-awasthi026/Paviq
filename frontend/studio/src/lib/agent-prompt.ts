// The prompt a site builder pastes into an AI coding tool (Claude Code, Cursor, Codex…) so it
// knows what Paviq is and installs the widget correctly. Used by the Embed screen (with the
// widget's own key, platform and allowed websites) and the docs page.
//
// Every sentence here must stay true of frontend/public/widget.js and the public API. The build also
// writes the generic version to ai-prompt.md in the build (see vite.config.ts) for the landing
// page's copy button, with PROMPT_ORIGIN standing in for the server's address.
//
// Relative imports with extensions: vite.config.ts loads this file under Node rules, without the @ alias.
import { scriptTag, type SnippetParams, type SnippetPlatform } from "./snippets.ts"

export const PLACEHOLDER_KEY = "pvq_live_YOUR_WIDGET_KEY"
/** Replaced with the page's own origin by whoever serves the generic prompt */
export const PROMPT_ORIGIN = "https://paviq-server.invalid"

type PromptOptions = {
  /** The widget's snippet values; null writes a placeholder key and asks the developer for it */
  params: SnippetParams | null
  /** Where widget.js is served from when params is null (the docs use their own origin) */
  origin: string
  /** The platform picked in Embed; omitted lists every platform */
  platform?: SnippetPlatform
  /** The widget's allowed websites; omitted says nothing about the current list */
  allowedDomains?: string[]
  paused?: boolean
}

const PLATFORM_HINTS = [
  "Plain HTML or a static site generator: just before </body>, in the shared footer or layout template if there is one.",
  "React (Vite or Create React App): index.html, just before </body>.",
  'Next.js App Router: <Script> from next/script in app/layout.tsx, with strategy="afterInteractive". Pages Router: pages/_app.tsx.',
  'Nuxt: app.head.script in nuxt.config.ts, as { src, "data-paviq-id": KEY, defer: true }.',
  "Vue (Vite), Angular or SvelteKit: index.html, src/index.html or src/app.html, just before </body>.",
  "WordPress: a header-and-footer plugin's footer box, or the theme's footer.php before </body>.",
  "Shopify: layout/theme.liquid, just above </body>.",
  "Wix, Squarespace or Webflow: the site's custom code setting for the end of the body (footer code).",
  "Google Tag Manager: a Custom HTML tag on All Pages that sets window.PaviqSettings = { id: KEY } and then loads widget.js.",
]

export function buildAgentPrompt({ params, origin, platform, allowedDomains, paused }: PromptOptions): string {
  const p: SnippetParams = params ?? { key: PLACEHOLDER_KEY, src: `${origin}/static/widget.js`, api: null }
  const scriptOrigin = new URL(p.src, origin).origin
  const out: string[] = []
  const push = (...lines: string[]) => out.push(...lines)

  push(
    "# Add the Paviq chat widget to this website",
    "",
    "## What Paviq is",
    "Paviq is a chat assistant for websites. Its owner uploads documents (policies, FAQs, price lists, manuals) in Paviq Studio, and the widget answers visitors' questions from those documents only, and can show the passages each answer came from. When the documents don't cover a question, it's instructed to say so instead of guessing.",
    "",
    "The widget is one script tag. It draws its own chat button and chat window inside a Shadow DOM, so this site's CSS can't change it and its CSS can't leak into the site. The documents, the answers and the widget's appearance are managed in Paviq Studio, not in this codebase.",
    "",
    "## Your task",
    "1. Work out how this project renders its pages: plain HTML, a shared layout or footer template, a framework's root layout, or a CMS theme.",
    "2. Add the widget once, so it loads on every page:",
    "",
    "```html",
    scriptTag(p),
    "```",
    ""
  )

  if (platform) {
    push(`This site is built with ${platform.label}. ${platform.where}`, "", "```" + platform.lang, platform.code(p), "```", "")
  } else {
    push("Where it goes, by platform:", ...PLATFORM_HINTS.map((h) => `- ${h}`), "")
  }

  push(
    "3. Keep it to one tag per page, and load widget.js from the URL above rather than copying it into the project or bundling it.",
    `4. If the site sends a Content-Security-Policy (an HTTP header or a <meta http-equiv> tag), add ${scriptOrigin} to script-src and connect-src.`,
    "",
    "## Facts to rely on",
    "- data-paviq-id is a public key and is safe in client code. It only works on the websites on the widget's allowed list (Paviq Studio → Embed → Allowed websites). Requests from any other website are refused, so a copied tag doesn't work elsewhere."
  )

  if (allowedDomains) {
    push(
      allowedDomains.length
        ? `- The allowed list currently has: ${allowedDomains.join(", ")}.`
        : "- The allowed list is empty: the widget won't appear on any website until one is added."
    )
  }
  if (paused) push("- The widget is paused in Paviq Studio, so it won't appear until its owner turns it back on.")

  push(
    "- Allowed-list entries are host names: example.com also covers www.example.com, *.example.com covers every subdomain, and localhost:3000 allows a local dev server on that port. You can't add an entry from the code: if this site's address isn't covered, tell me exactly which entry to add.",
    "- Pages opened straight from a file (file://) can't load the widget. Test through a local server.",
    "- The title, greeting, colour, corner (left or right), light or dark theme and suggested questions are set in Paviq Studio. Don't restyle the widget with CSS.",
    "- Optional JavaScript API, once the script has loaded: Paviq.open(), Paviq.close(), Paviq.toggle(), Paviq.reset() and Paviq.destroy(), plus the window events paviq:ready, paviq:open and paviq:close. Use them only if the site wants its own \"Chat with us\" button."
  )
  if (!params) {
    push(`- This prompt has a placeholder key (${PLACEHOLDER_KEY}). Ask me for the real one: it starts with pvq_live_ and is shown in Paviq Studio → Embed.`)
  }

  push(
    "",
    "## Check your work",
    "Run the site and open a page from an allowed address: a round chat button appears in a bottom corner. If it doesn't, read the browser console. The widget logs a message starting with [Paviq] that says why, for example that the address isn't on the allowed list.",
    "",
    `Paviq docs: ${origin}/docs`
  )
  return out.join("\n")
}

