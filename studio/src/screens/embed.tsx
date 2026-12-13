import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { BanIcon, BotIcon, CheckIcon, ChevronRightIcon, CircleAlertIcon, CircleDotIcon, CirclePauseIcon, CopyIcon, GlobeIcon, InfoIcon, RefreshCwIcon } from "lucide-react"
import { toast } from "sonner"

import { CopyPromptButton } from "@/components/copy-prompt"
import { useDialogs } from "@/components/dialogs"
import { LabelWithHint } from "@/components/fields"
import { PageHeader, SaveBar, Section } from "@/components/shell"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/reui/code-block/code-block"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { apiFetch, notifyError } from "@/lib/api"
import { formatCount, originHost, timeAgo } from "@/lib/format"
import { buildAgentPrompt } from "@/lib/agent-prompt"
import { strikeAndCollapse } from "@/lib/motion"
import { SNIPPET_PLATFORMS, snippetParams } from "@/lib/snippets"
import type { Widget } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useIsMobile } from "@/hooks/use-mobile"
import { useUnsavedGuard, useWorkspace } from "@/state/workspace"
import { SpecLine } from "@/screens/knowledge-base"

function isLoopbackHost(hostname: string) {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    hostname === "0.0.0.0" ||
    /^127(\.\d{1,3}){3}$/.test(hostname)
  )
}

// Saved before the server started refusing it: looks like "allow everything" but matches no website
function isUnusableDomain(entry: string) {
  return entry.split(":")[0] === "0.0.0.0"
}

function describeDomain(entry: string) {
  if (isUnusableDomain(entry)) return "Matches no website. Remove it and add the address from your browser's address bar."
  if (entry.startsWith("*.")) return `${entry.slice(2)} and every subdomain`
  const [host, port] = entry.split(":")
  if (host === "localhost" || /^\d+(\.\d+){3}$/.test(host)) return port ? `Local testing on port ${port}` : "Local testing, any port"
  const also = host.startsWith("www.") ? host.slice(4) : `www.${host}`
  return port ? `Port ${port} only, also ${also}` : `Also ${also}`
}

type Form = {
  title: string
  greeting: string
  accent: string
  accentHex: string
  position: "right" | "left"
  theme: "light" | "dark" | "auto"
  suggestions: string
  showSources: boolean
  folder: string
}

const NONE = "__all__"

function toForm(w: Widget): Form {
  const a = w.appearance
  return {
    title: a.title,
    greeting: a.greeting,
    accent: a.accent_color,
    accentHex: a.accent_color,
    position: a.position,
    theme: a.theme,
    suggestions: (a.suggestions || []).join("\n"),
    showSources: a.show_sources,
    folder: w.scope.folder_path || NONE,
  }
}

/* -------------------------------------------------------------------------- */

export default function EmbedScreen() {
  const ws = useWorkspace()
  const dialogs = useDialogs()
  const [widget, setWidget] = useState<Widget | null>(null)
  const [form, setForm] = useState<Form | null>(null)
  const [platform, setPlatform] = useState("html")
  const [saving, setSaving] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [domainInput, setDomainInput] = useState("")
  const [domainError, setDomainError] = useState("")
  const [previewSrc, setPreviewSrc] = useState("")
  const previewKey = useRef<string | null>(null)
  const widgetRef = useRef<Widget | null>(null)
  widgetRef.current = widget

  const reloadPreview = useCallback((w: Widget | null = widgetRef.current) => {
    if (!w) return
    setPreviewSrc(`/static/widget-preview.html?key=${encodeURIComponent(w.public_key)}&t=${Date.now()}`)
    previewKey.current = w.public_key
  }, [])

  const apply = useCallback(
    (w: Widget, fillForm = false) => {
      setWidget(w)
      if (fillForm) setForm(toForm(w))
      if (previewKey.current !== w.public_key) reloadPreview(w)
    },
    [reloadPreview]
  )

  useEffect(() => {
    apiFetch<Widget>("/api/widget")
      .then((w) => apply(w, true))
      .catch(notifyError)
  }, [apply])

  // Back from pasting the snippet in another tab: show what the website reported meanwhile
  useEffect(() => {
    const onVisible = async () => {
      if (document.visibilityState !== "visible" || !widgetRef.current) return
      try {
        const w = await apiFetch<Widget>("/api/widget")
        if (JSON.stringify(w) !== JSON.stringify(widgetRef.current)) apply(w)
        else setWidget({ ...w })
      } catch {
        // Keep what's on screen; apiFetch already handles a lapsed sign-in
      }
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => document.removeEventListener("visibilitychange", onVisible)
  }, [apply])

  async function patch(body: Record<string, unknown>) {
    const w = await apiFetch<Widget>("/api/widget", { method: "PATCH", json: body })
    apply(w)
    return w
  }

  async function addDomain(value: string) {
    const raw = value.trim()
    if (!raw) {
      setDomainError("Enter a domain, for example acme.com")
      return
    }
    if (!widget) return
    setDomainError("")
    const before = widget.allowed_domains
    try {
      const w = await patch({ allowed_domains: [...before, raw] })
      setDomainInput("")
      const added = w.allowed_domains.find((d) => !before.includes(d))
      toast.success(added ? `${added} can now use the widget` : "That website is already allowed")
    } catch (err) {
      setDomainError(err instanceof Error ? err.message : String(err))
    }
  }

  async function removeDomain(entry: string, row: HTMLElement | null) {
    if (!widget) return
    const last = widget.allowed_domains.length === 1
    const ok = await dialogs.confirm({
      title: `Remove ${entry}?`,
      description: last
        ? "It's your only allowed website, so the widget will stop working everywhere."
        : "The widget will stop working there right away.",
      confirmLabel: "Remove website",
      destructive: true,
    })
    if (!ok) return
    try {
      const next = widget.allowed_domains.filter((d) => d !== entry)
      await strikeAndCollapse(row)
      await patch({ allowed_domains: next })
      toast.success(`Removed ${entry}`)
    } catch (err) {
      if (row) row.classList.remove("struck")
      notifyError(err)
    }
  }

  async function toggleEnabled(enabled: boolean) {
    try {
      await patch({ enabled })
      toast.success(enabled ? "Widget is on" : "Widget paused. It's hidden on every site until you turn it back on.")
    } catch (err) {
      notifyError(err)
    }
  }

  async function save() {
    if (!form || !widget) return
    const suggestions = form.suggestions
      .split("\n")
      .map((q) => q.trim())
      .filter(Boolean)
    if (!form.title.trim()) {
      toast.error("Give the widget a title")
      document.getElementById("widget-title")?.focus()
      return
    }
    if (suggestions.length > 3) {
      toast.error("Add up to 3 suggested questions")
      document.getElementById("widget-suggestions")?.focus()
      return
    }
    const hex = form.accentHex.trim()
    setSaving(true)
    try {
      const w = await patch({
        appearance: {
          title: form.title.trim(),
          greeting: form.greeting.trim(),
          accent_color: /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : form.accent,
          position: form.position,
          theme: form.theme,
          show_sources: form.showSources,
          suggestions,
        },
        scope: { folder_path: form.folder === NONE ? null : form.folder },
      })
      setForm(toForm(w))
      reloadPreview(w)
      toast.success("Widget settings saved")
    } catch (err) {
      notifyError(err)
    } finally {
      setSaving(false)
    }
  }

  async function rotate() {
    const ok = await dialogs.confirm({
      title: "Replace the widget key?",
      description: "The widget stops working on every site until you paste the new snippet. Use it if your key is being misused.",
      confirmLabel: "Replace key",
      destructive: true,
    })
    if (!ok) return
    setRotating(true)
    try {
      const w = await apiFetch<Widget>("/api/widget/rotate-key", { method: "POST" })
      apply(w)
      toast.success("New key created. Paste the updated snippet on your site.")
    } catch (err) {
      notifyError(err)
    } finally {
      setRotating(false)
    }
  }

  const dirty = useMemo(() => Boolean(widget && form && JSON.stringify(toForm(widget)) !== JSON.stringify(form)), [widget, form])
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => (f ? { ...f, [key]: value } : f))
  useUnsavedGuard(dirty, "Embed")

  function discard() {
    if (!widget) return
    setForm(toForm(widget))
    toast("Changes discarded")
  }

  const status = widget
    ? {
        live: { icon: CheckIcon, text: "Live" },
        needs_website: { icon: CircleAlertIcon, text: "Add a website" },
        paused: { icon: CirclePauseIcon, text: "Paused" },
      }[widget.status]
    : null

  return (
    <>
      <PageHeader
        id="embed-title"
        title="Embed"
        description="Add your assistant to your website as a chat bubble. It only works on the sites you allow."
        actions={
          <>
            {dirty ? (
              <span className="stamp text-sub" role="status">
                <CircleDotIcon className="size-3" aria-hidden="true" />
                Unsaved changes
              </span>
            ) : null}
            {dirty ? (
              <Button variant="ghost" size="lg" disabled={!widget || saving} onClick={discard}>
                Discard changes
              </Button>
            ) : null}
            {/* White only while there is something to save: then saving is the next step */}
            <Button
              size="lg"
              variant={dirty || saving ? "default" : "outline"}
              className="font-semibold"
              disabled={!form || saving || !dirty}
              onClick={() => void save()}
            >
              {saving ? (
                <>
                  <Spinner /> Saving…
                </>
              ) : (
                "Save changes"
              )}
            </Button>
          </>
        }
      />

      <div className="flex flex-col gap-10 px-5 pt-6 pb-16 md:px-8">
        <SpecLineStatus
          widget={widget}
          status={status}
          folderLabel={form ? (form.folder === NONE ? null : form.folder) : undefined}
          onToggle={(v) => void toggleEnabled(v)}
          rotating={rotating}
          onRotate={rotate}
        />

        <div className="grid gap-12 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-12">
            <Section
              title="Allowed websites"
              description="The widget only appears on these sites. Requests from anywhere else are refused, even if someone copies your snippet."
            >
              <form
                noValidate
                className="flex flex-wrap gap-2"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault()
                  void addDomain(domainInput)
                }}
              >
                <Input
                  aria-label="Website address"
                  aria-describedby="domain-error"
                  aria-invalid={domainError ? true : undefined}
                  placeholder="acme.com"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={domainInput}
                  onChange={(e) => {
                    setDomainInput(e.target.value)
                    setDomainError("")
                  }}
                  className="h-9 max-w-sm flex-1 font-mono text-[13px]"
                />
                <Button type="submit" variant={widget?.allowed_domains.length ? "outline" : "default"} size="lg" disabled={!widget}>
                  Add website
                </Button>
              </form>
              <p id="domain-error" role="alert" className={cn("mt-2 text-[13px] text-destructive", !domainError && "sr-only")}>
                {domainError}
              </p>

              {!widget ? (
                <div className="mt-4 space-y-2">
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : widget.allowed_domains.length === 0 ? (
                <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-dashed border-[#5a5d64] px-4 py-3.5 text-[14px]">
                  <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                    <CircleAlertIcon className="size-4" aria-hidden="true" /> No websites yet.
                  </span>
                  <span className="text-sub">The widget won't appear anywhere until you add one.</span>
                </div>
              ) : (
                <ul aria-label="Allowed websites" className="mt-4 border-t border-hairline">
                  {widget.allowed_domains.map((entry) => (
                    <DomainRow key={entry} entry={entry} onRemove={removeDomain} />
                  ))}
                </ul>
              )}

              {widget?.blocked_origins?.length ? (
                <div className="mt-8">
                  <h3 className="display text-[15px] font-semibold text-ink">Recently refused</h3>
                  <p className="mt-0.5 text-[13px] text-sub">
                    These sites tried to load your widget. Allow the ones that are yours; anything else is ignored.
                  </p>
                  <ul className="mt-3 border-t border-hairline">
                    {widget.blocked_origins.map((item) => {
                      // Browsers send the origin "null" from a page opened as a file: nothing to allow, so explain instead
                      const fromFile = item.origin === "null"
                      const name = fromFile ? "A page opened from a file (file://)" : item.origin
                      const refused = `Refused ${timeAgo(item.at)}`
                      return (
                        <li key={`${item.origin}-${item.at}`} className="flex items-center gap-3 border-b border-hairline py-3">
                          <span className="stamp flex-none text-sub">
                            <BanIcon className="size-3" aria-hidden="true" /> Refused
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className={cn("truncate text-[14px] text-ink", !fromFile && "font-mono text-[13px]")} title={name}>
                              {name}
                            </p>
                            <p className="text-[12px] text-sub">
                              {fromFile
                                ? `${refused}. Pages opened from a file have no web address. Open yours through a local web server, such as VS Code's Live Server, then allow the address it shows.`
                                : refused}
                            </p>
                          </div>
                          {item.suggested_entry ? (
                            <Button variant="outline" size="sm" aria-label={`Allow ${item.suggested_entry}`} onClick={() => void addDomain(item.suggested_entry!)}>
                              Allow
                            </Button>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                </div>
              ) : null}

              <details className="group mt-6 text-[13px]">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-sub hover:text-ink [&::-webkit-details-marker]:hidden">
                  <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
                  How matching works
                </summary>
                <ul className="mt-3 grid list-disc gap-1.5 pl-5 text-sub marker:text-faint">
                  <li>
                    <code className="font-mono text-ink">acme.com</code> also covers <code className="font-mono text-ink">www.acme.com</code>.
                  </li>
                  <li>
                    <code className="font-mono text-ink">*.acme.com</code> covers acme.com and every subdomain, like{" "}
                    <code className="font-mono text-ink">shop.acme.com</code>.
                  </li>
                  <li>
                    To test on your computer, add your dev server's address, like <code className="font-mono text-ink">localhost:3000</code>.
                  </li>
                  <li>http and https both count. Leave out the port to allow any port.</li>
                </ul>
              </details>
            </Section>

            {form ? (
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault()
                  void save()
                }}
              >
                <Section title="Answers" description="Which documents website visitors get answers from. Keep internal documents in a different folder.">
                  <div className="grid gap-4">
                    <div className="flex flex-col gap-2">
                      <LabelWithHint htmlFor="widget-folder" label="Answer from" />
                      <FolderScopeSelect value={form.folder} onChange={(v) => set("folder", v)} />
                      <p id="widget-folder-note" className="max-w-[72ch] text-[13px] text-sub">
                        Visitors get answers only from this folder and its subfolders.
                      </p>
                      <details className="group text-[13px]">
                        <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-sub hover:text-ink [&::-webkit-details-marker]:hidden">
                          <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
                          What visitors' chats are told
                        </summary>
                        <p className="mt-2 max-w-[72ch] text-sub">
                          Visitors' chats use only your assistant's name, role and tone from Configuration → System prompt, plus your custom
                          instructions in Custom mode. The auto-generated prompt isn't sent, because it describes every folder. If you use Custom
                          mode, keep your instructions free of anything visitors shouldn't see.
                        </p>
                      </details>
                    </div>
                    <Label className="gap-2.5 text-[14px] font-normal text-ink">
                      <Checkbox checked={form.showSources} onCheckedChange={(v) => set("showSources", Boolean(v))} />
                      Show visitors which document each answer came from
                    </Label>
                  </div>
                </Section>
                <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
              </form>
            ) : null}

            <InstallSection widget={widget} platform={platform} onPlatform={setPlatform} />

            {form ? (
              <form
                noValidate
                className="flex flex-col gap-12"
                onSubmit={(e) => {
                  e.preventDefault()
                  void save()
                }}
              >
                <Section title="Appearance" description="How the bubble and chat window look on your site.">
                  <div className="grid gap-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="flex flex-col gap-2">
                        <LabelWithHint htmlFor="widget-title" label="Title" />
                        <Input id="widget-title" maxLength={60} required value={form.title} onChange={(e) => set("title", e.target.value)} className="h-9" />
                      </div>
                      <div className="flex flex-col gap-2">
                        <LabelWithHint htmlFor="widget-accent-hex" label="Accent colour" hint="on your site" />
                        <div className="flex gap-2">
                          <input
                            type="color"
                            aria-label="Pick accent colour"
                            value={/^#[0-9a-f]{6}$/i.test(form.accent) ? form.accent : "#000000"}
                            onChange={(e) => setForm((f) => (f ? { ...f, accent: e.target.value, accentHex: e.target.value } : f))}
                            className="h-9 w-12 flex-none cursor-pointer rounded-md border border-input bg-transparent p-1"
                          />
                          <Input
                            id="widget-accent-hex"
                            maxLength={7}
                            spellCheck={false}
                            autoComplete="off"
                            value={form.accentHex}
                            onChange={(e) => {
                              const hex = e.target.value.trim()
                              setForm((f) => (f ? { ...f, accentHex: e.target.value, accent: /^#[0-9a-f]{6}$/i.test(hex) ? hex.toLowerCase() : f.accent } : f))
                            }}
                            className="h-9 font-mono text-[13px]"
                          />
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-col gap-2">
                      <LabelWithHint htmlFor="widget-greeting" label="Greeting" hint="the first message visitors see" />
                      <Textarea id="widget-greeting" maxLength={300} rows={2} value={form.greeting} onChange={(e) => set("greeting", e.target.value)} />
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <SimpleSelect
                        id="widget-position"
                        label="Position"
                        value={form.position}
                        onChange={(v) => set("position", v)}
                        options={[
                          { value: "right", label: "Bottom right" },
                          { value: "left", label: "Bottom left" },
                        ]}
                      />
                      <SimpleSelect
                        id="widget-theme"
                        label="Theme"
                        value={form.theme}
                        onChange={(v) => set("theme", v)}
                        options={[
                          { value: "light", label: "Light" },
                          { value: "dark", label: "Dark" },
                          { value: "auto", label: "Match the visitor's device" },
                        ]}
                      />
                    </div>
                    <div className="flex flex-col gap-2">
                      <LabelWithHint htmlFor="widget-suggestions" label="Suggested questions" hint="one per line, up to 3" />
                      <Textarea
                        id="widget-suggestions"
                        rows={3}
                        placeholder={"What are your opening hours?\nDo you ship internationally?"}
                        value={form.suggestions}
                        onChange={(e) => set("suggestions", e.target.value)}
                      />
                    </div>
                  </div>
                </Section>

                <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
              </form>
            ) : null}
          </div>

          <aside aria-labelledby="preview-title" className="min-w-0">
            <div className="xl:sticky xl:top-6">
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <h2 id="preview-title" className="display text-[18px] font-semibold text-ink">
                    Preview
                  </h2>
                  <p className="mt-0.5 text-[13px] text-sub">Your saved settings on a sample page. Click the bubble to chat.</p>
                </div>
                <Tooltip>
                  <TooltipTrigger render={<Button variant="outline" size="icon" aria-label="Reload preview" onClick={() => reloadPreview()} />}>
                    <RefreshCwIcon />
                  </TooltipTrigger>
                  <TooltipContent>Reload preview</TooltipContent>
                </Tooltip>
              </div>
              <div className="overflow-hidden rounded-md border border-hairline bg-panel">
                {previewSrc ? (
                  <iframe title="Widget preview on a sample website" src={previewSrc} className="block h-[560px] w-full bg-white" />
                ) : (
                  <Skeleton className="h-[560px] w-full rounded-none" />
                )}
              </div>
              <p className="mt-2 text-[12px] text-sub">Only you can use this preview. It works while the widget is off and before you add a website.</p>
            </div>
          </aside>
        </div>
      </div>
      <SaveBar dirty={dirty} busy={saving ? "save" : ""} onSave={() => void save()} onDiscard={discard} />
    </>
  )

}

function DomainRow({ entry, onRemove }: { entry: string; onRemove: (entry: string, row: HTMLElement | null) => void }) {
  const ref = useRef<HTMLLIElement>(null)
  const unusable = isUnusableDomain(entry)
  return (
    <li ref={ref} className="flex items-center gap-3 overflow-hidden border-b border-hairline py-3">
      <GlobeIcon className="size-4 flex-none text-sub" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-[13px] text-ink" title={entry}>
          {entry}
        </p>
        <p className={cn("text-[12px]", unusable ? "text-destructive" : "text-sub")}>{describeDomain(entry)}</p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="text-sub hover:text-destructive focus-visible:text-destructive"
        aria-label={`Remove ${entry}`}
        onClick={() => onRemove(entry, ref.current)}
      >
        Remove
      </Button>
    </li>
  )
}

function SpecLineStatus({
  widget,
  status,
  folderLabel,
  onToggle,
  rotating,
  onRotate,
}: {
  widget: Widget | null
  status: { icon: typeof CheckIcon; text: string } | null | undefined
  /** the saved answer folder: null for every document, undefined while loading */
  folderLabel: string | null | undefined
  onToggle: (enabled: boolean) => void
  rotating: boolean
  onRotate: () => void
}) {
  const ws = useWorkspace()
  const StatusIcon = status?.icon
  const savedFolder = widget ? widget.scope?.folder_path || null : folderLabel
  return (
    <SpecLine
      items={[
        {
          label: "Status",
          value:
            widget && status && StatusIcon ? (
              <span className="inline-flex items-center gap-1.5">
                <StatusIcon className="size-[18px]" aria-hidden="true" />
                {status.text}
              </span>
            ) : null,
          // The kill switch sits with the status it changes; it applies at once, so it stays out of the save group
          action: (
            <div className="grid gap-1">
              <Label className="w-fit gap-2 text-[13px] font-normal text-ink">
                <Switch
                  checked={widget?.enabled ?? false}
                  disabled={!widget}
                  aria-describedby="widget-on-note"
                  onCheckedChange={(v) => onToggle(Boolean(v))}
                />
                Widget on
              </Label>
              <span id="widget-on-note" className="text-[12px] text-sub">
                Applies at once, no saving needed
              </span>
            </div>
          ),
        },
        {
          label: "Answers from",
          value: !widget ? null : savedFolder ? (
            <span className="inline-flex max-w-full items-center gap-2">
              <span className="size-3 flex-none" style={{ background: ws.folderColour(savedFolder) }} aria-hidden="true" />
              <span className="truncate font-mono text-[15px] font-normal">{savedFolder}</span>
            </span>
          ) : (
            "All documents"
          ),
          title: savedFolder || undefined,
        },
        {
          label: "Last loaded on",
          value: widget ? (widget.last_seen?.origin ? originHost(widget.last_seen.origin) : "Not installed yet") : null,
          mono: Boolean(widget?.last_seen?.origin),
          title: widget?.last_seen?.origin ? originHost(widget.last_seen.origin) : undefined,
          note: widget?.last_seen?.at ? timeAgo(widget.last_seen.at) : undefined,
        },
        {
          label: "Widget key",
          value: widget ? widget.public_key : null,
          mono: true,
          title: widget?.public_key,
          action: (
            <button
              type="button"
              disabled={!widget || rotating}
              onClick={onRotate}
              className="inline-flex items-center gap-1.5 rounded-sm text-[13px] text-sub underline underline-offset-3 hover:text-destructive disabled:no-underline disabled:opacity-60"
            >
              {rotating ? <Spinner className="size-3.5" /> : null}
              {rotating ? "Replacing…" : "Replace key"}
            </button>
          ),
        },
      ]}
    />
  )
}

function SimpleSelect<T extends string>({
  id,
  label,
  value,
  onChange,
  options,
}: {
  id: string
  label: string
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string }[]
}) {
  return (
    <div className="flex flex-col gap-2">
      <LabelWithHint htmlFor={id} label={label} />
      <Select items={options} value={value} onValueChange={(v) => v != null && onChange(v as T)}>
        <SelectTrigger id={id} className="h-9 w-full rounded-md">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function FolderScopeSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ws = useWorkspace()
  // The saved folder may have been renamed or deleted since
  const missing = value !== NONE && !ws.folders.includes(value)
  const items = [
    { value: NONE, label: "All documents" },
    ...(missing ? [{ value, label: `${value} (not found)` }] : []),
    ...ws.folders.map((f) => ({ value: f, label: f })),
  ]
  return (
    <Select items={items} value={value} onValueChange={(v) => onChange(String(v ?? NONE))}>
      <SelectTrigger id="widget-folder" aria-describedby="widget-folder-note" className="h-9 w-full max-w-md rounded-md">
        {/* The chosen folder keeps its colour here too, as in the Knowledge base and Playground */}
        <SelectValue>
          {(v: string) =>
            v === NONE || !v ? (
              "All documents"
            ) : (
              <span className="flex min-w-0 items-center gap-2">
                <span className="size-2.5 flex-none" style={{ background: ws.folderColour(v) }} aria-hidden="true" />
                <span className="truncate font-mono text-[13px]">{missing && v === value ? `${v} (not found)` : v}</span>
              </span>
            )
          }
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {items.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.value !== NONE ? <span className="size-2.5 flex-none" style={{ background: ws.folderColour(o.value) }} aria-hidden="true" /> : null}
            <span className={o.value !== NONE ? "font-mono text-[13px]" : undefined}>{o.label}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function InstallSection({
  widget,
  platform,
  onPlatform,
}: {
  widget: Widget | null
  platform: string
  onPlatform: (id: string) => void
}) {
  const params = widget ? snippetParams(widget, location.href) : null
  const current = SNIPPET_PLATFORMS.find((p) => p.id === platform) || SNIPPET_PLATFORMS[0]
  const code = params ? current.code(params) : ""
  const local = widget
    ? [widget.script_url, widget.api_base].map((u) => new URL(u, location.href)).find((u) => isLoopbackHost(u.hostname))
    : undefined
  const cspHost = widget ? new URL(widget.script_url, location.href).origin : "this server"
  // Seven tabs don't fit a phone: a select names the choice instead of hiding it off the edge
  const isMobile = useIsMobile()

  return (
    <Section
      title="Install on your website"
      description="Paste it once. Settings you save here and documents you add apply automatically, without pasting again."
    >
      {local ? (
        <Alert className="mb-4 border-hairline bg-panel">
          <InfoIcon aria-hidden="true" />
          <AlertTitle>For testing on this computer only.</AlertTitle>
          <AlertDescription className="text-sub">
            <p className="max-w-[65ch]">
              This snippet loads Paviq from <code className="font-mono text-ink">{local.host}</code>, an address that means "this computer" to every
              browser, so your visitors can't reach it. Run Paviq at a public https address before you add the snippet to a live website.
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      {isMobile ? (
        <div className="max-w-xs">
          <SimpleSelect
            id="install-platform"
            label="Your platform"
            value={platform}
            onChange={(v) => onPlatform(v)}
            options={SNIPPET_PLATFORMS.map((p) => ({ value: p.id, label: p.label }))}
          />
        </div>
      ) : (
      <Tabs value={platform} onValueChange={(v) => onPlatform(String(v))} className="gap-0">
        <div className="overflow-x-auto border-b border-hairline">
          <TabsList variant="line" aria-label="Install instructions by platform" className="h-10 w-max gap-1 p-0">
            {SNIPPET_PLATFORMS.map((p) => (
              <TabsTrigger key={p.id} value={p.id} className="my-1 h-8 flex-none rounded-[4px] px-2.5 text-[13px] after:hidden">
                {p.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      </Tabs>
      )}

      <p className="mt-4 mb-3 max-w-[76ch] text-[13px] text-sub">{current.where}</p>

      {params ? (
        <CodeBlock
          key={`${platform}-${params.key}`}
          code={code}
          language={current.lang}
          themes={{ light: "css-variables", dark: "css-variables" }}
          wrap
          className="rounded-md border border-hairline bg-[#0f1011]"
        >
          <CodeBlockHeader className="border-hairline bg-panel">
            <CodeBlockTitle className="text-sub">{current.file || "Script tag"}</CodeBlockTitle>
            <CodeBlockCopyButton
              className="ml-auto"
              variant="outline"
              size="sm"
              alwaysVisible
              labels={{ copy: "Copy snippet", copied: "Copied" }}
              onCopy={() => toast.success("Snippet copied")}
              onCopyError={() => toast.error("Your browser blocked copying. Select the code and press Ctrl+C.")}
            >
              <CopyIcon /> Copy
            </CodeBlockCopyButton>
          </CodeBlockHeader>
          <CodeBlockContent />
        </CodeBlock>
      ) : (
        <Skeleton className="h-28 w-full" />
      )}

      {/* For site builders working through an AI coding tool: the same install, as instructions it can follow */}
      {params && widget ? (
        <div className="mt-4 flex flex-col gap-3 rounded-md border border-hairline px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <BotIcon aria-hidden="true" className="mt-0.5 size-4 flex-none text-sub" />
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-ink">Building with an AI coding tool?</p>
              <p className="mt-0.5 max-w-[64ch] text-[13px] text-sub">
                Copy a prompt for Claude Code, Cursor or Codex. It says what Paviq is and installs this {current.label} snippet with your key.
              </p>
            </div>
          </div>
          <CopyPromptButton
            className="flex-none self-start sm:self-auto"
            getPrompt={() =>
              buildAgentPrompt({
                params,
                origin: location.origin,
                platform: current,
                allowedDomains: widget.allowed_domains,
                paused: !widget.enabled,
              })
            }
          />
        </div>
      ) : null}

      <p className="mt-3 text-[13px] text-sub">
        Does your site set a Content-Security-Policy? Allow <code className="font-mono text-ink">{cspHost}</code> in{" "}
        <code className="font-mono text-ink">script-src</code> and <code className="font-mono text-ink">connect-src</code>.
      </p>

    </Section>
  )
}
