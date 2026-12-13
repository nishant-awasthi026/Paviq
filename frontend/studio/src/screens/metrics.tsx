import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react"
import { type ColumnDef, useTable } from "@tanstack/react-table"
import {
  ArrowRightIcon,
  CircleAlertIcon,
  OctagonXIcon,
  RefreshCwIcon,
  TableIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  Trash2Icon,
  UploadIcon,
  UserRoundIcon,
} from "lucide-react"
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from "recharts"
import { toast } from "sonner"

import { AnswerText } from "@/components/answer-text"
import { useDialogs } from "@/components/dialogs"
import { NumberInput } from "@/components/fields"
import { PageHeader, Section } from "@/components/shell"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { DataGrid, DataGridContainer, dataGridFeatures, type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import {
  Timeline,
  TimelineContent,
  TimelineDate,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
} from "@/components/reui/timeline"
import { Button } from "@/components/ui/button"
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { apiFetch, notifyError } from "@/lib/api"
import {
  clamp,
  compactFormat,
  dateFormat,
  dateTimeFormat,
  dayFormat,
  formatCount,
  formatDuration,
  formatMinutes,
  formatPercent,
  formatSeconds,
  formatTokens,
  hourLabel,
  hourRange,
  longDateFormat,
  originHost,
  parseDay,
  plural,
  timeAgo,
  timeFormat,
  WEEKDAY_LONG,
  WEEKDAY_SHORT,
  weekdayShort,
} from "@/lib/format"
import { countUp, prefersReducedMotion } from "@/lib/motion"
import type { ConversationDetail, ConversationMessage, ConversationSummary, Metrics } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useWorkspace } from "@/state/workspace"

type Show = "all" | "unanswered" | "not_helpful" | "asked_for_person"
type HistoryFilters = { keyword: { key: string; label: string } | null; page: string | null; show: Show }
type History = HistoryFilters & { items: ConversationSummary[]; next: string | null; loaded: boolean }

const freshHistory = (): History => ({ items: [], next: null, keyword: null, page: null, show: "all", loaded: false })

const EMPTY_HISTORY: Record<Show, string> = {
  all: "No conversations in this period yet.",
  unanswered: "Your assistant answered every question in this period.",
  not_helpful: "No visitor rated an answer not helpful in this period.",
  asked_for_person: "No visitor asked for a person in this period.",
}

function metricsParams(days: number, extra: Record<string, string | number | null | undefined> = {}) {
  const params = new URLSearchParams({
    days: String(days),
    offset: String(-new Date().getTimezoneOffset()), // used if the server doesn't know the zone
  })
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (zone) params.set("tz", zone)
  for (const [key, value] of Object.entries(extra)) {
    if (value != null && value !== "") params.set(key, String(value))
  }
  return params.toString()
}

/* -------------------------------------------------------------------------- */

export default function MetricsScreen() {
  const ws = useWorkspace()
  const dialogs = useDialogs()
  const [days, setDays] = useState(7)
  const [data, setData] = useState<Metrics | null>(null)
  const [loading, setLoading] = useState(false)
  const [history, setHistory] = useState<History>(freshHistory)
  const [moreLoading, setMoreLoading] = useState(false)
  const [tables, setTables] = useState<Set<string>>(new Set())
  const [openId, setOpenId] = useState<string | null>(null)
  const [timeSavedOpen, setTimeSavedOpen] = useState(false)
  const [live, setLive] = useState("")
  const request = useRef(0)
  const historyRequest = useRef(0)
  const historyRef = useRef(history)
  historyRef.current = history

  const announce = (text: string) => {
    setLive("")
    requestAnimationFrame(() => setLive(text))
  }

  const loadConversations = useCallback(
    async (filters: HistoryFilters, { reset = true, before = null as string | null } = {}) => {
      const id = ++historyRequest.current
      const params = metricsParams(days, {
        keyword: filters.keyword?.key,
        page: filters.page,
        show: filters.show === "all" ? "" : filters.show,
        before: reset ? null : before,
        limit: 20,
      })
      try {
        const page = await apiFetch<{ items: ConversationSummary[]; next: string | null }>(`/api/metrics/conversations?${params}`)
        if (id !== historyRequest.current) return
        setHistory((h) => ({ ...h, ...filters, items: reset ? page.items : h.items.concat(page.items), next: page.next, loaded: true }))
      } catch (err) {
        if (id === historyRequest.current) notifyError(err)
      }
    },
    [days]
  )

  const loadMetrics = useCallback(async () => {
    const id = ++request.current
    setLoading(true)
    const h = historyRef.current
    const historyLoad = loadConversations({ keyword: h.keyword, page: h.page, show: h.show })
    try {
      const next = await apiFetch<Metrics>(`/api/metrics?${metricsParams(days)}`)
      if (id === request.current) setData(next)
    } catch (err) {
      if (id === request.current) notifyError(err)
    } finally {
      if (id === request.current) setLoading(false)
    }
    await historyLoad
  }, [days, loadConversations])

  useEffect(() => {
    void loadMetrics()
  }, [loadMetrics])

  // Back on the tab: show what visitors did meanwhile
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadMetrics()
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => document.removeEventListener("visibilitychange", onVisible)
  }, [loadMetrics])

  function showHistory(filters: Partial<HistoryFilters>, { scroll = true, message = "" } = {}) {
    const next = { keyword: history.keyword, page: history.page, show: history.show, ...filters }
    setHistory((h) => ({ ...h, ...next }))
    void loadConversations(next)
    if (message) announce(message)
    if (scroll) {
      document
        .getElementById("conversations")
        ?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" })
    }
  }

  const toggleTable = (id: string) =>
    setTables((t) => {
      const next = new Set(t)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  async function deleteConversation(id: string) {
    const ok = await dialogs.confirm({
      title: "Delete this conversation for good?",
      description: "Its questions and answers are removed; it still counts in the totals.",
      confirmLabel: "Delete conversation",
      destructive: true,
    })
    if (!ok) return
    try {
      await apiFetch(`/api/metrics/conversations/${encodeURIComponent(id)}`, { method: "DELETE" })
      setOpenId(null)
      setHistory((h) => ({ ...h, items: h.items.filter((c) => c.id !== id) }))
      document.getElementById("conversations-title")?.focus()
      toast.success("Conversation deleted")
      // Topics come from the conversations kept, so they may have changed
      const fresh = await apiFetch<Metrics>(`/api/metrics?${metricsParams(days)}`)
      setData(fresh)
    } catch (err) {
      notifyError(err)
    }
  }

  async function saveTimeSaved(minutes: number | null) {
    const settings = await apiFetch<{ minutes_per_question: number | null }>("/api/metrics/settings", {
      method: "PUT",
      json: { minutes_per_question: minutes },
    })
    setData((d) => {
      if (!d) return d
      const perQuestion = settings.minutes_per_question
      return {
        ...d,
        settings,
        time_saved_minutes: perQuestion ? Math.round(d.totals.answered * perQuestion * 10) / 10 : null,
      }
    })
    setTimeSavedOpen(false)
    toast.success(minutes == null ? "Time-saved estimate removed" : "Time-saved estimate updated")
  }

  const t = data?.totals
  const quiet = data && t ? !(t.loads || t.opens || t.questions) : false
  const zone = String(data?.range.timezone || "").replace(/_/g, " ")

  return (
    <>
      <PageHeader
        id="metrics-title"
        title="Metrics"
        description="How visitors use your assistant: chats, busiest times, topics and tokens."
        actions={
          <>
            <ToggleGroup
              aria-label="Show the last"
              variant="outline"
              value={[String(days)]}
              onValueChange={(v) => v[0] && setDays(Number(v[0]))}
            >
              {[7, 30, 90].map((d) => (
                <ToggleGroupItem key={d} value={String(d)} className="h-9 px-3 text-[13px]">
                  {d} days
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Button variant="ghost" size="lg" onClick={() => void loadMetrics()} disabled={loading}>
              {loading ? <Spinner /> : <RefreshCwIcon aria-hidden="true" />}
              {loading ? "Refreshing…" : "Refresh"}
            </Button>
          </>
        }
      />

      <div
        className={cn("flex flex-col gap-10 px-5 pt-5 pb-16 transition-opacity md:px-8", loading && data && "opacity-60")}
        aria-busy={loading || undefined}
      >
        <p data-settle className="tnum -mb-4 text-[13px] text-sub">
          {data ? `${dateFormat.format(parseDay(data.range.start))} – ${dateFormat.format(parseDay(data.range.end))} · days and hours in ${zone}` : " "}
        </p>

        {quiet ? (
          <Alert data-settle className="border-dashed border-[#5a5d64] bg-transparent">
            <CircleAlertIcon aria-hidden="true" />
            <AlertTitle>No visitors yet in this period.</AlertTitle>
            <AlertDescription className="text-sub">
              <p>
                Once your widget is on a website, page views and chats show up here within a minute.{" "}
                <button type="button" className="text-ink underline underline-offset-3" onClick={() => ws.setTab("embed")}>
                  Set up the widget in Embed
                </button>
              </p>
            </AlertDescription>
          </Alert>
        ) : null}

        <KpiLine data={data} days={days} onEditMinutes={() => setTimeSavedOpen(true)} />

        {/* What to do next comes straight after how it went: the gaps are the one block that asks for action */}
        <Section
          title="Knowledge gaps"
            description="Topics of the questions your assistant couldn't answer. A document that covers one closes the gap."
            actions={
              <Button variant="outline" onClick={() => ws.setTab("kb", { focus: "upload-dropzone" })}>
                <UploadIcon aria-hidden="true" /> Add documents
              </Button>
            }
          >
            {data ? (
              <Gaps
                data={data}
                onSee={(key, spoken) =>
                  showHistory(
                    { show: "unanswered", keyword: { key, label: spoken }, page: null },
                    { message: `Conversations below now show unanswered questions about ${spoken}.` }
                  )
                }
              />
            ) : (
              <PanelSkeleton />
            )}
          </Section>


        <div className="grid gap-x-12 gap-y-14 xl:grid-cols-[minmax(0,1.7fr)_minmax(300px,1fr)]">
          <ChartSection
            id="chats"
            title="Chats per day"
            description={
              data?.peak.day
                ? `Conversations visitors started each day. Busiest: ${dayFormat.format(parseDay(data.peak.day.date))}, with ${plural(data.peak.day.conversations, "chat", "chats")}.`
                : "Conversations visitors started each day."
            }
            table={tables.has("chats")}
            onToggleTable={() => toggleTable("chats")}
          >
            {!data ? (
              <Skeleton className="h-[232px] w-full" />
            ) : tables.has("chats") ? (
              <DataTable
                caption="Chats per day"
                head={["Day", "Chats", "Questions", "Answered from your documents"]}
                rows={data.daily.map((d) => [dayFormat.format(parseDay(d.date)), d.conversations, d.questions, d.answered])}
              />
            ) : !data.peak.day ? (
              <ChartEmpty text="No chats in this period yet." />
            ) : (
              <ChatsChart data={data} />
            )}
          </ChartSection>

          <Section title="Engagement" description="From seeing the chat bubble to asking a question.">
            {data ? <Engagement data={data} onShow={(show) => showHistory({ show })} /> : <PanelSkeleton />}
          </Section>

          <ChartSection
            id="heatmap"
            title="Busiest times"
            description={zone ? `Questions by day of the week and hour, in ${zone}.` : "Questions by day of the week and hour."}
            table={tables.has("heatmap")}
            onToggleTable={() => toggleTable("heatmap")}
          >
            {!data ? (
              <Skeleton className="h-[220px] w-full" />
            ) : tables.has("heatmap") ? (
              <DataTable
                caption="Questions by day and hour"
                head={["Day", ...Array.from({ length: 24 }, (_, h) => hourRange(h))]}
                rows={WEEKDAY_LONG.map((name, d) => [name, ...data.heatmap[d]])}
              />
            ) : !data.peak.hour ? (
              <ChartEmpty text="No questions in this period yet." />
            ) : (
              <Heatmap data={data} />
            )}
            {data?.peak.hour ? (
              <p id="heatmap-peak" className="mt-3 text-[13px] text-sub">
                Busiest: {WEEKDAY_LONG[data.peak.hour.weekday]}, {hourRange(data.peak.hour.hour)}, with{" "}
                {plural(data.peak.hour.questions, "question", "questions")}.
              </p>
            ) : null}
          </ChartSection>

          <Section title="Answer quality" description="How well and how fast your assistant answered visitors.">
            {data ? <Quality data={data} onShow={(show) => showHistory({ show })} /> : <PanelSkeleton />}
          </Section>

          <Section title="What visitors ask about" description="Words and phrases from visitors' questions. Pick one to see those conversations.">
            {data ? (
              <RankList
                emptyText={data.keywords.conversations ? "No topic comes up more than once yet." : "Topics appear here once visitors ask questions."}
                note={
                  data.keywords.items.length
                    ? data.keywords.capped
                      ? `From the latest ${formatCount(data.keywords.conversations)} conversations.`
                      : `From ${plural(data.keywords.conversations, "conversation", "conversations")}. The number is how many mention it.`
                    : ""
                }
                items={data.keywords.items.map((k) => ({ id: k.key, label: k.label, count: k.conversations }))}
                active={history.keyword?.key ?? null}
                onPick={(id, label) =>
                  id
                    ? showHistory({ keyword: { key: id, label }, page: null }, { message: `Conversations below now show the topic ${label}.` })
                    : showHistory({ keyword: null }, { message: "Conversations below show every topic." })
                }
              />
            ) : (
              <PanelSkeleton />
            )}
          </Section>

          <ChartSection
            id="tokens"
            title="Tokens per day"
            description={
              data?.totals.tokens.total
                ? `${formatCount(data.totals.tokens.total)} tokens in this period: visitors ${formatCount(data.totals.tokens.visitors)}, your tests ${formatCount(data.totals.tokens.tests)} (Embed preview ${formatCount(data.totals.tokens.preview)}, Playground ${formatCount(data.totals.tokens.playground)}).` +
                  (data.engagement.tokens_per_conversation != null
                    ? ` About ${formatCount(data.engagement.tokens_per_conversation)} per visitor conversation.`
                    : "")
                : "Tokens the model used for answers."
            }
            table={tables.has("tokens")}
            onToggleTable={() => toggleTable("tokens")}
          >
            <ul className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-sub" aria-label="Legend">
              <li className="inline-flex items-center gap-1.5">
                <span className="size-2.5" style={{ background: "var(--chart-1)" }} aria-hidden="true" />
                Visitors
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className="size-2.5" style={{ background: "var(--chart-2)" }} aria-hidden="true" />
                Your tests in Embed preview and Playground
              </li>
            </ul>
            {!data ? (
              <Skeleton className="h-[232px] w-full" />
            ) : tables.has("tokens") ? (
              <DataTable
                caption="Tokens per day"
                head={["Day", "Visitors", "Your tests", "Total"]}
                rows={data.daily.map((d) => [dayFormat.format(parseDay(d.date)), d.visitor_tokens, d.test_tokens, d.visitor_tokens + d.test_tokens])}
              />
            ) : !data.totals.tokens.total ? (
              <ChartEmpty text="No tokens used in this period yet." />
            ) : (
              <TokensChart data={data} />
            )}
          </ChartSection>

          <Section title="Top pages" description="Pages where visitors started conversations. Pick one to see them.">
            {data ? (
              <RankList
                emptyText="Pages show up here once visitors start conversations."
                note={
                  data.pages.items.length
                    ? `From ${plural(data.pages.conversations, "conversation", "conversations")}. The number is how many started there.`
                    : ""
                }
                items={pageItems(data.pages.items)}
                active={history.page}
                mono
                onPick={(id) =>
                  id
                    ? showHistory({ page: id, keyword: null }, { message: `Conversations below now show those started on ${id}.` })
                    : showHistory({ page: null }, { message: "Conversations below show every page." })
                }
              />
            ) : (
              <PanelSkeleton />
            )}
          </Section>
        </div>

        <Conversations
          history={history}
          moreLoading={moreLoading}
          onShow={(show) => showHistory({ show }, { scroll: false })}
          onClearFocus={() => {
            showHistory({ keyword: null, page: null }, { scroll: false, message: "Conversations below show every topic and page." })
            document.getElementById("conversations-title")?.focus()
          }}
          onOpen={setOpenId}
          onMore={async () => {
            setMoreLoading(true)
            await loadConversations(history, { reset: false, before: history.next })
            setMoreLoading(false)
          }}
        />

        <p className="sr-only" aria-live="polite">
          {live}
        </p>
      </div>

      <ConversationSheet
        id={openId}
        retentionDays={data?.retention_days || 90}
        onClose={() => setOpenId(null)}
        onDelete={deleteConversation}
        onAddDocument={(q) => {
          setOpenId(null)
          ws.setTab("kb", { focus: "dump-content-input", pasteTitle: q })
        }}
      />
      <TimeSavedDialog
        open={timeSavedOpen}
        minutes={data?.settings?.minutes_per_question ?? null}
        onOpenChange={setTimeSavedOpen}
        onSave={saveTimeSaved}
      />
    </>
  )
}

/* -------------------------------------------------------------------------- */
/* KPI figures: a ruled spec line, each figure with its change or its basis   */

function deltaNote(current: number, previous: number, days: number): ReactNode {
  if (!previous) return current ? `None in the previous ${days} days` : " "
  const change = Math.round(((current - previous) / previous) * 100)
  if (change === 0) return `Same as the previous ${days} days`
  const up = change > 0
  return (
    <>
      <span aria-hidden="true">{up ? "▲" : "▼"} </span>
      <span className="sr-only">{up ? "Up " : "Down "}</span>
      {Math.abs(change)}% vs previous {days} days
    </>
  )
}

function KpiLine({ data, days, onEditMinutes }: { data: Metrics | null; days: number; onEditMinutes: () => void }) {
  const t = data?.totals
  const covered = t ? t.answered + t.unanswered : 0
  const rated = t ? t.helpful + t.not_helpful : 0
  const minutes = data?.settings?.minutes_per_question

  const figures: { label: ReactNode; value: number | null; format: (n: number) => string; note: ReactNode; text?: string }[] = data && t
    ? [
        { label: "Conversations", value: t.conversations, format: formatCount, note: deltaNote(t.conversations, data.previous.conversations, days) },
        { label: "Questions asked", value: t.questions, format: formatCount, note: deltaNote(t.questions, data.previous.questions, days) },
        {
          label: "Answered from your documents",
          value: data.engagement.answered_rate == null ? null : data.engagement.answered_rate * 100,
          format: (n) => formatPercent(n / 100),
          note: covered ? `${formatCount(t.answered)} of ${plural(covered, "question", "questions")}` : "No questions yet",
        },
        {
          label: "Rated helpful by visitors",
          value: data.engagement.satisfaction == null ? null : data.engagement.satisfaction * 100,
          format: (n) => formatPercent(n / 100),
          note: rated ? `${formatCount(t.helpful)} of ${plural(rated, "rating", "ratings")}` : "No ratings yet",
        },
        {
          label: (
            <>
              Team time saved <span className="ml-1 rounded-sm border border-hairline px-1 text-[11px] font-semibold tracking-wide text-sub uppercase">estimate</span>
            </>
          ),
          value: null,
          text: minutes ? formatDuration(data.time_saved_minutes) : "—",
          format: String,
          note: minutes ? (
            <>
              {plural(t.answered, "answered question", "answered questions")} × {formatMinutes(minutes)} ·{" "}
              <button type="button" className="text-ink underline underline-offset-3" aria-label="Change the minutes per question" onClick={onEditMinutes}>
                Change
              </button>
            </>
          ) : (
            <button type="button" className="text-ink underline underline-offset-3" onClick={onEditMinutes}>
              Set your minutes per question
            </button>
          ),
        },
        {
          label: "Tokens used",
          value: t.tokens.total,
          format: formatTokens,
          note: `Visitors ${formatTokens(t.tokens.visitors)} · your tests ${formatTokens(t.tokens.tests)}`,
        },
      ]
    : []

  return (
    <dl data-settle className="grid grid-cols-2 border-t border-l border-hairline md:grid-cols-3 2xl:grid-cols-6">
      {data
        ? figures.map((f, i) => <Figure key={i} {...f} />)
        : Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="border-r border-b border-hairline px-4 py-4">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="mt-3 h-6 w-16" />
              <Skeleton className="mt-2 h-3 w-28" />
            </div>
          ))}
    </dl>
  )
}

function Figure({ label, value, format, note, text }: { label: ReactNode; value: number | null; format: (n: number) => string; note: ReactNode; text?: string }) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (value != null) countUp(ref.current, value, format)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  return (
    <div className="min-w-0 border-r border-b border-hairline px-4 py-4">
      <dt className="text-[12px] font-medium text-sub">{label}</dt>
      <dd className="tnum mt-1.5 text-[26px] leading-none font-semibold tracking-tight text-ink">
        <span ref={ref}>{text ?? (value == null ? "—" : format(value))}</span>
      </dd>
      <dd className="mt-2 text-[12px] leading-snug text-sub">{note}</dd>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Charts                                                                     */

function ChartSection({
  id,
  title,
  description,
  table,
  onToggleTable,
  children,
}: {
  id: string
  title: string
  description: string
  table: boolean
  onToggleTable: () => void
  children: ReactNode
}) {
  return (
    <Section
      title={title}
      titleId={`${id}-title`}
      description={description}
      actions={
        <Button variant="ghost" size="sm" aria-pressed={table} onClick={onToggleTable}>
          <TableIcon aria-hidden="true" />
          {table ? "Chart" : "Table"}
        </Button>
      }
    >
      {children}
    </Section>
  )
}

function ChartEmpty({ text }: { text: string }) {
  return <div className="grid h-[180px] place-items-center border-y border-hairline text-[13px] text-sub">{text}</div>
}

function PanelSkeleton() {
  return (
    <div className="space-y-3" aria-hidden="true">
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  )
}

function DataTable({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <div role="region" aria-label={`${caption}, table`} tabIndex={0} className="max-h-[320px] overflow-auto rounded-md border border-hairline">
      <table className="w-full border-collapse text-[13px]">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-panel">
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col" className={cn("border-b border-hairline px-3 py-2 font-semibold whitespace-nowrap text-sub", i ? "text-right" : "text-left")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([first, ...values], r) => (
            <tr key={r} className="border-b border-hairline last:border-0">
              <th scope="row" className="px-3 py-2 text-left font-normal whitespace-nowrap text-ink">
                {first}
              </th>
              {values.map((v, i) => (
                <td key={i} className="tnum px-3 py-2 text-right text-ink">
                  {formatCount(Number(v))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function TipBox({ title, lines }: { title: string; lines: ReactNode[] }) {
  return (
    <div className="min-w-40 rounded-md border border-hairline bg-raised px-3 py-2 text-[12px] shadow-[0_6px_20px_rgb(0_0_0/0.45)]">
      <p className="text-[13px] font-semibold text-ink">{title}</p>
      {lines.map((l, i) => (
        <p key={i} className="mt-0.5 flex items-center gap-1.5 text-sub">
          {l}
        </p>
      ))}
    </div>
  )
}

const axisTick = { fill: "var(--sub)", fontSize: 12, fontFamily: "var(--font-sans)" }

function dayTick(rows: number) {
  return (iso: string) => (rows <= 7 ? weekdayShort.format(parseDay(iso)) : dateFormat.format(parseDay(iso)))
}

function ChatsChart({ data }: { data: Metrics }) {
  const peak = data.peak.day
  const rows = data.daily.map((d) => ({ ...d, peak: peak && d.date === peak.date ? formatCount(d.conversations) : "" }))
  const config: ChartConfig = { conversations: { label: "Chats", color: "var(--chart-1)" } }
  return (
    <div role="group" aria-label="Chats per day, bar chart. Focus the chart and use the left and right arrow keys to read each day, or switch to the table.">
      <ChartContainer config={config} className="aspect-auto h-[232px] w-full">
        <BarChart data={rows} margin={{ top: 22, right: 4, left: -8, bottom: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--hairline)" />
          <XAxis dataKey="date" tickLine={false} axisLine={{ stroke: "#3a3c42" }} tick={axisTick} tickFormatter={dayTick(rows.length)} minTickGap={18} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={axisTick} width={44} tickFormatter={(v) => formatCount(v)} />
          <ChartTooltip
            cursor={{ fill: "var(--raised)" }}
            content={({ active, payload }) => {
              const day = active && payload?.[0]?.payload
              if (!day) return null
              return (
                <TipBox
                  title={plural(day.conversations, "chat", "chats")}
                  lines={[
                    dayFormat.format(parseDay(day.date)),
                    `${plural(day.questions, "question", "questions")}, ${formatCount(day.answered)} answered from your documents`,
                  ]}
                />
              )
            }}
          />
          <Bar dataKey="conversations" fill="var(--color-conversations)" maxBarSize={24} isAnimationActive={!prefersReducedMotion()} animationDuration={250} animationEasing="ease-out">
            <LabelList dataKey="peak" position="top" offset={8} fill="var(--ink)" fontSize={12} fontWeight={600} />
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  )
}

function TokensChart({ data }: { data: Metrics }) {
  const config: ChartConfig = {
    visitor_tokens: { label: "Visitors", color: "var(--chart-1)" },
    test_tokens: { label: "Your tests", color: "var(--chart-2)" },
  }
  return (
    <div role="group" aria-label="Tokens per day, stacked bar chart of visitors and your tests. Focus the chart and use the arrow keys to read each day, or switch to the table.">
      <ChartContainer config={config} className="aspect-auto h-[232px] w-full">
        <BarChart data={data.daily} margin={{ top: 12, right: 4, left: -8, bottom: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="var(--hairline)" />
          <XAxis dataKey="date" tickLine={false} axisLine={{ stroke: "#3a3c42" }} tick={axisTick} tickFormatter={dayTick(data.daily.length)} minTickGap={18} />
          <YAxis tickLine={false} axisLine={false} tick={axisTick} width={44} tickFormatter={(v) => compactFormat.format(v)} />
          <ChartTooltip
            cursor={{ fill: "var(--raised)" }}
            content={({ active, payload }) => {
              const day = active && payload?.[0]?.payload
              if (!day) return null
              return (
                <TipBox
                  title={`${formatCount(day.visitor_tokens + day.test_tokens)} tokens`}
                  lines={[
                    dayFormat.format(parseDay(day.date)),
                    <>
                      <span className="size-2" style={{ background: "var(--chart-1)" }} /> Visitors {formatCount(day.visitor_tokens)}
                    </>,
                    <>
                      <span className="size-2" style={{ background: "var(--chart-2)" }} /> Your tests {formatCount(day.test_tokens)}
                    </>,
                  ]}
                />
              )
            }}
          />
          <Bar dataKey="visitor_tokens" stackId="t" fill="var(--color-visitor_tokens)" maxBarSize={24} isAnimationActive={!prefersReducedMotion()} animationDuration={250} />
          <Bar dataKey="test_tokens" stackId="t" fill="var(--color-test_tokens)" maxBarSize={24} isAnimationActive={!prefersReducedMotion()} animationDuration={250} />
        </BarChart>
      </ChartContainer>
    </div>
  )
}

/* Busiest times: days down and hours across, or (narrow) hours down and days across */
// One blue hue, darkest = fewest questions, lightest = most: the sequential ramp the dataviz
// validator passed for the earlier Metrics (contrast >= 3:1 on the dark ground, monotone lightness)
const HEAT = ["transparent", "#1757ac", "#2370cd", "#338ced", "#6aabf1", "#b6d5f8"]
const HEAT_NARROW = 520

function heatLevel(value: number, max: number) {
  return value ? clamp(Math.ceil((value / max) * 5), 1, 5) : 0
}

function Heatmap({ data }: { data: Metrics }) {
  const wrap = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  const peak = data.peak.hour!
  const [focus, setFocus] = useState<{ d: number; h: number }>({ d: peak.weekday, h: peak.hour })
  const [tip, setTip] = useState<{ d: number; h: number } | null>(null)
  const max = Math.max(...data.heatmap.flat())

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth <= HEAT_NARROW))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  function onKey(e: React.KeyboardEvent) {
    let { d, h } = focus
    const across = narrow ? "d" : "h"
    const steps: Record<string, [string, number]> = {
      ArrowRight: [across, 1],
      ArrowLeft: [across, -1],
      ArrowDown: [narrow ? "h" : "d", 1],
      ArrowUp: [narrow ? "h" : "d", -1],
    }
    if (steps[e.key]) {
      const [axis, by] = steps[e.key]
      if (axis === "d") d += by
      else h += by
    } else if (e.key === "Home" || e.key === "End") {
      const end = e.key === "End"
      if (across === "d") d = end ? 6 : 0
      else h = end ? 23 : 0
    } else if (e.key === "Escape") {
      setTip(null)
      return
    } else return
    e.preventDefault()
    const next = { d: clamp(d, 0, 6), h: clamp(h, 0, 23) }
    setFocus(next)
    setTip(next)
    requestAnimationFrame(() => wrap.current?.querySelector<HTMLElement>(`[data-cell="${next.d}-${next.h}"]`)?.focus())
  }

  const cell = (d: number, h: number) => {
    const value = data.heatmap[d][h]
    const level = heatLevel(value, max)
    const isPeak = peak.weekday === d && peak.hour === h
    return (
      <span
        key={`${d}-${h}`}
        role="gridcell"
        data-cell={`${d}-${h}`}
        tabIndex={focus.d === d && focus.h === h ? 0 : -1}
        aria-label={`${WEEKDAY_LONG[d]}, ${hourRange(h)}: ${plural(value, "question", "questions")}`}
        onFocus={() => setTip({ d, h })}
        onBlur={() => setTip(null)}
        onPointerEnter={() => setTip({ d, h })}
        className={cn(
          "relative aspect-square min-w-0 rounded-[2px] outline-offset-1 focus-visible:outline-2 focus-visible:outline-ink",
          level === 0 && "border border-[#25272b]",
          isPeak && "ring-1 ring-ink ring-offset-1 ring-offset-background"
        )}
        style={{ background: HEAT[level] }}
      >
        {tip && tip.d === d && tip.h === h ? (
          <span className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-20 -translate-x-1/2 whitespace-nowrap" aria-hidden="true">
            <TipBox title={plural(value, "question", "questions")} lines={[`${WEEKDAY_LONG[d]}, ${hourRange(h)}`]} />
          </span>
        ) : null}
      </span>
    )
  }

  const hours = Array.from({ length: 24 }, (_, h) => h)
  const daysIdx = Array.from({ length: 7 }, (_, d) => d)

  return (
    <div ref={wrap} onPointerLeave={() => setTip(null)}>
      <div
        role="grid"
        aria-label="Questions by day and hour"
        aria-describedby="heatmap-peak"
        onKeyDown={onKey}
        className="grid gap-[3px]"
        style={{ gridTemplateColumns: narrow ? "40px repeat(7, minmax(0, 1fr))" : "40px repeat(24, minmax(0, 1fr))" }}
      >
        <div role="row" className="contents">
          {/* The corner keeps its grid cell; only its text is hidden */}
          <span role="columnheader">
            <span className="sr-only">{narrow ? "Hour" : "Day"}</span>
          </span>
          {(narrow ? daysIdx : hours).map((i) => (
            <span key={i} role="columnheader" className="pb-1 text-left text-[11px] whitespace-nowrap text-sub">
              {narrow ? (
                <>
                  <span aria-hidden="true">{WEEKDAY_SHORT[i]}</span>
                  <span className="sr-only">{WEEKDAY_LONG[i]}</span>
                </>
              ) : (
                <>
                  <span aria-hidden="true">{i % 3 ? "" : hourLabel(i)}</span>
                  <span className="sr-only">{hourRange(i)}</span>
                </>
              )}
            </span>
          ))}
        </div>
        {(narrow ? hours : daysIdx).map((r) => (
          <div key={r} role="row" className="contents">
            <span role="rowheader" className="self-center text-[11px] text-sub">
              {narrow ? (
                <>
                  <span aria-hidden="true">{r % 3 ? "" : hourLabel(r)}</span>
                  <span className="sr-only">{hourRange(r)}</span>
                </>
              ) : (
                <>
                  <span aria-hidden="true">{WEEKDAY_SHORT[r]}</span>
                  <span className="sr-only">{WEEKDAY_LONG[r]}</span>
                </>
              )}
            </span>
            {(narrow ? daysIdx : hours).map((c) => (narrow ? cell(c, r) : cell(r, c)))}
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] text-sub" aria-hidden="true">
        <span className="mr-1">Fewer</span>
        {[1, 2, 3, 4, 5].map((l) => (
          <span key={l} className="size-3 rounded-[2px]" style={{ background: HEAT[l] }} />
        ))}
        <span className="ml-1">More</span>
        <span className="ml-4 size-3 rounded-[2px] border border-[#25272b]" />
        <span>None</span>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Lists                                                                      */

function HistoryLink({ count, one, many, show, onShow }: { count: number; one: string; many: string; show: Show; onShow: (s: Show) => void }) {
  if (!count) return <>None</>
  return (
    <button type="button" className="text-ink underline underline-offset-3 hover:no-underline" onClick={() => onShow(show)}>
      {plural(count, one, many)}
    </button>
  )
}

function MiniStats({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="border-t border-hairline">
      {items.map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-4 border-b border-hairline py-2.5">
          <dt className="text-[13px] text-sub">{label}</dt>
          <dd className="tnum text-right text-[14px] font-medium text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Engagement({ data, onShow }: { data: Metrics; onShow: (s: Show) => void }) {
  const t = data.totals
  const e = data.engagement
  const steps = [
    { label: "Saw the chat bubble", value: t.loads, note: "Page views with the widget on them" },
    { label: "Opened the chat", value: t.opens, note: e.open_rate == null ? "" : `${formatPercent(e.open_rate)} of page views` },
    { label: "Asked a question", value: t.conversations, note: e.start_rate == null ? "" : `${formatPercent(e.start_rate)} of opened chats` },
  ]
  const max = Math.max(1, ...steps.map((s) => s.value))
  return (
    <div className="space-y-6">
      <ol className="space-y-4">
        {steps.map((s) => (
          <li key={s.label}>
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="text-ink">{s.label}</span>
              <strong className="tnum text-[15px] font-semibold text-ink">{formatCount(s.value)}</strong>
            </div>
            <div className="mt-1.5 h-2 bg-[#2a2c31]" aria-hidden="true">
              <span className="block h-full bg-[var(--chart-1)]" style={{ width: s.value ? `${Math.max(1, (s.value / max) * 100)}%` : 0 }} />
            </div>
            {s.note ? <p className="mt-1 text-[12px] text-sub">{s.note}</p> : null}
          </li>
        ))}
      </ol>
      <MiniStats
        items={[
          ["Questions per conversation", e.questions_per_conversation == null ? "—" : e.questions_per_conversation.toLocaleString()],
          ["Asked for a person", <HistoryLink count={t.person_requests} one="question" many="questions" show="asked_for_person" onShow={onShow} />],
        ]}
      />
    </div>
  )
}

function Quality({ data, onShow }: { data: Metrics; onShow: (s: Show) => void }) {
  const t = data.totals
  const e = data.engagement
  const fastSeconds = (e.fast_answer_ms || 3000) / 1000
  return (
    <MiniStats
      items={[
        ["Questions it couldn't answer", <HistoryLink count={t.unanswered} one="question" many="questions" show="unanswered" onShow={onShow} />],
        ["Answers rated not helpful", <HistoryLink count={t.not_helpful} one="answer" many="answers" show="not_helpful" onShow={onShow} />],
        ["Answers visitors rated", formatPercent(e.rated_rate)],
        [`Started answering within ${fastSeconds} s`, formatPercent(e.fast_rate)],
        ["Average wait for the first words", formatSeconds(t.avg_wait_ms)],
        ["Answers that failed", t.errors ? plural(t.errors, "answer", "answers") : "None"],
      ]}
    />
  )
}

function Gaps({ data, onSee }: { data: Metrics; onSee: (key: string, spoken: string) => void }) {
  const { items, questions, recent, capped } = data.gaps
  let body: ReactNode
  if (items.length) {
    body = (
      <ol className="grid gap-x-10 border-t border-hairline md:grid-cols-2 xl:grid-cols-3">
        {items.map((item) => {
          const spoken = (item.labels || [item.label]).join(", ")
          return (
            <li key={item.key} className="grid content-start gap-1.5 border-b border-hairline py-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="text-[14px] font-semibold text-ink">
                  <span aria-hidden="true">{item.label}</span>
                  <span className="sr-only">{spoken}</span>
                </span>
                <span className="tnum text-[13px] text-sub">{plural(item.questions, "question", "questions")}</span>
              </div>
              <p className="text-[14px] text-[#c9cad0]">“{item.example}”</p>
              <button
                type="button"
                className="inline-flex w-fit items-center gap-1 text-[13px] text-ink underline underline-offset-3 hover:no-underline"
                aria-label={`See these conversations: unanswered questions about ${spoken}`}
                onClick={() => onSee(item.key, spoken)}
              >
                See these conversations <ArrowRightIcon className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          )
        })}
      </ol>
    )
  } else if (recent.length) {
    // Questions too short to have a topic: show them as asked
    body = (
      <ol className="border-t border-hairline">
        {recent.map((text, i) => (
          <li key={i} className="border-b border-hairline py-3 text-[14px] text-[#c9cad0]">
            “{text}”
          </li>
        ))}
      </ol>
    )
  } else {
    body = (
      <p className="border-y border-hairline py-5 text-[13px] text-sub">
        {!data.totals.questions
          ? "Gaps show up here once visitors ask questions."
          : data.totals.unanswered
            ? "The conversations with questions it couldn't answer have been deleted."
            : "None in this period: your assistant answered every question."}
      </p>
    )
  }
  return (
    <>
      {body}
      {questions ? (
        <p className="mt-2 text-[12px] text-sub">
          From {plural(questions, "question", "questions")} it couldn't answer{capped ? ", in the latest conversations" : ""}.
        </p>
      ) : null}
    </>
  )
}

// One website: show paths alone. Several: keep each page's host.
function pageItems(pages: { page: string; conversations: number }[]) {
  const hosts = new Set(pages.map((p) => p.page.split("/")[0]))
  const host = hosts.size === 1 ? [...hosts][0] : null
  return pages.map((p) => ({ id: p.page, label: host ? p.page.slice(host.length) || "/" : p.page, count: p.conversations, title: p.page }))
}

function RankList({
  items,
  active,
  onPick,
  emptyText,
  note,
  mono,
}: {
  items: { id: string; label: string; count: number; title?: string }[]
  active: string | null
  onPick: (id: string | null, label: string) => void
  emptyText: string
  note: string
  mono?: boolean
}) {
  if (!items.length) return <p className="border-y border-hairline py-5 text-[13px] text-sub">{emptyText}</p>
  const max = Math.max(...items.map((i) => i.count))
  return (
    <>
      <ol className="grid gap-0.5">
        {items.map((item) => {
          const pressed = item.id === active
          return (
            <li key={item.id}>
              <button
                type="button"
                aria-pressed={pressed}
                title={item.title}
                onClick={() => onPick(pressed ? null : item.id, item.label)}
                className={cn(
                  "grid w-full grid-cols-[minmax(0,1fr)_72px_40px] items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-raised",
                  pressed && "bg-raised outline outline-1 -outline-offset-1 outline-ink"
                )}
              >
                <span className={cn("truncate text-[13px] text-ink", mono && "font-mono text-[12.5px]")}>{item.label}</span>
                <span className="h-1.5 bg-[#2a2c31]" aria-hidden="true">
                  <span className="block h-full bg-[var(--chart-1)]" style={{ width: `${(item.count / max) * 100}%` }} />
                </span>
                <span className="tnum text-right text-[13px] text-ink">
                  {formatCount(item.count)}
                  <span className="sr-only">{item.count === 1 ? " conversation" : " conversations"}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
      {note ? <p className="mt-2 text-[12px] text-sub">{note}</p> : null}
    </>
  )
}

/* -------------------------------------------------------------------------- */
/* Conversations                                                              */

function Flags({ c }: { c: ConversationSummary }) {
  const badges: ReactNode[] = []
  if (c.unanswered)
    badges.push(
      <Badge key="u" variant="outline" className="gap-1 border-[#5a5d64] text-ink">
        <CircleAlertIcon /> {formatCount(c.unanswered)} unanswered
      </Badge>
    )
  if (c.not_helpful)
    badges.push(
      <Badge key="n" variant="outline" className="gap-1 border-[#5a5d64] text-ink">
        <ThumbsDownIcon /> {formatCount(c.not_helpful)} not helpful
      </Badge>
    )
  if (c.errors)
    badges.push(
      <Badge key="e" variant="outline" className="gap-1 border-destructive/60 text-destructive">
        <OctagonXIcon /> {formatCount(c.errors)} failed
      </Badge>
    )
  if (c.person_requests)
    badges.push(
      <Badge key="p" variant="outline" className="gap-1 text-ink">
        <UserRoundIcon /> Asked for a person
      </Badge>
    )
  for (const topic of c.topics || [])
    badges.push(
      <Badge key={`t-${topic}`} variant="outline" className="font-normal text-sub">
        {topic}
      </Badge>
    )
  return badges.length ? <div className="flex flex-wrap gap-1">{badges}</div> : null
}

function Conversations({
  history,
  moreLoading,
  onShow,
  onClearFocus,
  onOpen,
  onMore,
}: {
  history: History
  moreLoading: boolean
  onShow: (s: Show) => void
  onClearFocus: () => void
  onOpen: (id: string) => void
  onMore: () => void
}) {
  const columns = useMemo<ColumnDef<DataGridFeatures, ConversationSummary>[]>(
    () => [
      {
        id: "question",
        header: "Question",
        cell: ({ row }) => {
          const c = row.original
          const where = c.page || (c.origin ? originHost(c.origin) : "")
          return (
            <div className="min-w-0 py-0.5">
              <p className="truncate text-[14px] text-ink">{c.first_question || "Conversation"}</p>
              <p className="truncate text-[12px] text-sub">
                {[timeAgo(c.last_at), where, plural(c.questions, "question", "questions")].filter(Boolean).join(" · ")}
              </p>
            </div>
          )
        },
        size: 520,
        meta: { fillWidth: true },
      },
      {
        id: "flags",
        header: "Flags",
        cell: ({ row }) => <Flags c={row.original} />,
        size: 320,
      },
      {
        id: "open",
        header: () => <span className="sr-only">Open</span>,
        cell: ({ row }) => (
          <Button variant="ghost" size="sm" onClick={() => onOpen(row.original.id)} aria-label={`Open the conversation: ${row.original.first_question || "Conversation"}`}>
            Open
          </Button>
        ),
        size: 80,
        meta: { cellClassName: "text-right" },
      },
    ],
    [onOpen]
  )

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: history.items,
    getRowId: (row: ConversationSummary) => row.id,
    state: { pagination: { pageIndex: 0, pageSize: Math.max(20, history.items.length) } },
  })

  const focus = history.keyword ? ["Topic", history.keyword.label] : history.page ? ["Page", history.page] : null
  const narrowed = history.keyword || history.page
  const emptyText = !narrowed
    ? EMPTY_HISTORY[history.show]
    : history.show !== "all"
      ? "No conversations in this period match both filters."
      : history.keyword
        ? "No conversations in this period mention this topic."
        : "No conversations in this period started on this page."

  return (
    <Section
      id="conversations"
      titleId="conversations-title"
      title="Conversations"
      description="What visitors asked and what your assistant answered, newest first."
      actions={
        <ToggleGroup
          aria-label="Show conversations"
          variant="outline"
          value={[history.show]}
          onValueChange={(v) => v[0] && onShow(v[0] as Show)}
          className="flex-wrap"
        >
          <ToggleGroupItem value="all" className="h-8 px-3 text-[13px]">
            All
          </ToggleGroupItem>
          <ToggleGroupItem value="unanswered" className="h-8 px-3 text-[13px]">
            Unanswered
          </ToggleGroupItem>
          <ToggleGroupItem value="not_helpful" className="h-8 px-3 text-[13px]">
            Not helpful
          </ToggleGroupItem>
          <ToggleGroupItem value="asked_for_person" className="h-8 px-3 text-[13px]">
            Asked for a person
          </ToggleGroupItem>
        </ToggleGroup>
      }
    >
      {focus ? (
        <div className="mb-3 flex items-center gap-2 text-[13px]">
          <span className="text-sub">{focus[0]}:</span>
          <strong className={cn("font-medium text-ink", focus[0] === "Page" && "font-mono text-[12.5px]")}>{focus[1]}</strong>
          <Button variant="ghost" size="xs" onClick={onClearFocus}>
            Clear<span className="sr-only"> this filter</span>
          </Button>
        </div>
      ) : null}

      {!history.loaded ? (
        <div className="space-y-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : history.items.length === 0 ? (
        <p className="rounded-md border border-dashed border-hairline px-4 py-8 text-center text-[13px] text-sub">{emptyText}</p>
      ) : (
        <DataGrid
          table={table}
          recordCount={history.items.length}
          onRowClick={(row) => onOpen(row.id)}
          tableLayout={{ rowBorder: true, headerBackground: false, width: "fixed" }}
          tableClassNames={{ bodyRow: "cursor-pointer hover:bg-panel" }}
        >
          <DataGridContainer className="rounded-md border-hairline">
            <DataGridTable />
          </DataGridContainer>
        </DataGrid>
      )}

      {history.next ? (
        <Button variant="outline" className="mt-3 w-full" disabled={moreLoading} onClick={onMore}>
          {moreLoading ? (
            <>
              <Spinner /> Loading…
            </>
          ) : (
            "Show more"
          )}
        </Button>
      ) : null}
      <p className="mt-4 max-w-[64ch] text-[12px] text-sub">
        Visitors' questions and answers are kept for 90 days, then deleted automatically. Deleting a conversation removes it at once, though it still
        counts in the totals above. Mention in your website's privacy policy that chats are stored.
      </p>
    </Section>
  )
}

function MessageMeta({ m }: { m: ConversationMessage }) {
  const items: ReactNode[] = []
  if (m.role === "user") {
    if (m.asked_for_person)
      items.push(
        <Badge key="p" variant="outline" className="gap-1 text-ink">
          <UserRoundIcon /> Asked for a person
        </Badge>
      )
  } else {
    if (m.error)
      items.push(
        <Badge key="e" variant="outline" className="gap-1 border-destructive/60 text-destructive">
          <OctagonXIcon /> The answer failed
        </Badge>
      )
    else if (!m.answered)
      items.push(
        <Badge key="u" variant="outline" className="gap-1 border-[#5a5d64] text-ink">
          <CircleAlertIcon /> Couldn't answer from your documents
        </Badge>
      )
    if (m.rating === "up")
      items.push(
        <Badge key="r" variant="outline" className="gap-1 text-ink">
          <ThumbsUpIcon /> Rated helpful
        </Badge>
      )
    else if (m.rating === "down")
      items.push(
        <Badge key="r" variant="outline" className="gap-1 border-[#5a5d64] text-ink">
          <ThumbsDownIcon /> Rated not helpful
        </Badge>
      )
    if (m.wait_ms != null) items.push(<span key="w">First words after {formatSeconds(m.wait_ms)}</span>)
    if (m.tokens) items.push(<span key="t">{formatCount(m.tokens)} tokens</span>)
  }
  return items.length ? <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-sub">{items}</div> : null
}

function ConversationSheet({
  id,
  retentionDays,
  onClose,
  onDelete,
  onAddDocument,
}: {
  id: string | null
  retentionDays: number
  onClose: () => void
  onDelete: (id: string) => void
  onAddDocument: (question: string) => void
}) {
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [error, setError] = useState("")

  useEffect(() => {
    if (!id) return
    let live = true
    setDetail(null)
    setError("")
    apiFetch<ConversationDetail>(`/api/metrics/conversations/${encodeURIComponent(id)}`)
      .then((c) => live && setDetail(c))
      .catch((err) => live && setError(err instanceof Error ? err.message : String(err)))
    return () => {
      live = false
    }
  }, [id])

  // The messages are a log, not progress: the Timeline's value is 0, so no step reads as
  // "completed" and the line between messages stays a hairline
  const question = detail?.first_question || "Conversation"
  const deleteOn = detail ? new Date(new Date(detail.last_at).getTime() + retentionDays * 86400000) : null

  return (
    <Sheet open={Boolean(id)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full gap-0 border-l border-hairline bg-panel p-0 sm:max-w-xl">
        <SheetHeader className="gap-1 border-b border-hairline px-6 pt-6 pb-4 pr-12">
          <SheetTitle className="display text-[18px] leading-snug font-semibold">
            {question.length > 90 ? `${question.slice(0, 89)}…` : question}
          </SheetTitle>
          <SheetDescription className="text-[13px]">
            {error
              ? error
              : detail
                ? [
                    dateTimeFormat.format(new Date(detail.started_at)),
                    detail.page || (detail.origin ? originHost(detail.origin) : ""),
                    plural(detail.questions, "question", "questions"),
                    deleteOn ? `deleted automatically on ${longDateFormat.format(deleteOn)}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : "Loading…"}
          </SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          {detail ? (
            <Timeline value={0} className="px-6 py-6" aria-label="Messages">
              {detail.messages.map((m, i) => {
                const fromVisitor = m.role === "user"
                const at = m.at ? timeFormat.format(new Date(m.at)) : ""
                return (
                  <TimelineItem key={i} step={i + 1} className="group-data-[orientation=vertical]/timeline:ms-7">
                    <TimelineHeader>
                      <TimelineDate className="text-[12px]">{[fromVisitor ? "Visitor" : "Assistant", at].filter(Boolean).join(" · ")}</TimelineDate>
                    </TimelineHeader>
                    <TimelineIndicator
                      className={cn(
                        "size-3 border-[1.5px] group-data-[orientation=vertical]/timeline:-left-5",
                        fromVisitor ? "border-ink bg-background" : "border-[#9a9ca3] bg-[#9a9ca3]"
                      )}
                    />
                    <TimelineSeparator className="bg-hairline group-data-[orientation=vertical]/timeline:-left-5 group-data-[orientation=vertical]/timeline:translate-y-4" />
                    <TimelineContent className={cn("text-[14px] leading-relaxed", fromVisitor ? "whitespace-pre-wrap text-ink" : "text-[#d6d6d2]")}>
                      {/* Answers are formatted as the widget shows them; visitors' words stay as typed */}
                      {fromVisitor || !m.text ? m.text || "(no text)" : <AnswerText text={m.text} />}
                      <MessageMeta m={m} />
                      {/* An unanswered question opens a to-do; offer the way to finish it */}
                      {!fromVisitor && !m.error && m.answered === false && detail.messages[i - 1]?.role === "user" ? (
                        <button
                          type="button"
                          className="mt-2 inline-flex items-center gap-1 text-[13px] text-ink underline underline-offset-3 hover:no-underline"
                          onClick={() => onAddDocument(detail.messages[i - 1].text || "")}
                        >
                          Add a document that answers this <ArrowRightIcon className="size-3.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </TimelineContent>
                  </TimelineItem>
                )
              })}
            </Timeline>
          ) : !error ? (
            <div className="space-y-3 px-6 py-6">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ) : null}
        </ScrollArea>
        <SheetFooter className="flex-row justify-between border-t border-hairline px-6 py-4">
          <Button variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={!detail} onClick={() => id && onDelete(id)}>
            <Trash2Icon aria-hidden="true" /> Delete conversation
          </Button>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function TimeSavedDialog({
  open,
  minutes,
  onOpenChange,
  onSave,
}: {
  open: boolean
  minutes: number | null
  onOpenChange: (open: boolean) => void
  onSave: (minutes: number | null) => Promise<void>
}) {
  const [value, setValue] = useState<number | null>(minutes)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState<"" | "save" | "clear">("")

  useEffect(() => {
    if (open) {
      setValue(minutes)
      setError("")
    }
  }, [open, minutes])

  async function run(kind: "save" | "clear", m: number | null) {
    setBusy(kind)
    try {
      await onSave(m)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy("")
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (value == null || !Number.isFinite(value) || value < 0.5 || value > 480) {
      setError("Enter the minutes as a number from 0.5 to 480.")
      document.getElementById("minutes-per-question")?.focus()
      return
    }
    void run("save", value)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle className="display text-[18px] font-semibold">Estimate your team's time saved</DialogTitle>
            <DialogDescription id="time-saved-help" className="text-[13px]">
              The estimate is the questions your assistant answered from your documents, times these minutes. Use your own figure, for example from your
              support inbox.
            </DialogDescription>
          </DialogHeader>
          <NumberInput
            id="minutes-per-question"
            label="Minutes your team spends answering one question"
            min={0.5}
            max={480}
            step={0.5}
            value={value}
            onChange={(v) => {
              setValue(v)
              setError("")
            }}
          />
          {error ? (
            <p role="alert" className="text-[13px] text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter className="sm:justify-between">
            {minutes != null ? (
              <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => void run("clear", null)}>
                {busy === "clear" ? <Spinner /> : null}
                Remove the estimate
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={Boolean(busy)} className="font-semibold">
                {busy === "save" ? (
                  <>
                    <Spinner /> Saving…
                  </>
                ) : (
                  "Save"
                )}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
