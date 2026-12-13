// Docs content, first half: what Paviq is, the quickstart, the AI-tool prompt and the three
// studio screens you build with. Every statement is checked against the code it describes.
import { useEffect, useMemo, useRef, useState } from "react"
import { hotkeysCoreFeature, syncDataLoaderFeature } from "@headless-tree/core"
import { useTree } from "@headless-tree/react"
import { ArrowRightIcon, CodeXmlIcon, FileIcon, FileTextIcon, MessageSquareTextIcon } from "lucide-react"

import { CopyPromptButton } from "@/components/copy-prompt"
import { FileType } from "@/components/reui/file-type"
import { Frame, FramePanel } from "@/components/reui/frame"
import {
  Timeline,
  TimelineContent,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from "@/components/reui/timeline"
import { Tree, TreeItem, TreeItemLabel } from "@/components/reui/tree"
import { Badge } from "@/components/reui/badge"
import { buildAgentPrompt } from "@/lib/agent-prompt"
import { assignFolderColours } from "@/lib/folders"
import { gsap, prefersReducedMotion, useGSAP } from "@/lib/motion"
import { scriptTag } from "@/lib/snippets"
import { cn } from "@/lib/utils"
import { useDocs } from "@/docs/context"
import { A, C, DocSection, H3, List, Note, P, Snippet, SpecTable, UI } from "@/docs/parts"

/* -------------------------------------------------------------------------- */
/* Introduction                                                                */

export function Introduction() {
  return (
    <DocSection
      id="introduction"
      level={1}
      title="Paviq documentation"
      lead="Paviq puts a chatbot on your website that answers visitors from your own documents, and only from them. You upload the documents, test the answers, then paste one script tag."
    >
      <AnswerFigure />

      <H3 id="how-answers-work" level={2}>
        How an answer is made
      </H3>
      <List ordered>
        <li>When you upload a document, Paviq reads its text and splits it into short passages.</li>
        <li>When a visitor asks a question, Paviq finds the passages most relevant to it.</li>
        <li>A language model writes the answer from those passages alone, and the widget can show which passages it used.</li>
        <li>When those passages don't hold the answer, the assistant is told to say it doesn't have that information instead of guessing, and the question shows up under Knowledge gaps in Metrics.</li>
      </List>

      <H3 id="the-three-steps" level={2}>
        The three steps
      </H3>
      <Timeline orientation="horizontal" value={3} className="max-w-[880px]" aria-label="The three steps">
        {[
          { icon: FileTextIcon, title: "Upload", body: "Add your policies, FAQs and price lists in the Knowledge base." },
          { icon: MessageSquareTextIcon, title: "Test", body: "Ask real questions in the Playground and check the sources." },
          { icon: CodeXmlIcon, title: "Embed", body: "Allow your website, copy the tag for your platform, paste it once." },
        ].map((s, i) => (
          <TimelineItem key={s.title} step={i + 1} className="min-w-0">
            <TimelineHeader>
              <TimelineSeparator className="bg-hairline group-data-completed/timeline-item:bg-[#4a4d54]" />
              <TimelineTitle className="flex items-center gap-2 text-[15px] text-ink">
                <s.icon aria-hidden="true" className="size-4 text-sub" />
                <span>
                  <span className="sr-only">Step {i + 1}: </span>
                  {s.title}
                </span>
              </TimelineTitle>
              <TimelineIndicator className="flex size-6 items-center justify-center border-[1.5px] border-ink bg-background font-mono text-[11px] text-ink group-data-completed/timeline-item:border-ink">
                {i + 1}
              </TimelineIndicator>
            </TimelineHeader>
            <TimelineContent className="mt-1 max-w-[30ch] text-[14px] leading-[1.55] text-[#c9cad0]">{s.body}</TimelineContent>
          </TimelineItem>
        ))}
      </Timeline>
      <P>
        New here? Follow the <A href="#quickstart">Quickstart</A>. Building with Claude Code, Cursor or Codex? Copy the{" "}
        <A href="#ai-prompt">prompt for AI coding tools</A> and let your tool do the install.
      </P>
    </DocSection>
  )
}

/** A passage in a policy becomes the cited answer: the one moment on the page that moves on its own */
function AnswerFigure() {
  const root = useRef<HTMLDivElement>(null)
  useGSAP(
    () => {
      if (prefersReducedMotion()) return
      const el = root.current
      if (!el) return
      const mark = el.querySelector("[data-mark]")
      const answer = el.querySelector("[data-answer]")
      const cite = el.querySelectorAll("[data-cite]")
      gsap.set(mark, { backgroundSize: "0% 100%" })
      gsap.set(answer, { opacity: 0, y: 8 })
      gsap.set(cite, { opacity: 0 })
      const io = new IntersectionObserver(
        ([entry]) => {
          if (!entry.isIntersecting) return
          io.disconnect()
          gsap
            .timeline({ defaults: { ease: "expo.out" } })
            .to(mark, { backgroundSize: "100% 100%", duration: 0.9, ease: "power2.inOut" })
            .to(answer, { opacity: 1, y: 0, duration: 0.6 }, "-=0.2")
            .to(cite, { opacity: 1, duration: 0.4, stagger: 0.08 }, "-=0.3")
        },
        { threshold: 0.4 }
      )
      io.observe(el)
      return () => io.disconnect()
    },
    { scope: root }
  )

  return (
    <figure ref={root} className="max-w-[880px]">
      <Frame variant="ghost" spacing="sm" className="p-0 [--frame-panel-bg:var(--panel)]">
        <div className="grid gap-1 md:grid-cols-2">
          <FramePanel className="flex flex-col gap-3 rounded-md">
            <div className="flex items-center gap-2 text-[12px] text-sub">
              <FileType type="pdf" variant="mono" size="xs" aria-hidden="true" />
              <span className="font-mono">refund-policy.pdf</span>
              <span className="ms-auto font-mono">page 2</span>
            </div>
            <p className="text-[14px] leading-[1.7] text-[#c9cad0]">
              Orders can be returned unused.{" "}
              <mark
                data-mark
                className="bg-[linear-gradient(#3a3d44,#3a3d44)] bg-no-repeat text-ink [background-size:100%_100%] [box-decoration-break:clone]"
              >
                Refunds are available within 30 days of purchase. After that, we can offer store credit instead.
              </mark>{" "}
              Shipping costs are not refunded.
              <span data-cite className="ms-1 inline-flex size-4 translate-y-[-1px] items-center justify-center rounded-sm border border-ink font-mono text-[10px] text-ink">
                1
              </span>
            </p>
          </FramePanel>
          <FramePanel className="flex flex-col justify-end gap-2.5 rounded-md">
            <p className="ms-auto max-w-[85%] rounded-md bg-raised px-3 py-2 text-[14px] text-ink">Can I get a refund after three weeks?</p>
            <p data-answer className="max-w-[90%] rounded-md bg-ground px-3 py-2 text-[14px] leading-[1.6] text-[#d6d6d2]">
              Yes. Refunds are available within 30 days of purchase; after that, store credit is offered instead.
              <span data-cite className="ms-1 inline-flex size-4 translate-y-[-1px] items-center justify-center rounded-sm border border-ink font-mono text-[10px] text-ink">
                1
              </span>
            </p>
          </FramePanel>
        </div>
      </Frame>
      <figcaption className="mt-2.5 text-[13px] text-sub">An example: the highlighted passage is the source, and the answer cites it.</figcaption>
    </figure>
  )
}

/* -------------------------------------------------------------------------- */
/* Quickstart                                                                  */

export function Quickstart() {
  const { params } = useDocs()
  const steps = useRef<HTMLDivElement>(null)
  const [reached, setReached] = useState(0)

  // The rail fills as you read: each step counts once its heading has scrolled into view
  useEffect(() => {
    const items = Array.from(steps.current?.querySelectorAll<HTMLElement>("[data-step]") ?? [])
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) setReached((r) => Math.max(r, Number((e.target as HTMLElement).dataset.step)))
        })
      },
      { rootMargin: "0px 0px -45% 0px" }
    )
    items.forEach((i) => io.observe(i))
    return () => io.disconnect()
  }, [])

  return (
    <DocSection id="quickstart" title="Quickstart" lead="From a document to a working chatbot on your site. You need a Paviq account and one document that answers your visitors' questions.">
      <div ref={steps}>
        <Timeline value={reached} aria-label="Quickstart steps">
          <QuickStep step={1} id="qs-upload" title="Upload a document">
            <P>
              Open <A href="/app">the studio</A> and go to <UI>Knowledge base</UI>. Choose <UI>Upload files</UI> and add a policy, an FAQ or a price list. Paviq reads it and
              splits it into passages, and the document appears in the list once it's indexed.
            </P>
          </QuickStep>
          <QuickStep step={2} id="qs-test" title="Test it in the Playground">
            <P>
              In <UI>Playground</UI>, ask what your visitors ask. Each answer lists the passages it came from and how relevant each one was. If an answer is missing, add a
              document that covers it; to change how the assistant sounds, open <UI>Configuration</UI>.
            </P>
          </QuickStep>
          <QuickStep step={3} id="qs-embed" title="Allow your website and paste the tag">
            <P>
              In <UI>Embed</UI>, add your website under <UI>Allowed websites</UI>, for example <C>acme.com</C>. Then copy the snippet for your platform and paste it once, so it
              loads on every page:
            </P>
            <Snippet code={`<!-- Paviq chat widget -->\n${scriptTag(params)}`} title="Before </body>" />
            <P>Reload your site: the chat button appears in the bottom corner.</P>
          </QuickStep>
        </Timeline>
      </div>
    </DocSection>
  )
}

function QuickStep({ step, id, title, children }: { step: number; id: string; title: string; children: React.ReactNode }) {
  return (
    <TimelineItem step={step} data-step={step} className="group-data-[orientation=vertical]/timeline:ms-10 group-data-[orientation=vertical]/timeline:not-last:pb-10">
      <TimelineHeader>
        <TimelineSeparator className="bg-hairline transition-colors duration-500 group-data-[orientation=vertical]/timeline:-left-7 group-data-[orientation=vertical]/timeline:h-[calc(100%-1.75rem)] group-data-[orientation=vertical]/timeline:translate-y-7 group-data-completed/timeline-item:bg-[#5a5d64]" />
        <TimelineTitle id={id} className="scroll-mt-20 text-[19px] font-semibold text-ink">
          <span className="sr-only">Step {step}: </span>
          {title}
        </TimelineTitle>
        <TimelineIndicator className="flex size-7 items-center justify-center border-[1.5px] border-hairline bg-background font-mono text-[12px] text-sub transition-colors duration-500 group-data-[orientation=vertical]/timeline:-left-7 group-data-completed/timeline-item:border-ink group-data-completed/timeline-item:text-ink">
          {step}
        </TimelineIndicator>
      </TimelineHeader>
      <TimelineContent className="mt-3 flex flex-col gap-4">{children}</TimelineContent>
    </TimelineItem>
  )
}

/* -------------------------------------------------------------------------- */
/* Prompt for AI coding tools                                                  */

export function AiPrompt() {
  const { origin, params, personal, widget } = useDocs()
  const prompt = useMemo(
    () =>
      buildAgentPrompt({
        params: personal ? params : null,
        origin,
        allowedDomains: personal && widget ? widget.allowed_domains : undefined,
        paused: personal && widget ? !widget.enabled : false,
      }),
    [origin, params, personal, widget]
  )
  const [shown, setShown] = useState(false)

  return (
    <DocSection
      id="ai-prompt"
      title="Prompt for AI coding tools"
      lead="Building your site with Claude Code, Cursor, Codex or another AI coding tool? Copy this prompt and paste it into the tool. It explains what Paviq is, where the script tag goes on each platform, and the rules the install has to follow."
    >
      <div className="flex max-w-[880px] flex-col gap-4 rounded-lg border border-hairline bg-panel p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-[15px] font-medium text-ink">{personal ? "Filled in with your widget key" : "With a placeholder key"}</p>
          <p className="mt-1 max-w-[56ch] text-[14px] leading-[1.55] text-[#c9cad0]">
            {personal
              ? "It includes your key and your allowed websites. Embed in the studio also copies one made for the platform you pick."
              : "Your AI tool will ask for your key. Sign in to the studio first and this page fills it in, or copy the prompt from Embed."}
          </p>
        </div>
        <CopyPromptButton variant="default" size="lg" className="flex-none" getPrompt={() => prompt} onFallback={() => setShown(true)} />
      </div>

      <H3 id="ai-prompt-text">What the prompt says</H3>
      <P>It's plain text you can read and edit before pasting. Nothing in it is hidden from you or from the tool.</P>
      <div className={cn("relative max-w-[880px]", !shown && "max-h-[340px] overflow-hidden")}>
        <Snippet code={prompt} lang="markdown" title="paviq-install-prompt.md" />
        {!shown ? (
          <div className="absolute inset-x-px bottom-px flex h-28 items-end justify-center rounded-b-md bg-gradient-to-t from-[#0f1011] via-[#0f1011]/90 to-transparent pb-4">
            <button
              type="button"
              onClick={() => setShown(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#43464d] bg-ground px-3 text-[13px] text-ink hover:bg-raised"
            >
              Show the whole prompt
            </button>
          </div>
        ) : null}
      </div>
    </DocSection>
  )
}

/* -------------------------------------------------------------------------- */
/* Knowledge base                                                              */

const FILE_TYPES = [
  { ext: "pdf", name: "PDF", reads: "The text of every page, kept with its page number." },
  { ext: "docx", name: "Word", reads: "Paragraphs, then each table row by row." },
  { ext: "xlsx", name: "Excel", reads: "Every sheet, row by row, with the sheet's name." },
  { ext: "pptx", name: "PowerPoint", reads: "The text and tables on each slide, with the slide number." },
  { ext: "md", name: "Markdown", reads: ".md and .markdown files, as written." },
  { ext: "txt", name: "Text", reads: "Plain text, as written." },
]

export function KnowledgeBase() {
  return (
    <DocSection
      id="knowledge-base"
      title="Knowledge base"
      lead="Everything the assistant knows comes from here. Upload files or paste text, and sort them into folders so a widget can answer from one folder only."
    >
      <H3 id="kb-files">File types</H3>
      <ul className="grid max-w-[880px] gap-px overflow-hidden rounded-lg border border-hairline bg-hairline sm:grid-cols-2 lg:grid-cols-3" aria-label="Supported file types">
        {FILE_TYPES.map((f) => (
          <li key={f.ext} className="flex gap-3 bg-ground p-4">
            <FileType type={f.ext} variant="mono" size="sm" className="flex-none" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-ink">
                {f.name} <span className="font-mono text-[12px] font-normal text-sub">.{f.ext}</span>
              </p>
              <p className="mt-0.5 text-[13.5px] leading-[1.5] text-[#c9cad0]">{f.reads}</p>
            </div>
          </li>
        ))}
      </ul>
      <Note>
        Paviq reads the text in a file, not pictures of text. A scanned PDF with no text layer adds nothing; run it through OCR first, or paste the text in.
      </Note>

      <H3 id="kb-folders">Folders and tags</H3>
      <P>
        Folders group documents by topic, and each top folder gets its own colour across the studio, so you can see at a glance where an answer came from. In{" "}
        <UI>Embed</UI>, <UI>Answers from</UI> can limit the widget to one folder: keep internal documents in a folder the widget doesn't use. Tags are free labels for
        finding documents.
      </P>
      <ExampleTree />

      <H3 id="kb-paste">Paste text</H3>
      <P>
        No file? Paste text in the Knowledge base and give it a title. It's treated like an uploaded document. The Playground and Metrics send you here, with the
        question as the title, when an answer was missing.
      </P>

      <H3 id="kb-passages">Passages and reindexing</H3>
      <P>
        Answers are made from passages, short pieces of your documents. How documents are split, and the model that matches passages to questions, are set under{" "}
        <A href="#cfg-advanced">Configuration → Advanced</A>. Change either and the existing passages no longer match: use <UI>Reindex all</UI> in the Knowledge base menu so
        every document is split again with the new settings.
      </P>
    </DocSection>
  )
}

type Node = { name: string; children?: string[]; count?: number }
const TREE: Record<string, Node> = {
  root: { name: "root", children: ["policies", "help"] },
  policies: { name: "policies", children: ["policies/refund-policy.pdf", "policies/leave-policy.docx"] },
  "policies/refund-policy.pdf": { name: "refund-policy.pdf" },
  "policies/leave-policy.docx": { name: "leave-policy.docx" },
  help: { name: "help", children: ["help/shipping-faq.md", "help/price-list.xlsx"] },
  "help/shipping-faq.md": { name: "shipping-faq.md" },
  "help/price-list.xlsx": { name: "price-list.xlsx" },
}

function ExampleTree() {
  const colours = useMemo(() => assignFolderColours(["policies", "help"]), [])
  const tree = useTree<Node>({
    initialState: { expandedItems: ["policies", "help"] },
    indent: 18,
    rootItemId: "root",
    getItemName: (item) => item.getItemData().name,
    isItemFolder: (item) => (item.getItemData()?.children?.length ?? 0) > 0,
    dataLoader: { getItem: (id) => TREE[id], getChildren: (id) => TREE[id]?.children ?? [] },
    features: [syncDataLoaderFeature, hotkeysCoreFeature],
  })
  return (
    <figure className="max-w-[420px]">
      <div className="rounded-lg border border-hairline bg-rail p-2">
        <Tree indent={18} tree={tree} aria-label="Example folders" className="gap-0.5">
          {tree.getItems().map((item) => {
            const id = item.getId()
            const folder = item.isFolder()
            return (
              <TreeItem key={id} item={item} className="w-full">
                <TreeItemLabel className="h-8 gap-2 rounded-md bg-transparent pr-2 text-left text-[14px] text-sidebar-foreground hover:bg-accent not-in-data-[folder=true]:ps-8">
                  {folder ? (
                    <span className="size-3 flex-none" style={{ background: colours.get(id) }} aria-hidden="true" />
                  ) : (
                    <FileIcon aria-hidden="true" className="size-3.5 flex-none text-sub" />
                  )}
                  <span className={cn("min-w-0 flex-1 truncate", !folder && "font-mono text-[13px]")}>{item.getItemData().name}</span>
                </TreeItemLabel>
              </TreeItem>
            )
          })}
        </Tree>
      </div>
      <figcaption className="mt-2.5 text-[13px] text-sub">Two top folders, each with its own colour. Use the arrow keys to open and close them.</figcaption>
    </figure>
  )
}

/* -------------------------------------------------------------------------- */
/* Configuration                                                               */

type Setting = { setting: string; range: string; does: string }

const RETRIEVAL: Setting[] = [
  { setting: "Strategy", range: "Top-k, Top-p or both", does: "Top-k reads a fixed number of passages. Top-p reads passages until they add up to a share of the total relevance. Both is top-p, capped at top-k." },
  { setting: "Top-k", range: "1 to 100", does: "How many passages the assistant reads before it answers." },
  { setting: "Top-p", range: "0.01 to 1", does: "The share of relevance to collect when the strategy uses top-p." },
  { setting: "Max candidates", range: "1 to 500, default 50", does: "How many passages are considered before the strategy picks from them." },
  { setting: "Score threshold", range: "0 to 1, optional", does: "Passages scoring below this are left out. A higher threshold leaves out more of them." },
]

const ADVANCED: Setting[] = [
  { setting: "Chunking strategy", range: "Fixed size, Recursive, Semantic, Late chunking, Agentic", does: "How documents are split into passages. Agentic asks the language model where to split." },
  { setting: "Chunk size", range: "50 to 8,000 characters, default 500", does: "The target length of a passage." },
  { setting: "Overlap", range: "0 to 2,000 characters, default 50", does: "Text repeated between neighbouring passages, so a sentence on a boundary isn't lost." },
  { setting: "Min and max chunk size", range: "Default 150 and 600", does: "Bounds for the Semantic strategy, which keeps sentences whole and ends a passage at a paragraph break once it's long enough." },
  { setting: "Embedding model", range: "A list in the studio", does: "The model that turns passages and questions into vectors so they can be matched." },
  { setting: "Language model", range: "A Groq model ID", does: "The model that writes the answers." },
  { setting: "Temperature", range: "0 to 2, default 0.3", does: "Lower gives steadier answers; higher varies the wording more." },
  { setting: "Max tokens", range: "64 to 8,192, default 1,024", does: "The longest answer the model may write." },
]

const SETTING_COLUMNS = [
  { key: "setting" as const, header: "Setting", width: 170, render: (r: Setting) => <span className="font-medium text-ink">{r.setting}</span> },
  { key: "range" as const, header: "Values", width: 210 },
  { key: "does" as const, header: "What it changes" },
]

export function Configuration() {
  return (
    <DocSection id="configuration" title="Configuration" lead="How the assistant sounds and how it finds its answers. The defaults work; change them when the Playground shows you a reason to.">
      <H3 id="cfg-prompt">System prompt</H3>
      <P>
        Give the assistant a name, a tone (friendly, formal, brief…) and a role, such as "the support assistant for Acme's online shop". In <UI>Auto</UI> mode Paviq builds
        the prompt from these fields and your documents; <UI>Generate from documents</UI> fills the fields in for you. In <UI>Custom</UI> mode your custom instructions are
        used as they are. <UI>Resulting prompt</UI> shows exactly what the assistant is told.
      </P>

      <H3 id="cfg-retrieval">Retrieval</H3>
      <SpecTable rows={RETRIEVAL} columns={SETTING_COLUMNS} label="Retrieval settings" />

      <H3 id="cfg-advanced">Advanced: chunking and models</H3>
      <P>
        These sit under <UI>Advanced</UI>, closed by default. Changing the chunking or the embedding model means the Knowledge base needs a <A href="#kb-passages">reindex</A>.
      </P>
      <SpecTable rows={ADVANCED} columns={SETTING_COLUMNS} label="Advanced settings" />
      <P>
        Scroll away from <UI>Save changes</UI> with unsaved edits and a bar at the bottom of the screen keeps Save within reach. The studio also asks before you leave a
        screen with changes that aren't saved.
      </P>
    </DocSection>
  )
}

/* -------------------------------------------------------------------------- */
/* Playground                                                                  */

export function Playground() {
  return (
    <DocSection id="playground" title="Playground" lead="Ask the questions your visitors ask, with your current documents and settings, before anyone else sees an answer.">
      <P>
        Answers stream in as they're written, and the time to the first words is shown with each one. Playground chats aren't counted as visitor conversations in Metrics;
        their tokens are counted separately.
      </P>
      <H3 id="pg-sources">Sources and relevance</H3>
      <P>
        Under each answer, <UI>Composition</UI> lists the passages it was made from: the document, the folder's colour band, and a relevance score from 0 to 1 drawn as a
        blue bar. A wrong answer with a low score usually means the right passage doesn't exist yet. A wrong answer with a high score usually means a document says
        something you didn't expect.
      </P>
      <figure className="max-w-[560px] rounded-lg border border-hairline bg-rail p-4" aria-label="Example composition">
        {[
          { doc: "refund-policy.pdf", folder: "policies", score: 0.82 },
          { doc: "shipping-faq.md", folder: "help", score: 0.41 },
        ].map((r) => (
          <div key={r.doc} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 py-2 not-first:border-t not-first:border-hairline">
            <span className="flex min-w-0 items-center gap-2 text-[13px] text-ink">
              <span className="size-2.5 flex-none" style={{ background: assignFolderColours(["policies", "help"]).get(r.folder) }} aria-hidden="true" />
              <span className="truncate font-mono">{r.doc}</span>
            </span>
            <span className="font-mono text-[13px] text-ink">{r.score.toFixed(2)}</span>
            <span className="col-span-2 block h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden="true">
              <span className="block h-full" style={{ width: `${r.score * 100}%`, background: "var(--chart-1)" }} />
            </span>
          </div>
        ))}
        <figcaption className="mt-2 text-[12.5px] text-sub">Folder colour says where a passage came from; the blue bar says how relevant it was.</figcaption>
      </figure>

      <H3 id="pg-gaps">Knowledge gaps</H3>
      <P>
        When the assistant can't answer, the turn is marked <Badge variant="outline" className="mx-0.5 align-[1px]">Knowledge gap</Badge> and offers{" "}
        <UI>Add a document that answers this</UI>. It opens the Knowledge base's paste panel with your question as the title, so the fix is one paste away.
      </P>
      <P className="flex items-center gap-1.5 text-[14px] text-sub">
        Next: <A href="#embed">put it on your website</A> <ArrowRightIcon aria-hidden="true" className="size-3.5" />
      </P>
    </DocSection>
  )
}
