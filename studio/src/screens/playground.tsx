import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { ArrowRightIcon, ChevronDownIcon, CircleDashedIcon, FileTextIcon, MessageSquareTextIcon, OctagonXIcon } from "lucide-react"

import { AnswerText } from "@/components/answer-text"
import { PageHeader } from "@/components/shell"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { authHeaders, notifyError, readBody, responseError, send } from "@/lib/api"
import { answerDeclined } from "@/lib/coverage"
import { folderLabel, topFolder } from "@/lib/folders"
import { formatCount, plural, splitTags } from "@/lib/format"
import { dispense } from "@/lib/motion"
import type { ChatSource } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useWorkspace } from "@/state/workspace"

type Turn =
  | { id: number; role: "user"; text: string }
  | {
      id: number
      role: "assistant"
      text: string
      streaming: boolean
      error?: string
      model?: string
      tokens?: number
      /** seconds until the first words arrived, the same measure Metrics reports */
      firstWords?: number
      sources?: number
    }

const ALL = "__all__"

export default function PlaygroundScreen() {
  const ws = useWorkspace()
  const [turns, setTurns] = useState<Turn[]>([])
  const [sources, setSources] = useState<ChatSource[] | null>(null)
  const [retrieving, setRetrieving] = useState(false)
  const [question, setQuestion] = useState("")
  const [folder, setFolder] = useState<string>(ALL)
  const [tags, setTags] = useState("")
  const [busy, setBusy] = useState(false)
  const [scopeOpen, setScopeOpen] = useState(false)
  const nextId = useRef(1)
  const inputRef = useRef<HTMLInputElement>(null)
  const compositionRef = useRef<HTMLOListElement>(null)

  const [suggestions, setSuggestions] = useState<string[]>([])
  const scoped = folder !== ALL || splitTags(tags).length > 0
  const noDocs = ws.docsLoaded && ws.docs.length === 0
  // Embed is the next step only once an answer has come from the documents
  const answeredOnce = turns.some((t) => t.role === "assistant" && !t.streaming && !t.error && t.text && !answerDeclined(t.text))

  // The questions the widget offers visitors make good first tests too
  useEffect(() => {
    let live = true
    send("/api/widget", { headers: authHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((w) => live && w && setSuggestions((w.appearance?.suggestions || []).filter(Boolean).slice(0, 3)))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (sources?.length) dispense(compositionRef.current)
  }, [sources])

  const scrollToEnd = () => {
    requestAnimationFrame(() => {
      const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 240
      if (nearBottom) window.scrollTo({ top: document.body.scrollHeight })
    })
  }

  function patchLast(patch: Partial<Extract<Turn, { role: "assistant" }>>) {
    setTurns((all) => {
      const copy = all.slice()
      const last = copy[copy.length - 1]
      if (last?.role === "assistant") copy[copy.length - 1] = { ...last, ...patch }
      return copy
    })
  }

  function ask(e: FormEvent) {
    e.preventDefault()
    void run(question.trim())
  }

  async function run(message: string) {
    if (!message || busy) return
    const body: Record<string, unknown> = { message }
    if (folder !== ALL) body.folder_path = folder
    const tagList = splitTags(tags)
    if (tagList.length) body.tags = tagList

    setQuestion("")
    setBusy(true)
    setRetrieving(true)
    setSources(null)
    setTurns((all) => [
      ...all,
      { id: nextId.current++, role: "user", text: message },
      { id: nextId.current++, role: "assistant", text: "", streaming: true },
    ])
    window.scrollTo({ top: document.body.scrollHeight })
    const started = performance.now()
    let answer = ""
    let sourceCount = 0
    let firstWords: number | undefined

    try {
      // One request: the stream starts with the passages the answer uses, then the answer
      const res = await send("/api/rag/chat/stream", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      })
      if (res.status === 401) {
        ws.logout(false)
        return
      }
      if (!res.ok || !res.body) throw responseError(res, await readBody(res))

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      let finished = false
      while (!finished) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const events = buffer.split("\n\n")
        buffer = events.pop() || ""
        for (const evt of events) {
          const line = evt.trim()
          if (!line.startsWith("data: ")) continue
          const payload = line.slice(6).trim()
          if (payload === "[DONE]") {
            finished = true
            break
          }
          const data = JSON.parse(payload)
          if (data.error) throw new Error(data.error)
          if (data.sources) {
            sourceCount = data.sources.length
            setSources(data.sources)
            setRetrieving(false)
          } else if (data.delta) {
            if (firstWords === undefined) firstWords = (performance.now() - started) / 1000
            answer += data.delta
            patchLast({ text: answer })
            scrollToEnd()
          } else if (data.done) {
            patchLast({
              model: data.model,
              tokens: data.usage?.total_tokens,
              firstWords,
              sources: sourceCount,
            })
          }
        }
      }
      patchLast({ streaming: false })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      notifyError(err)
      patchLast({ streaming: false, error: msg })
    } finally {
      setBusy(false)
      setRetrieving(false)
      inputRef.current?.focus()
    }
  }

  function clear() {
    setTurns([])
    setSources(null)
    inputRef.current?.focus()
  }

  return (
    <>
      <PageHeader
        id="chat-title"
        title="Playground"
        description="Ask questions the way your visitors will, and check which passages each answer used."
        actions={
          <>
            <Button variant="outline" size="lg" onClick={clear} disabled={!turns.length || busy}>
              Clear chat
            </Button>
            <Button size="lg" variant={answeredOnce ? "default" : "outline"} className="font-semibold" onClick={() => ws.setTab("embed")}>
              Go to Embed
              <ArrowRightIcon aria-hidden="true" />
            </Button>
          </>
        }
      />

      <div className="grid flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(380px,520px)]">
        <section data-settle aria-label="Conversation" className="flex min-w-0 flex-col lg:border-r lg:border-hairline">
          <ol className="flex flex-1 flex-col gap-6 px-5 pt-7 pb-8 md:px-8" aria-live="polite" aria-relevant="additions">
            {turns.length === 0 && noDocs ? (
              <li className="my-auto max-w-[46ch] self-center py-10 text-center">
                <FileTextIcon className="mx-auto mb-3 size-6 text-sub" aria-hidden="true" />
                <p className="text-[15px] font-semibold text-ink">Add a document first</p>
                <p className="mt-1 text-[14px] text-sub">The assistant answers only from your knowledge base, and it's empty.</p>
                <Button size="lg" className="mt-4 font-semibold" onClick={() => ws.setTab("kb", { focus: "upload-dropzone" })}>
                  Open Knowledge base
                </Button>
              </li>
            ) : turns.length === 0 ? (
              <li className="my-auto max-w-[52ch] self-center py-10 text-center [@media(max-height:480px)]:py-2">
                <MessageSquareTextIcon className="mx-auto mb-3 size-6 text-sub [@media(max-height:480px)]:hidden" aria-hidden="true" />
                <p className="text-[15px] font-semibold text-ink">Ask your first question</p>
                <p className="mt-1 text-[14px] text-sub">
                  The assistant answers only from your knowledge base, so try something your documents cover.
                </p>
                {suggestions.length ? (
                  <div className="mt-5">
                    <p className="text-[12px] text-sub">Or try a question your widget suggests to visitors</p>
                    <ul className="mt-2 flex flex-wrap justify-center gap-2">
                      {suggestions.map((q) => (
                        <li key={q}>
                          <Button variant="outline" size="sm" className="h-auto min-h-8 py-1.5 font-normal whitespace-normal" onClick={() => void run(q)}>
                            {q}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </li>
            ) : (
              turns.map((t, i) => {
                if (t.role === "user") return <UserTurn key={t.id} text={t.text} />
                const asked = turns[i - 1]
                return <AnswerTurn key={t.id} turn={t} question={asked?.role === "user" ? asked.text : ""} />
              })
            )}
          </ol>

          <form onSubmit={ask} className="sticky bottom-0 z-10 border-t border-hairline bg-background px-5 pt-3 pb-4 md:px-8 [@media(max-height:480px)]:pt-2 [@media(max-height:480px)]:pb-2">
            <div className="mb-2.5 flex items-center justify-between gap-3">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-sm text-[13px] text-sub hover:text-ink"
                aria-expanded={scopeOpen}
                aria-controls="chat-scope"
                onClick={() => setScopeOpen((o) => !o)}
              >
                <ChevronDownIcon className={cn("size-4 transition-transform", !scopeOpen && "-rotate-90")} aria-hidden="true" />
                {scoped ? "Limited to a folder or tags" : "Limit to a folder or tags"}
              </button>
              {scoped && !scopeOpen ? (
                <span className="truncate text-[12px] text-sub">
                  {folder !== ALL ? <span className="font-mono text-ink">{folder}</span> : null}
                  {folder !== ALL && splitTags(tags).length ? " · " : null}
                  {splitTags(tags).length ? splitTags(tags).join(", ") : null}
                </span>
              ) : null}
            </div>
            {scopeOpen ? (
              <div id="chat-scope" className="mb-3 grid gap-2 sm:grid-cols-2">
                <Select
                  value={folder}
                  onValueChange={(v) => setFolder(String(v ?? ALL))}
                  items={[{ value: ALL, label: "All documents" }, ...ws.folders.map((f) => ({ value: f, label: f }))]}
                >
                  <SelectTrigger aria-label="Limit to folder" className="h-9 w-full rounded-md">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>All documents</SelectItem>
                    {ws.folders.map((f) => (
                      <SelectItem key={f} value={f}>
                        <span className="size-2.5 flex-none" style={{ background: ws.folderColour(f) }} aria-hidden="true" />
                        <span className="font-mono text-[13px]">{f}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  aria-label="Limit to tags"
                  placeholder="Limit to tags, e.g. faq, billing"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  className="h-9"
                />
              </div>
            ) : null}
            <div className="flex items-center gap-2 rounded-lg border border-input bg-panel p-1.5 pl-4 focus-within:border-ink">
              <label htmlFor="chat-input" className="sr-only">
                Your question
              </label>
              <input
                id="chat-input"
                ref={inputRef}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask a question your visitors would ask…"
                autoComplete="off"
                className="h-10 min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-sub"
              />
              <Button type="submit" size="lg" disabled={!question.trim() || busy} className="h-10 px-4 font-semibold">
                {busy ? (
                  <>
                    <Spinner /> Answering…
                  </>
                ) : (
                  "Send"
                )}
              </Button>
            </div>
          </form>
        </section>

        <aside data-settle aria-labelledby="composition-title" className="min-w-0 border-t border-hairline bg-panel lg:border-t-0">
          <div className="px-5 pt-6 pb-10 md:px-7 lg:sticky lg:top-0 lg:max-h-svh lg:overflow-y-auto">
            <h2 id="composition-title" className="display text-[18px] font-semibold text-ink">
              Composition
            </h2>
            <p className="mt-0.5 text-[13px] text-sub">The passages the last answer was made from, ranked by similarity score.</p>

            <div className="mt-5">
              {retrieving ? (
                <div className="space-y-3" aria-busy="true" aria-label="Retrieving passages">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="grid grid-cols-[4px_1fr_96px_44px] items-center gap-3 border-b border-hairline pb-3">
                      <Skeleton className="h-8 w-1 rounded-none" />
                      <Skeleton className="h-4 w-3/4" />
                      <Skeleton className="h-1.5 w-full rounded-none" />
                      <Skeleton className="h-4 w-full" />
                    </div>
                  ))}
                </div>
              ) : sources === null ? (
                <p className="border-y border-hairline py-6 text-[13px] text-sub">The passages behind an answer appear here after you ask a question.</p>
              ) : sources.length === 0 ? (
                <p className="border-y border-hairline py-6 text-[13px] text-sub">
                  No matching passages. The answer had nothing from your documents to go on.
                </p>
              ) : (
                <CompositionTable sources={sources} listRef={compositionRef} />
              )}
            </div>

            <FolderRange />
          </div>
        </aside>
      </div>
    </>
  )
}

function UserTurn({ text }: { text: string }) {
  return (
    <li className="max-w-[min(80%,560px)] self-end rounded-lg rounded-br-[3px] bg-raised px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap text-ink">
      <span className="sr-only">You asked: </span>
      {text}
    </li>
  )
}

function AnswerTurn({ turn, question }: { turn: Extract<Turn, { role: "assistant" }>; question: string }) {
  const ws = useWorkspace()
  const gap = !turn.streaming && !turn.error && turn.text && answerDeclined(turn.text)

  if (turn.error) {
    return (
      <li className="max-w-[min(88%,640px)] rounded-md border border-destructive/50 px-4 py-3">
        <span className="stamp text-destructive">
          <OctagonXIcon className="size-3" aria-hidden="true" /> Failed
        </span>
        {turn.text ? <AnswerText text={turn.text} className="mt-2 text-[15px] leading-relaxed text-sub" /> : null}
        <p className="mt-2 text-[14px] text-ink">{turn.error}</p>
      </li>
    )
  }

  return (
    <li
      className={cn(
        "max-w-[min(88%,640px)] text-[15px] leading-relaxed",
        gap && "rounded-md border border-dashed border-[#5a5d64] px-4 py-3 text-[#d6d6d2]"
      )}
    >
      <span className="sr-only">Assistant: </span>
      {turn.text ? (
        <AnswerText text={turn.text} className="text-ink" />
      ) : (
        <p className="inline-flex items-center gap-2 text-sub">
          <Spinner className="size-3.5" /> Reading your documents…
        </p>
      )}
      {gap ? (
        <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="stamp text-ink">
            <CircleDashedIcon className="size-3" aria-hidden="true" /> Knowledge gap
          </span>
          <span className="text-[12px] text-sub">Metrics counts this as unanswered. A document that covers it closes the gap.</span>
          {question ? (
            <button
              type="button"
              className="inline-flex basis-full items-center gap-1 text-[13px] text-ink underline underline-offset-3 hover:no-underline"
              onClick={() => ws.setTab("kb", { focus: "dump-content-input", pasteTitle: question })}
            >
              Add a document that answers this <ArrowRightIcon className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </p>
      ) : null}
      {!turn.streaming && (turn.model || turn.tokens) ? (
        <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-sub">
          {turn.sources != null ? <span>{plural(turn.sources, "source", "sources")}</span> : null}
          {turn.firstWords != null ? <span className="tnum">First words after {turn.firstWords.toFixed(1)} s</span> : null}
          {turn.tokens ? <span className="tnum">{formatCount(turn.tokens)} tokens</span> : null}
          {turn.model ? <span className="font-mono text-[11.5px]">{turn.model}</span> : null}
        </p>
      ) : null}
    </li>
  )
}

/** The signature: each source with its folder band, file, passage, relevance bar and score */
function CompositionTable({ sources, listRef }: { sources: ChatSource[]; listRef: React.RefObject<HTMLOListElement | null> }) {
  const ws = useWorkspace()
  const [open, setOpen] = useState<number | null>(null)
  return (
    <div>
      <div className="grid grid-cols-[4px_minmax(0,1fr)_96px_48px] gap-3 border-b border-hairline pb-2 text-[11px] font-semibold text-sub" aria-hidden="true">
        <span />
        <span>Source</span>
        <span>Relevance</span>
        <span className="text-right">Score</span>
      </div>
      <ol ref={listRef} aria-label="Sources, ranked by similarity score">
        {sources.map((s, i) => {
          const colour = ws.folderColour(s.folder_path)
          const score = Number(s.score || 0)
          const pct = Math.max(2, Math.min(100, score * 100))
          const isOpen = open === i
          return (
            <li key={s.id ?? i} data-row className="border-b border-hairline">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => setOpen(isOpen ? null : i)}
                className="grid w-full grid-cols-[4px_minmax(0,1fr)_96px_48px] items-center gap-3 py-3 text-left hover:bg-raised/60 focus-visible:-outline-offset-2"
              >
                <span data-band className="band h-9 min-h-0" style={{ background: colour }} aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block truncate font-mono text-[13px] text-ink">{s.file_name || s.doc_id || "Passage"}</span>
                  <span className="block truncate text-[12px] text-sub">
                    {folderLabel(s.folder_path)}
                    {s.chunk_index != null ? ` · passage ${s.chunk_index + 1}` : ""}
                  </span>
                </span>
                {/* The band says which folder; the bar says how relevant, in the blue every measure uses */}
                <span className="h-1.5 bg-[#2a2c31]" aria-hidden="true">
                  <span data-bar className="block h-full" style={{ width: `${pct}%`, background: "var(--chart-1)" }} />
                </span>
                <span className="tnum text-right text-[14px] text-ink">
                  <span className="sr-only">Score </span>
                  {score.toFixed(2)}
                </span>
              </button>
              {isOpen ? (
                <p className="mb-3 ml-4 rounded-sm bg-raised/70 px-3 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap text-[#c9cad0]">
                  {s.text}
                </p>
              ) : null}
            </li>
          )
        })}
      </ol>
      <p className="mt-2 text-[12px] text-faint">Select a source to read its passage.</p>
    </div>
  )
}

/** The workspace's folders as colour swatches with their document counts */
function FolderRange() {
  const ws = useWorkspace()
  const tops = useMemo(() => {
    const names = [...new Set(ws.folders.map(topFolder).filter(Boolean))].sort()
    const rows = names.map((name) => ({ name, count: ws.folderCount(name), colour: ws.folderColour(name) }))
    const loose = ws.docs.filter((d) => !d.folder_path).length
    if (loose) rows.push({ name: "", count: loose, colour: ws.folderColour("") })
    return rows
  }, [ws])

  if (!tops.length) return null
  return (
    <div className="mt-9">
      <h3 className="text-[13px] font-semibold text-ink">Folder colours</h3>
      <ul className="mt-2 grid grid-cols-2 gap-x-6 border-t border-hairline sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
        {tops.map((f) => (
          <li key={f.name || "none"} className="flex min-w-0 items-center gap-2 border-b border-hairline py-2">
            <span className="size-2.5 flex-none" style={{ background: f.colour }} aria-hidden="true" />
            <span className={cn("min-w-0 flex-1 truncate text-[13px]", f.name ? "font-mono text-ink" : "text-sub")} title={folderLabel(f.name)}>
              {folderLabel(f.name)}
            </span>
            <span className="tnum text-[12px] text-sub">
              {formatCount(f.count)}
              <span className="sr-only"> {f.count === 1 ? "document" : "documents"}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
