// Docs content, second half: putting the widget on a website, the widget's own reference,
// Metrics and the reference pages. Every statement is checked against the code it describes.
import { useMemo, useState } from "react"
import { type ColumnDef, useTable } from "@tanstack/react-table"
import { BanIcon, CheckIcon, SearchIcon } from "lucide-react"

import { Badge } from "@/components/reui/badge"
import { DataGrid, DataGridContainer, dataGridFeatures, type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { SNIPPET_PLATFORMS } from "@/lib/snippets"
import { cn } from "@/lib/utils"
import { useDocs } from "@/docs/context"
import { A, C, DocSection, H3, List, Note, P, Snippet, SpecTable, UI, useNarrow } from "@/docs/parts"

/* -------------------------------------------------------------------------- */
/* Embed and allowed websites                                                  */

type Match = { entry: string; matches: string; not: string }
const MATCHES: Match[] = [
  { entry: "acme.com", matches: "acme.com and www.acme.com, on any port", not: "shop.acme.com" },
  { entry: "www.acme.com", matches: "The same two: www.acme.com and acme.com", not: "shop.acme.com" },
  { entry: "*.acme.com", matches: "acme.com and every subdomain: shop.acme.com, eu.shop.acme.com", not: "acme.co, notacme.com" },
  { entry: "localhost:3000", matches: "Only port 3000 on your own computer, for local testing", not: "localhost:5173" },
]

export function Embed() {
  return (
    <DocSection
      id="embed"
      title="Embed and allowed websites"
      lead="The widget only appears on websites you allow. If someone copies your script tag from your page source, it won't load on their site."
    >
      <H3 id="embed-allowed">Allowed websites</H3>
      <P>
        Add each website in <UI>Embed → Allowed websites</UI> as it appears in the browser's address bar, without <C>https://</C>. You can allow up to 20.
      </P>
      <SpecTable
        rows={MATCHES}
        label="How allowed-website entries match"
        columns={[
          { key: "entry", header: "You add", mono: true, width: 150 },
          {
            key: "matches",
            header: "Works on",
            render: (r) => (
              <span className="flex gap-2">
                <CheckIcon aria-hidden="true" className="mt-1 size-3.5 flex-none text-ink" />
                {r.matches}
              </span>
            ),
          },
          {
            key: "not",
            header: "Not on",
            width: 190,
            render: (r) => (
              <span className="flex gap-2 font-mono text-[13px]">
                <BanIcon aria-hidden="true" className="mt-1 size-3.5 flex-none text-sub" />
                {r.not}
              </span>
            ),
          },
        ]}
      />
      <P>
        A wildcard goes only at the start and works with domain names, not with <C>localhost</C> or IP addresses.
      </P>

      <H3 id="embed-why">Why a copied tag doesn't work</H3>
      <P>
        Every request the widget makes carries the address of the page it runs on. Browsers set that address themselves and page scripts can't change it, so Paviq refuses
        requests from any website that isn't on your list, even with your exact tag. The key in the tag is public on purpose: it names your widget, it doesn't unlock it.
      </P>
      <figure className="grid max-w-[880px] gap-px overflow-hidden rounded-lg border border-hairline bg-hairline sm:grid-cols-2" aria-label="The same tag on two websites">
        {[
          { host: "acme.com", allowed: true, text: "On your allowed list: the widget loads and answers." },
          { host: "copycat.example", allowed: false, text: "Same tag, not on the list: every request is refused." },
        ].map((s) => (
          <div key={s.host} className="flex min-w-0 flex-col gap-3 bg-rail p-5">
            <span className="font-mono text-[13px] text-sub">{s.host}</span>
            <code className="block truncate font-mono text-[12.5px] text-[#c9cad0]">{'<script src="…/widget.js" data-paviq-id="pvq_live_…">'}</code>
            <span className={cn("inline-flex items-center gap-1.5 text-[14px] font-medium", s.allowed ? "text-ink" : "text-[#c9cad0]")}>
              {s.allowed ? <CheckIcon aria-hidden="true" className="size-4" /> : <BanIcon aria-hidden="true" className="size-4" />}
              {s.allowed ? "Loads" : "Refused"}
            </span>
            <span className="text-[13.5px] leading-[1.5] text-[#c9cad0]">{s.text}</span>
          </div>
        ))}
      </figure>
      <Note kind="important">
        A program outside a browser can fake the page address. That's why public requests are also rate limited, and why a widget only ever answers from the folder you
        chose in <UI>Answers from</UI>. Keep anything private out of that folder.
      </Note>

      <H3 id="embed-refused">Refused websites</H3>
      <P>
        <UI>Recently refused</UI> lists the last five addresses that tried to load your widget and were turned away, with an <UI>Allow</UI> button that adds exactly that
        address: handy for a new subdomain or your dev server. A page opened straight from a file shows up here too, with a note on how to serve it instead.
      </P>

      <H3 id="embed-controls">Status, scope and key</H3>
      <List>
        <li>
          <UI>Widget on</UI> turns the widget on or off on every allowed website at once, without saving. While it's off, visitors don't see it; you can still preview it.
        </li>
        <li>
          <UI>Answers from</UI> limits answers to one folder of the Knowledge base, or uses all documents.
        </li>
        <li>
          <UI>Replace key</UI> gives the widget a new key. Sites using the old tag stop working until you paste the new one, so use it only if you need to cut off every old
          copy at once.
        </li>
      </List>

      <H3 id="embed-appearance">Appearance</H3>
      <P>
        Set the title (up to 60 characters), the greeting (up to 300), the accent colour, the corner (right or left), the theme (light, dark, or following the visitor's
        system), up to three suggested questions, and whether answers show their sources. Changes reach your site without pasting the tag again.
      </P>
    </DocSection>
  )
}

/* -------------------------------------------------------------------------- */
/* Install by platform                                                         */

export function Install() {
  const { params, personal, origin } = useDocs()
  const [platform, setPlatform] = useState(SNIPPET_PLATFORMS[0].id)
  return (
    <DocSection
      id="install"
      title="Install by platform"
      lead="Every platform loads the same widget.js; only where the tag goes changes. Paste it once, in a place that appears on every page."
    >
      <H3 id="install-snippets">Snippets</H3>
      <P className="text-[14px] text-sub">
        {personal ? (
          <>These snippets use your widget key.</>
        ) : (
          <>
            These snippets use a placeholder key. Copy them from <A href="/app">Embed in the studio</A> to get your own, or sign in and reload this page.
          </>
        )}
      </P>
      <Tabs value={platform} onValueChange={(v) => setPlatform(String(v))} className="max-w-[880px] gap-0">
        <div className="overflow-x-auto border-b border-hairline">
          <TabsList variant="line" aria-label="Install instructions by platform" className="h-10 w-max gap-1 p-0">
            {SNIPPET_PLATFORMS.map((p) => (
              <TabsTrigger key={p.id} value={p.id} className="my-1 h-8 flex-none rounded-[4px] px-2.5 text-[13px] after:hidden">
                {p.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {SNIPPET_PLATFORMS.map((p) => (
          <TabsContent key={p.id} value={p.id} className="flex flex-col gap-3 pt-4">
            <P className="text-[14.5px]">{p.where}</P>
            <Snippet code={p.code(params)} lang={p.lang} title={p.file || "Script tag"} />
          </TabsContent>
        ))}
      </Tabs>

      <H3 id="install-csp">Content-Security-Policy</H3>
      <P>
        If your site sends a Content-Security-Policy, allow the Paviq server in <C>script-src</C> (to load widget.js) and <C>connect-src</C> (to send questions):
      </P>
      <Snippet code={`Content-Security-Policy: script-src 'self' ${new URL(params.src, origin).origin}; connect-src 'self' ${params.api ?? new URL(params.src, origin).origin}`} lang="http" title="Header" />

      <H3 id="install-local">Testing on your computer</H3>
      <P>
        Run your site on a local server and allow its address, such as <C>localhost:3000</C> or <C>localhost:5500</C> for VS Code's Live Server. A page opened by
        double-clicking the file has no web address, so the widget can't load there.
      </P>
      {new URL(params.src, origin).hostname === "localhost" || new URL(params.src, origin).hostname === "127.0.0.1" ? (
        <Note kind="warning" title="this server runs on your computer">
          The snippets on this page load Paviq from {new URL(params.src, origin).host}, an address that only this computer can reach. Run Paviq at a public https address
          before you add the tag to a live website.
        </Note>
      ) : null}
    </DocSection>
  )
}

/* -------------------------------------------------------------------------- */
/* Widget reference                                                            */

type Opt = { attribute: string; setting: string; does: string }
const OPTIONS: Opt[] = [
  { attribute: "data-paviq-id", setting: "id", does: "Your widget's public key, pvq_live_… Required." },
  { attribute: "data-api-base", setting: "apiBase", does: "Where questions are sent. Leave it out: it defaults to the server widget.js was loaded from." },
]

type Fn = { call: string; does: string }
const API: Fn[] = [
  { call: "Paviq.open()", does: "Opens the chat window." },
  { call: "Paviq.close()", does: "Closes it." },
  { call: "Paviq.toggle()", does: "Opens it if closed, closes it if open." },
  { call: "Paviq.reset()", does: "Starts a new conversation." },
  { call: "Paviq.destroy()", does: "Removes the widget from the page." },
]

type Ev = { event: string; when: string }
const EVENTS: Ev[] = [
  { event: "paviq:ready", when: "The widget has loaded and its button is on the page." },
  { event: "paviq:open", when: "The chat window opened." },
  { event: "paviq:close", when: "The chat window closed." },
]

export function WidgetReference() {
  return (
    <DocSection id="widget" title="Widget reference" lead="widget.js draws the chat button and window inside a Shadow DOM, so your site's CSS can't change it and its CSS can't leak into your site.">
      <H3 id="widget-options">Options</H3>
      <P>
        Set options as attributes on the script tag, or as <C>window.PaviqSettings</C> before the script loads, which suits tag managers.
      </P>
      <SpecTable
        rows={OPTIONS}
        label="Widget options"
        columns={[
          { key: "attribute", header: "Attribute", mono: true, width: 160 },
          { key: "setting", header: "PaviqSettings", mono: true, width: 140 },
          { key: "does", header: "What it does" },
        ]}
      />
      <Snippet
        lang="html"
        title="With PaviqSettings"
        code={`<script>\n  window.PaviqSettings = { id: "pvq_live_…" };\n</script>\n<script src="…/static/widget.js" defer></script>`}
      />

      <H3 id="widget-api">JavaScript API</H3>
      <P>Once the script has loaded, <C>window.Paviq</C> lets your own buttons control the widget, for example a "Chat with us" link in your footer.</P>
      <SpecTable rows={API} label="JavaScript API" columns={[{ key: "call", header: "Call", mono: true, width: 180 }, { key: "does", header: "What it does" }]} />

      <H3 id="widget-events">Events</H3>
      <SpecTable rows={EVENTS} label="Widget events" columns={[{ key: "event", header: "Event on window", mono: true, width: 180 }, { key: "when", header: "When" }]} />
      <Snippet
        lang="js"
        title="Your own chat button"
        code={`document.querySelector("#chat-with-us").addEventListener("click", () => {\n  window.Paviq?.open();\n});\n\nwindow.addEventListener("paviq:ready", () => {\n  console.log("Paviq is ready");\n});`}
      />

      <H3 id="widget-behaviour">How it behaves</H3>
      <List>
        <li>The conversation lasts as long as the browser tab: it's kept in session storage, so it survives page changes on your site and ends when the tab closes.</li>
        <li>Each question is sent with the last few messages, so follow-up questions make sense.</li>
        <li>Visitors can rate each answer as helpful or not; ratings appear in Metrics.</li>
        <li>Pasting the tag twice, or a React development re-run, doesn't add a second widget.</li>
        <li>When the widget can't load, it writes the reason to the browser console, starting with <C>[Paviq]</C>.</li>
      </List>
    </DocSection>
  )
}

/* -------------------------------------------------------------------------- */
/* Metrics                                                                     */

export function Metrics() {
  return (
    <DocSection id="metrics" title="Metrics" lead="How visitors use your assistant, and which questions your documents don't answer yet.">
      <H3 id="metrics-what">What it shows</H3>
      <P>Pick the last 7, 30 or 90 days. Every chart and measure is drawn in one blue, so a number never looks like a folder.</P>
      <List>
        <li><UI>Knowledge gaps</UI>: topics of the questions the assistant couldn't answer. A document that covers one closes the gap.</li>
        <li><UI>Chats per day</UI> and <UI>Tokens per day</UI>.</li>
        <li><UI>Engagement</UI>: from seeing the chat button to asking a question.</li>
        <li><UI>Busiest times</UI>: a heatmap of questions by day of the week and hour, in your time zone.</li>
        <li><UI>Answer quality</UI>, <UI>What visitors ask about</UI> and <UI>Top pages</UI>: pick a word or a page to see those conversations.</li>
        <li><UI>Conversations</UI>: what visitors asked and what the assistant answered, filterable by unanswered, not helpful, and asked for a person.</li>
      </List>
      <P>Only visitors on your allowed websites count. Playground and preview chats are left out; their tokens are counted separately.</P>

      <H3 id="metrics-privacy">What is kept, and for how long</H3>
      <List>
        <li>A conversation is kept for 90 days after its last message. You can delete one sooner from its detail panel.</li>
        <li>Conversation ids are random, made by the visitor's browser for each conversation. They don't say who the visitor is.</li>
        <li>Pages are recorded as a path such as <C>/pricing</C>. Query strings and fragments, which can hold personal details, are dropped.</li>
      </List>
    </DocSection>
  )
}

/* -------------------------------------------------------------------------- */
/* REST API                                                                    */

type Area = "Auth" | "Knowledge base" | "RAG" | "Widget" | "Metrics" | "Public widget" | "Health"
type Endpoint = { method: string; path: string; area: Area; auth: "token" | "origin" | "none"; does: string }

const ENDPOINTS: Endpoint[] = [
  { method: "POST", path: "/api/auth/signup", area: "Auth", auth: "none", does: "Create an account. Returns a sign-in token." },
  { method: "POST", path: "/api/auth/login", area: "Auth", auth: "none", does: "Sign in with email and password. Returns a sign-in token." },
  { method: "GET", path: "/api/auth/me", area: "Auth", auth: "token", does: "The signed-in account." },
  { method: "PATCH", path: "/api/auth/me", area: "Auth", auth: "token", does: "Update the account's details." },
  { method: "GET", path: "/api/kb/folders", area: "Knowledge base", auth: "token", does: "List folders." },
  { method: "POST", path: "/api/kb/folders", area: "Knowledge base", auth: "token", does: "Create a folder." },
  { method: "PATCH", path: "/api/kb/folders", area: "Knowledge base", auth: "token", does: "Rename a folder." },
  { method: "DELETE", path: "/api/kb/folders", area: "Knowledge base", auth: "token", does: "Delete a folder, its subfolders and every document in them." },
  { method: "POST", path: "/api/kb/files", area: "Knowledge base", auth: "token", does: "Upload files (multipart: files, folder_path, tags)." },
  { method: "POST", path: "/api/kb/dumps", area: "Knowledge base", auth: "token", does: "Add pasted text as documents." },
  { method: "GET", path: "/api/kb/documents", area: "Knowledge base", auth: "token", does: "List documents, by folder_path or tags." },
  { method: "GET", path: "/api/kb/documents/{doc_id}", area: "Knowledge base", auth: "token", does: "One document and its passages." },
  { method: "PATCH", path: "/api/kb/documents/{doc_id}", area: "Knowledge base", auth: "token", does: "Change a document's tags." },
  { method: "DELETE", path: "/api/kb/documents/{doc_id}", area: "Knowledge base", auth: "token", does: "Delete a document and its passages." },
  { method: "POST", path: "/api/kb/reindex", area: "Knowledge base", auth: "token", does: "Split every document again with the current settings." },
  { method: "GET", path: "/api/rag/options", area: "RAG", auth: "token", does: "The strategies and models you can choose from." },
  { method: "GET", path: "/api/rag/config", area: "RAG", auth: "token", does: "The saved configuration." },
  { method: "PUT", path: "/api/rag/config", area: "RAG", auth: "token", does: "Save the configuration." },
  { method: "POST", path: "/api/rag/system-prompt/auto-generate", area: "RAG", auth: "token", does: "Fill in the system prompt fields from your documents." },
  { method: "POST", path: "/api/rag/chat/stream", area: "RAG", auth: "token", does: "Ask a Playground question. Streams the answer as Server-Sent Events." },
  { method: "GET", path: "/api/widget", area: "Widget", auth: "token", does: "The widget: key, status, allowed websites, appearance, scope." },
  { method: "PATCH", path: "/api/widget", area: "Widget", auth: "token", does: "Change any of those. allowed_domains replaces the whole list." },
  { method: "POST", path: "/api/widget/rotate-key", area: "Widget", auth: "token", does: "Replace the public key. The old tag stops working." },
  { method: "GET", path: "/api/metrics", area: "Metrics", auth: "token", does: "The Metrics report for a range of days." },
  { method: "GET", path: "/api/metrics/conversations", area: "Metrics", auth: "token", does: "Visitor conversations, newest first." },
  { method: "GET", path: "/api/metrics/conversations/{conversation_id}", area: "Metrics", auth: "token", does: "One conversation, message by message." },
  { method: "DELETE", path: "/api/metrics/conversations/{conversation_id}", area: "Metrics", auth: "token", does: "Delete a conversation." },
  { method: "PUT", path: "/api/metrics/settings", area: "Metrics", auth: "token", does: "Save your figures, such as minutes your team spends per question." },
  { method: "GET", path: "/api/public/v1/widgets/{public_key}/config", area: "Public widget", auth: "origin", does: "What the widget needs to draw itself." },
  { method: "POST", path: "/api/public/v1/widgets/{public_key}/chat", area: "Public widget", auth: "origin", does: "A visitor's question. Streams the answer as Server-Sent Events." },
  { method: "POST", path: "/api/public/v1/widgets/{public_key}/events", area: "Public widget", auth: "origin", does: "Report that a visitor opened the chat." },
  { method: "POST", path: "/api/public/v1/widgets/{public_key}/feedback", area: "Public widget", auth: "origin", does: "A visitor's rating of an answer: up, down, or null to take it back." },
  { method: "GET", path: "/health", area: "Health", auth: "none", does: "The server is running." },
  { method: "GET", path: "/health/db", area: "Health", auth: "none", does: "The server can reach its database and vector store." },
]

const AUTH_LABEL = { token: "Sign-in token", origin: "Allowed website", none: "None" } as const
const AREAS: ("All" | Area)[] = ["All", "Auth", "Knowledge base", "RAG", "Widget", "Metrics", "Public widget", "Health"]

type Code = { code: string; status: string; means: string }
const ERRORS: Code[] = [
  { code: "unknown_widget", status: "404", means: "No widget has this key. Copy the tag again from Embed." },
  { code: "origin_not_allowed", status: "403", means: "The page's website isn't on the allowed list." },
  { code: "origin_required", status: "403", means: "The request came from a page opened from a file, or from outside a browser." },
  { code: "widget_paused", status: "403", means: "The widget is turned off in Embed." },
  { code: "rate_limited", status: "429", means: "Too many questions in a minute. Wait for the seconds in Retry-After." },
  { code: "cannot_answer", status: "400", means: "The question couldn't be answered right now." },
  { code: "temporarily_unavailable", status: "503", means: "The server can't reach its database. Try again shortly." },
]

export function ApiReference() {
  const { origin } = useDocs()
  return (
    <DocSection
      id="api"
      title="REST API"
      lead="The studio and the widget are built on these routes, and you can call them too. Studio routes need a sign-in token; public widget routes check the page's website instead."
    >
      <H3 id="api-auth">Signing in</H3>
      <P>
        Sign in to get a token, then send it as <C>Authorization: Bearer …</C>. A token lasts 24 hours unless the server sets another lifetime.
      </P>
      <Snippet
        lang="bash"
        title="Terminal"
        code={`curl -X POST ${origin}/api/auth/login \\\n  -H "Content-Type: application/json" \\\n  -d '{"email": "you@example.com", "password": "…"}'\n\n# then\ncurl ${origin}/api/kb/documents \\\n  -H "Authorization: Bearer <access_token>"`}
      />

      <H3 id="api-endpoints">Endpoints</H3>
      <EndpointTable />
      <P className="text-[14.5px]">
        Streaming routes send <C>data:</C> lines of JSON: pieces of the answer as <C>{'{"delta": "…"}'}</C>, then <C>{'{"done": true, …}'}</C>, then{" "}
        <C>data: [DONE]</C>.
      </P>

      <H3 id="api-errors">Errors</H3>
      <P>
        The public widget routes return errors as <C>{'{"detail": {"code": "…", "message": "…"}}'}</C>: the code is stable for programs, the message is written for
        people. Studio routes return <C>detail</C> as a message for people. The public codes:
      </P>
      <SpecTable
        rows={ERRORS}
        label="Public widget error codes"
        columns={[
          { key: "code", header: "Code", mono: true, width: 210 },
          { key: "status", header: "Status", mono: true, width: 80 },
          { key: "means", header: "What it means" },
        ]}
      />
    </DocSection>
  )
}

function EndpointTable() {
  const [query, setQuery] = useState("")
  const [area, setArea] = useState<(typeof AREAS)[number]>("All")
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return ENDPOINTS.filter((e) => (area === "All" || e.area === area) && (!q || `${e.method} ${e.path} ${e.does}`.toLowerCase().includes(q)))
  }, [query, area])

  const columns = useMemo<ColumnDef<DataGridFeatures, Endpoint>[]>(
    () => [
      {
        id: "route",
        header: "Route",
        size: 330,
        cell: ({ row }) => (
          <div className="flex min-w-0 items-start gap-2 py-1">
            <Badge variant="outline" className={cn("w-15 flex-none justify-center font-mono text-[11px]", row.original.method === "DELETE" && "text-destructive")}>
              {row.original.method}
            </Badge>
            <code className="min-w-0 font-mono text-[12.5px] leading-[1.6] break-all text-ink">{row.original.path}</code>
          </div>
        ),
      },
      {
        id: "auth",
        header: "Needs",
        size: 120,
        cell: ({ row }) => <span className="text-[13px] text-[#c9cad0]">{AUTH_LABEL[row.original.auth]}</span>,
      },
      {
        id: "does",
        header: "What it does",
        size: 330,
        cell: ({ row }) => <span className="block py-1 text-[13.5px] leading-[1.5] whitespace-normal text-[#d6d6d2]">{row.original.does}</span>,
      },
    ],
    []
  )
  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: rows,
    getRowId: (r: Endpoint) => `${r.method} ${r.path}`,
    state: { pagination: { pageIndex: 0, pageSize: ENDPOINTS.length } },
  })

  const narrow = useNarrow()
  return (
    <div className="flex max-w-[880px] flex-col gap-3">
      <div className="flex flex-col gap-3">
        <div className="relative sm:w-72">
          <SearchIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-sub" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. documents" aria-label="Filter endpoints" className="ps-8" />
        </div>
        <ToggleGroup
          aria-label="Endpoints by area"
          variant="outline"
          value={[area]}
          onValueChange={(v) => v[0] && setArea(v[0] as typeof area)}
          className="flex-wrap justify-start"
        >
          {AREAS.map((a) => (
            <ToggleGroupItem key={a} value={a} className="h-8 px-2.5 text-[12.5px]">
              {a}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <p className="text-[12.5px] text-sub" aria-live="polite">
        {rows.length === ENDPOINTS.length ? `${rows.length} routes` : `${rows.length} of ${ENDPOINTS.length} routes`}
      </p>
      {rows.length && narrow ? (
        <ul aria-label="Endpoints" className="divide-y divide-hairline rounded-md border border-hairline">
          {rows.map((r) => (
            <li key={`${r.method} ${r.path}`} className="flex flex-col gap-1.5 px-4 py-3.5">
              <div className="flex items-start gap-2">
                <Badge variant="outline" className={cn("w-15 flex-none justify-center font-mono text-[11px]", r.method === "DELETE" && "text-destructive")}>
                  {r.method}
                </Badge>
                <code className="min-w-0 font-mono text-[12.5px] leading-[1.6] break-all text-ink">{r.path}</code>
              </div>
              <p className="text-[14px] leading-[1.5] text-[#d6d6d2]">{r.does}</p>
              <p className="text-[12.5px] text-sub">Needs: {AUTH_LABEL[r.auth]}</p>
            </li>
          ))}
        </ul>
      ) : rows.length ? (
        <div role="region" aria-label="Endpoints" tabIndex={0} className="overflow-x-auto rounded-md focus-visible:outline-2 focus-visible:outline-ink">
          <DataGrid table={table} recordCount={rows.length} tableLayout={{ rowBorder: true, headerBackground: true, width: "fixed" }}>
            <DataGridContainer className="min-w-[640px] rounded-md border-hairline">
              <DataGridTable />
            </DataGridContainer>
          </DataGrid>
        </div>
      ) : (
        <p className="rounded-md border border-dashed border-hairline px-4 py-6 text-center text-[13.5px] text-sub">
          No route matches “{query}”.{" "}
          <button type="button" className="text-ink underline underline-offset-3" onClick={() => (setQuery(""), setArea("All"))}>
            Show all routes
          </button>
        </p>
      )}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Limits and data                                                             */

type Limit = { what: string; limit: string }
const LIMITS: Limit[] = [
  { what: "Allowed websites per widget", limit: "20" },
  { what: "Suggested questions", limit: "3" },
  { what: "Widget title / greeting", limit: "60 / 300 characters" },
  { what: "A visitor's question", limit: "1,000 characters" },
  { what: "Questions per visitor", limit: "12 a minute (the server can change this)" },
  { what: "Questions per website", limit: "120 a minute (the server can change this)" },
  { what: "Chat opens and ratings", limit: "30 a minute per visitor, 1,200 per website" },
  { what: "Recently refused websites shown", limit: "The last 5" },
  { what: "Visitor conversations kept", limit: "90 days after the last message" },
  { what: "Sign-in token", limit: "24 hours (the server can change this)" },
  { what: "File types", limit: ".pdf .docx .xlsx .pptx .md .markdown .txt" },
]

export function Limits() {
  return (
    <DocSection id="limits" title="Limits and data" lead="The numbers the server holds to. A visitor over a limit is asked to wait a few seconds; nothing breaks.">
      <SpecTable
        rows={LIMITS}
        label="Limits"
        columns={[
          { key: "what", header: "What", render: (r) => <span className="text-ink">{r.what}</span> },
          { key: "limit", header: "Limit", width: 320, render: (r) => <span className="font-mono text-[13px] text-ink">{r.limit}</span> },
        ]}
      />
    </DocSection>
  )
}

/* -------------------------------------------------------------------------- */
/* Troubleshooting                                                             */

const PROBLEMS: { q: string; a: React.ReactNode }[] = [
  {
    q: "The chat button doesn't appear on my site",
    a: (
      <>
        Open the browser console and look for a message starting with <C>[Paviq]</C>; it names the problem. Most often the page's address isn't on the allowed list: check{" "}
        <UI>Recently refused</UI> in Embed and allow it. Also check that <UI>Widget on</UI> is switched on and that the tag is on the page you're looking at.
      </>
    ),
  },
  {
    q: "It works on acme.com but not on shop.acme.com",
    a: (
      <>
        <C>acme.com</C> covers acme.com and www.acme.com only. Add <C>shop.acme.com</C>, or <C>*.acme.com</C> for every subdomain.
      </>
    ),
  },
  {
    q: "The console says “Couldn't reach Paviq”",
    a: (
      <>
        The browser couldn't contact the Paviq server. If your site has a Content-Security-Policy, <A href="#install-csp">allow the server</A> in script-src and
        connect-src. If the tag points at <C>localhost</C>, it only works on your own computer.
      </>
    ),
  },
  {
    q: "The assistant says it doesn't have the information, but it's in my documents",
    a: (
      <>
        Ask the same question in the <A href="#playground">Playground</A> and look at <UI>Composition</UI>. If the passage isn't listed, the document may be a scanned
        PDF with no text, the widget may answer from a different folder (<UI>Answers from</UI>), or the score threshold may be too high. If you changed the chunking or
        embedding model, reindex.
      </>
    ),
  },
  {
    q: "The widget doesn't work when I open my HTML file",
    a: <>A page opened from a file has no web address. Serve it with a local server, such as VS Code's Live Server, and allow the address it shows.</>,
  },
  {
    q: "Visitors see “You're sending messages quickly”",
    a: <>A visitor can ask 12 questions a minute, and all visitors to a website 120. Past that, the widget asks them to wait a few seconds. Whoever runs your Paviq server can raise both limits.</>,
  },
  {
    q: "I replaced the key and the widget disappeared",
    a: <>That's what Replace key does: the old tag stops working. Copy the new snippet from Embed and paste it in place of the old one.</>,
  },
]

export function Troubleshooting() {
  return (
    <DocSection id="troubleshooting" title="Troubleshooting" lead="The problems people run into most, and how to fix each one.">
      <Accordion className="max-w-[880px] rounded-lg border border-hairline">
        {PROBLEMS.map((p, i) => (
          <AccordionItem key={p.q} value={String(i)} className="border-hairline px-4 not-last:border-b">
            <AccordionTrigger className="py-4 text-[15px] font-medium text-ink hover:no-underline">{p.q}</AccordionTrigger>
            <AccordionContent className="pb-4 text-[14.5px] leading-[1.65] text-[#c9cad0]">
              <p className="max-w-[68ch]">{p.a}</p>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </DocSection>
  )
}
