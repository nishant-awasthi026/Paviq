import { useEffect, useMemo, useState } from "react"
import { ChevronRightIcon, CircleDotIcon, InfoIcon, SparklesIcon } from "lucide-react"
import { toast } from "sonner"

import { ChoiceInput, LabelWithHint, NumberInput } from "@/components/fields"
import { PageHeader, SaveBar, Section } from "@/components/shell"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { apiFetch, notifyError } from "@/lib/api"
import type { RagConfig } from "@/lib/types"
import { useUnsavedGuard, useWorkspace } from "@/state/workspace"

type Draft = {
  strategy: RagConfig["chunking"]["strategy"]
  chunkSize: number | null
  chunkOverlap: number | null
  minChunk: number | null
  maxChunk: number | null
  embedding: string
  llm: string
  temperature: number | null
  maxTokens: number | null
  retrieval: RagConfig["retrieval"]["strategy"]
  topK: number | null
  topP: number | null
  maxCandidates: number | null
  threshold: number | null
  dedupe: boolean
  subfolders: boolean
  mode: "auto" | "custom"
  name: string
  role: string
  tone: string
  instructions: string
}

function toDraft(cfg: RagConfig): Draft {
  const ret = cfg.retrieval || ({} as RagConfig["retrieval"])
  const sp = cfg.system_prompt || ({} as RagConfig["system_prompt"])
  return {
    strategy: cfg.chunking?.strategy || "recursive",
    chunkSize: cfg.chunking?.chunk_size ?? 500,
    chunkOverlap: cfg.chunking?.chunk_overlap ?? 50,
    minChunk: cfg.chunking?.min_chunk_size ?? 100,
    maxChunk: cfg.chunking?.max_chunk_size ?? 1000,
    embedding: cfg.embedding_model || "all-MiniLM-L6-v2",
    llm: cfg.llm_model || "qwen/qwen3.8-27b",
    temperature: cfg.temperature ?? 0.3,
    maxTokens: cfg.max_tokens ?? 1024,
    retrieval: ret.strategy || "top_k",
    topK: ret.top_k ?? 5,
    topP: ret.top_p ?? 0.85,
    maxCandidates: ret.max_candidates ?? 50,
    threshold: ret.score_threshold ?? null,
    dedupe: ret.deduplicate ?? true,
    subfolders: ret.include_subfolders ?? true,
    mode: sp.mode || "auto",
    name: sp.name || "PAVIQ Assistant",
    role: sp.role || "Knowledge Base Assistant",
    tone: sp.tone || "professional",
    instructions: sp.custom_instructions || "",
  }
}

function toPayload(d: Draft) {
  const retrieval: Record<string, unknown> = {
    strategy: d.retrieval,
    max_candidates: Number(d.maxCandidates),
    deduplicate: d.dedupe,
    include_subfolders: d.subfolders,
    // Send null for a blank field: config saves are partial, so leaving it out would keep the old value
    score_threshold: d.threshold == null ? null : Number(d.threshold),
  }
  if (d.retrieval === "top_k" || d.retrieval === "both") retrieval.top_k = Number(d.topK)
  if (d.retrieval === "top_p" || d.retrieval === "both") retrieval.top_p = Number(d.topP)
  return {
    chunking: {
      strategy: d.strategy,
      chunk_size: Number(d.chunkSize),
      chunk_overlap: Number(d.chunkOverlap),
      min_chunk_size: Number(d.minChunk),
      max_chunk_size: Number(d.maxChunk),
    },
    embedding_model: d.embedding,
    llm_model: d.llm.trim(),
    temperature: Number(d.temperature),
    max_tokens: Number(d.maxTokens),
    retrieval,
    system_prompt: {
      mode: d.mode,
      name: d.name.trim(),
      role: d.role.trim(),
      tone: d.tone.trim(),
      custom_instructions: d.instructions.trim() || null,
    },
  }
}

export default function ConfigurationScreen() {
  const { config, options, setConfig, loadConfig } = useWorkspace()
  const [draft, setDraft] = useState<Draft | null>(config ? toDraft(config) : null)
  const [resolved, setResolved] = useState(config?.resolved_system_prompt || "")
  const [busy, setBusy] = useState<"" | "save" | "discard" | "generate">("")

  useEffect(() => {
    if (config && !draft) {
      setDraft(toDraft(config))
      setResolved(config.resolved_system_prompt || "")
    }
  }, [config, draft])

  const dirty = useMemo(
    () => Boolean(config && draft && JSON.stringify(toDraft(config)) !== JSON.stringify(draft)),
    [config, draft]
  )

  const [advancedOpen, setAdvancedOpen] = useState(false)
  useUnsavedGuard(dirty, "Configuration")

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d))

  async function save(quiet = false) {
    if (!draft) return null
    const updated = await apiFetch<RagConfig>("/api/rag/config", { method: "PUT", json: toPayload(draft) })
    setConfig(updated)
    setDraft(toDraft(updated))
    setResolved(updated.resolved_system_prompt || "")
    if (!quiet) toast.success("Settings saved")
    return updated
  }

  async function onSave() {
    setBusy("save")
    try {
      await save()
    } catch (err) {
      notifyError(err)
    } finally {
      setBusy("")
    }
  }

  async function onDiscard() {
    setBusy("discard")
    try {
      const cfg = await loadConfig()
      if (cfg) {
        setDraft(toDraft(cfg))
        setResolved(cfg.resolved_system_prompt || "")
      }
      toast("Changes discarded")
    } catch (err) {
      notifyError(err)
    } finally {
      setBusy("")
    }
  }

  async function onGenerate() {
    setBusy("generate")
    try {
      // Save the current name, role and tone first so the generated prompt uses them
      await save(true)
      const res = await apiFetch<{ system_prompt: string; llm_used: boolean }>("/api/rag/system-prompt/auto-generate", {
        method: "POST",
        json: { save: true },
      })
      set("mode", "auto")
      setResolved(res.system_prompt || "")
      await loadConfig().then((cfg) => cfg && setDraft(toDraft(cfg)))
      toast.success(
        res.llm_used
          ? "System prompt generated from your documents"
          : "System prompt generated from a template (the language model was unavailable)"
      )
    } catch (err) {
      notifyError(err)
    } finally {
      setBusy("")
    }
  }

  const models = options?.embedding_models || []

  return (
    <>
      <PageHeader
        id="config-title"
        title="Configuration"
        description="How the assistant sounds and how it finds passages. The models and document splitting sit under Advanced."
        actions={
          <>
            {dirty ? (
              <span className="stamp mr-1 text-sub" role="status">
                <CircleDotIcon className="size-3" aria-hidden="true" />
                Unsaved changes
              </span>
            ) : null}
            {dirty || busy === "discard" ? (
              <Button variant="ghost" size="lg" onClick={onDiscard} disabled={Boolean(busy)}>
                {busy === "discard" ? <Spinner /> : null}
                Discard changes
              </Button>
            ) : null}
            {/* White only while there is something to save: then saving is the next step */}
            <Button
              size="lg"
              variant={dirty || busy === "save" ? "default" : "outline"}
              className="font-semibold"
              onClick={onSave}
              disabled={Boolean(busy) || !draft || !dirty}
            >
              {busy === "save" ? (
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

      <div className="flex flex-col px-5 pt-7 pb-16 md:px-8">
        {!draft ? (
          <div className="grid gap-10 lg:grid-cols-2" aria-busy="true">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="space-y-3">
                <Skeleton className="h-5 w-32" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ))}
          </div>
        ) : (
          /* Ordered by how much each setting matters to the owner: the voice first, the machinery last and folded */
          <form
            className="flex flex-col gap-12"
            onSubmit={(e) => {
              e.preventDefault()
              void onSave()
            }}
          >
            <Section
              title="System prompt"
              description="Who the assistant is and how it answers."
              actions={
                <Button type="button" variant="outline" onClick={onGenerate} disabled={Boolean(busy)}>
                  {busy === "generate" ? <Spinner /> : <SparklesIcon aria-hidden="true" />}
                  {busy === "generate" ? "Generating…" : "Generate from documents"}
                </Button>
              }
            >
              <div className="grid gap-x-12 gap-y-6 lg:grid-cols-2">
                <div className="grid content-start gap-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="flex flex-col gap-2">
                      <LabelWithHint htmlFor="cfg-prompt-name" label="Assistant name" />
                      <Input id="cfg-prompt-name" required value={draft.name} onChange={(e) => set("name", e.target.value)} className="h-9" />
                    </div>
                    <div className="flex flex-col gap-2">
                      <LabelWithHint htmlFor="cfg-prompt-tone" label="Tone" />
                      <Input id="cfg-prompt-tone" required placeholder="e.g. friendly" value={draft.tone} onChange={(e) => set("tone", e.target.value)} className="h-9" />
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    <LabelWithHint htmlFor="cfg-prompt-role" label="Role" />
                    <Input id="cfg-prompt-role" required value={draft.role} onChange={(e) => set("role", e.target.value)} className="h-9" />
                  </div>
                  <div className="flex flex-col gap-2">
                    <LabelWithHint htmlFor="cfg-prompt-instructions" label="Custom instructions" hint="Optional" />
                    <Textarea
                      id="cfg-prompt-instructions"
                      rows={4}
                      placeholder="e.g. If the answer isn't in the documents, say so and suggest contacting support."
                      value={draft.instructions}
                      onChange={(e) => set("instructions", e.target.value)}
                    />
                  </div>
                </div>
                <div className="grid content-start gap-4">
                  <div className="flex flex-col gap-2">
                    <span id="cfg-prompt-mode-label" className="text-[13px] font-medium text-ink">
                      Mode
                    </span>
                    <ToggleGroup
                      aria-labelledby="cfg-prompt-mode-label"
                      aria-describedby="cfg-prompt-mode-note"
                      value={[draft.mode]}
                      onValueChange={(v) => v[0] && set("mode", v[0] as Draft["mode"])}
                      variant="outline"
                      className="w-full sm:max-w-xs"
                    >
                      <ToggleGroupItem value="auto" className="h-9 flex-1">
                        Auto
                      </ToggleGroupItem>
                      <ToggleGroupItem value="custom" className="h-9 flex-1">
                        Custom
                      </ToggleGroupItem>
                    </ToggleGroup>
                    <p id="cfg-prompt-mode-note" className="text-[12px] text-sub">
                      {draft.mode === "auto"
                        ? "Auto builds the prompt from your documents and the fields beside it."
                        : "Custom uses your instructions as they are."}
                    </p>
                  </div>
                  <div className="flex flex-col gap-2">
                    <span id="cfg-resolved-prompt-label" className="flex items-baseline gap-2 text-[13px] font-medium text-ink">
                      Resulting prompt <span className="text-[12px] font-normal text-sub">what the assistant is told</span>
                    </span>
                    {/* Read-only text is shown as text, not as a field that looks editable */}
                    <pre
                      tabIndex={0}
                      aria-labelledby="cfg-resolved-prompt-label"
                      className="max-h-64 overflow-y-auto rounded-md border border-hairline px-3.5 py-3 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap text-sub"
                    >
                      {resolved || "Save once to see the prompt."}
                    </pre>
                  </div>
                </div>
              </div>
            </Section>

            <Section title="Retrieval" description="How many passages it reads before it answers.">
              <div className="grid gap-x-12 gap-y-4 lg:grid-cols-2">
                <div className="grid content-start gap-4">
                  <ChoiceInput
                    id="cfg-retrieval-strategy"
                    label="Strategy"
                    value={draft.retrieval}
                    onChange={(v) => set("retrieval", v)}
                    options={[
                      { value: "top_k", label: "Top-k: a fixed number of passages" },
                      { value: "top_p", label: "Top-p: passages up to a share of total relevance" },
                      { value: "both", label: "Both: top-p, capped at top-k" },
                    ]}
                  />
                  <div className="grid gap-4 sm:grid-cols-2">
                    {draft.retrieval !== "top_p" ? (
                      <NumberInput id="cfg-top-k" label="Top-k" min={1} max={100} value={draft.topK} onChange={(v) => set("topK", v)} />
                    ) : null}
                    {draft.retrieval !== "top_k" ? (
                      <NumberInput id="cfg-top-p" label="Top-p" hint="0.01–1" min={0.01} max={1} step={0.05} value={draft.topP} onChange={(v) => set("topP", v)} />
                    ) : null}
                  </div>
                </div>
                <div className="grid content-start gap-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <NumberInput id="cfg-max-candidates" label="Max candidates" min={1} max={500} step={5} value={draft.maxCandidates} onChange={(v) => set("maxCandidates", v)} />
                    <NumberInput id="cfg-score-threshold" label="Score threshold" hint="Optional" min={0} max={1} step={0.05} placeholder="e.g. 0.25" value={draft.threshold} onChange={(v) => set("threshold", v)} />
                  </div>
                  <div className="grid gap-3 pt-1">
                    <Label className="gap-2.5 text-[14px] font-normal text-ink">
                      <Checkbox checked={draft.dedupe} onCheckedChange={(v) => set("dedupe", Boolean(v))} />
                      Remove duplicate passages
                    </Label>
                    <Label className="gap-2.5 text-[14px] font-normal text-ink">
                      <Checkbox checked={draft.subfolders} onCheckedChange={(v) => set("subfolders", Boolean(v))} />
                      Include subfolders when a folder is selected
                    </Label>
                  </div>
                </div>
              </div>
            </Section>

            <details
              data-settle
              id="cfg-advanced"
              className="group border-t border-hairline pt-5"
              open={advancedOpen}
              onToggle={(e) => setAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}
            >
              <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm [&::-webkit-details-marker]:hidden">
                <ChevronRightIcon className="size-4 text-sub transition-transform group-open:rotate-90" aria-hidden="true" />
                <span className="display text-[18px] font-semibold text-ink">Advanced</span>
                <span className="text-[13px] text-sub">how documents are split, and the models</span>
              </summary>

              <div className="mt-6 flex flex-col gap-10">
                <Alert className="border-hairline bg-panel">
                  <InfoIcon aria-hidden="true" />
                  <AlertTitle>Chunking and embedding changes apply to new uploads.</AlertTitle>
                  <AlertDescription className="text-sub">
                    <p>Use Reindex all in the Knowledge base to apply them to documents you've already added.</p>
                  </AlertDescription>
                </Alert>

                <div className="grid gap-x-12 gap-y-12 lg:grid-cols-2">
                  <Section title="Chunking" description="How each document is split into passages before it's embedded.">
                    <div className="grid gap-4">
                      <ChoiceInput
                        id="cfg-chunk-strategy"
                        label="Strategy"
                        value={draft.strategy}
                        onChange={(v) => set("strategy", v)}
                        options={[
                          { value: "fixed", label: "Fixed size" },
                          { value: "recursive", label: "Recursive" },
                          { value: "semantic", label: "Semantic" },
                          { value: "late", label: "Late chunking" },
                          { value: "agentic", label: "Agentic (uses the language model)" },
                        ]}
                      />
                      <div className="grid gap-4 sm:grid-cols-2">
                        <NumberInput id="cfg-chunk-size" label="Chunk size" hint="characters" min={50} max={8000} step={50} value={draft.chunkSize} onChange={(v) => set("chunkSize", v)} />
                        <NumberInput id="cfg-chunk-overlap" label="Overlap" hint="characters" min={0} max={2000} step={10} value={draft.chunkOverlap} onChange={(v) => set("chunkOverlap", v)} />
                      </div>
                      {/* Only semantic chunking reads these, so they appear only for it */}
                      {draft.strategy === "semantic" ? (
                        <div className="grid gap-4 sm:grid-cols-2">
                          <NumberInput id="cfg-min-chunk-size" label="Min chunk size" hint="characters" min={20} max={4000} step={10} value={draft.minChunk} onChange={(v) => set("minChunk", v)} />
                          <NumberInput id="cfg-max-chunk-size" label="Max chunk size" hint="characters" min={50} max={8000} step={50} value={draft.maxChunk} onChange={(v) => set("maxChunk", v)} />
                        </div>
                      ) : null}
                    </div>
                  </Section>

                  <Section title="Models" description="The embedding model matches questions to passages; the language model writes the answer.">
                    <div className="grid gap-4">
                      <ChoiceInput
                        id="cfg-embedding-model"
                        label="Embedding model"
                        value={draft.embedding}
                        onChange={(v) => set("embedding", v)}
                        options={
                          models.length
                            ? models.map((m) => ({ value: m.canonical, label: `${m.canonical} (${m.tier}, ${m.dimension}d)` }))
                            : [{ value: draft.embedding, label: draft.embedding }]
                        }
                      />
                      <div className="flex flex-col gap-2">
                        <LabelWithHint htmlFor="cfg-llm-model" label="Language model" hint="Groq model ID" />
                        <Input id="cfg-llm-model" value={draft.llm} spellCheck={false} onChange={(e) => set("llm", e.target.value)} className="h-9 font-mono text-[13px]" />
                      </div>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <NumberInput id="cfg-temperature" label="Temperature" hint="0–2" min={0} max={2} step={0.1} value={draft.temperature} onChange={(v) => set("temperature", v)} />
                        <NumberInput id="cfg-max-tokens" label="Max tokens" hint="64–8192" min={64} max={8192} step={64} value={draft.maxTokens} onChange={(v) => set("maxTokens", v)} />
                      </div>
                    </div>
                  </Section>
                </div>
              </div>
            </details>
            <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
          </form>
        )}
      </div>
      <SaveBar dirty={dirty} busy={busy} onSave={onSave} onDiscard={onDiscard} />
    </>
  )
}
