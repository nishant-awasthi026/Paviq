import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartColumnIcon,
  CodeXmlIcon,
  FolderIcon,
  MessageSquareTextIcon,
  SlidersHorizontalIcon,
  type LucideIcon,
} from "lucide-react"

import { PageHeader } from "@/components/shell"
import {
  Stepper,
  StepperContent,
  StepperIndicator,
  StepperItem,
  StepperNav,
  StepperPanel,
  StepperSeparator,
  StepperTrigger,
} from "@/components/reui/stepper"
import { Button } from "@/components/ui/button"
import { clamp } from "@/lib/format"
import { gsap, prefersReducedMotion, useGSAP } from "@/lib/motion"
import type { Tab } from "@/lib/types"
import { cn } from "@/lib/utils"
import { TAB_TITLES, useWorkspace } from "@/state/workspace"

/* Each point outlines part of the screenshot and pins its number nearby.
   box: [left, top, right, bottom] and pin: [x, y], in percent of the image.
   The screenshots show this studio with sample data. The boxes come from the real
   elements' positions when they were captured, so recapture both together. */
type Point = { box: [number, number, number, number]; pin: [number, number]; title: string; text: ReactNode }
type Step = {
  tab: Tab
  icon: LucideIcon
  name: string
  lede: string
  points: Point[]
  shot: { src: string; width: number; height: number; alt: string }
}

const SHOT_BASE = `${import.meta.env.BASE_URL}tutorial/`

const STEPS: Step[] = [
  {
    tab: "kb",
    icon: FolderIcon,
    name: "Add your documents",
    lede: "Your assistant answers only from what you add here. Upload files or paste text, and organise it in folders and tags.",
    points: [
      { box: [2.1, 1.8, 24.3, 57.3], pin: [13.5, 51], title: "Make a folder", text: " for each topic, like support/billing. Later you can choose which folders the chatbot on your site answers from." },
      { box: [2.1, 68.9, 48.8, 80.3], pin: [44.5, 73], title: "Upload files", text: ": PDF, Word, Excel, PowerPoint, Markdown or text. Each file is split into passages and indexed." },
      { box: [51.1, 62.3, 97.8, 98.2], pin: [74.5, 59.5], title: "Paste text", text: " for a policy or an FAQ answer you don't have as a file." },
    ],
    shot: {
      src: `${SHOT_BASE}knowledge-base.webp`,
      width: 1600,
      height: 1623,
      alt: "The Knowledge base page: the folder tree with a colour for each top-level folder, the documents table, and the areas for uploading files and pasting text.",
    },
  },
  {
    tab: "config",
    icon: SlidersHorizontalIcon,
    name: "Tune, or don't",
    lede: "These defaults work for most documents. Change any of them when an answer isn't right.",
    points: [
      { box: [79.6, 17.9, 97.8, 22.9], pin: [76.8, 20.4], title: "Generate from documents", text: " writes the system prompt for you. You can also set the assistant's name, role and tone yourself." },
      { box: [2.1, 61.2, 97.8, 86.2], pin: [50.0, 57.2], title: "Retrieval", text: ": how many passages it reads before it answers." },
      { box: [2.1, 92.9, 31.0, 97.4], pin: [33.8, 95.2], title: "Advanced", text: " holds the models and how documents are split into passages. Open it when an answer still isn't right." },
      { box: [87.6, 7.9, 97.8, 13.3], pin: [92.7, 3.5], title: "Save changes", text: " when you're done. Chunking changes apply to new uploads, and Reindex all in the Knowledge base applies them to the rest." },
    ],
    shot: {
      src: `${SHOT_BASE}configuration.webp`,
      width: 1600,
      height: 1123,
      alt: "The Configuration page with one unsaved change: the system prompt settings, retrieval, and the folded Advanced section.",
    },
  },
  {
    tab: "chat",
    icon: MessageSquareTextIcon,
    name: "Ask it a question",
    lede: "Ask what your visitors would ask, before anyone else sees it.",
    points: [
      { box: [34.8, 14.3, 54.8, 21.4], pin: [32.0, 17.8], title: "Your question", text: ", typed the way a visitor would." },
      { box: [1.7, 22.1, 48.8, 38.4], pin: [51.6, 30.2], title: "The answer", text: ", with the model that wrote it and the tokens it used." },
      { box: [58.7, 14.0, 98.2, 52.8], pin: [95, 17.5], title: "Composition", text: ": the passages behind the answer, each with its folder colour and similarity score. If the right passage is missing, add a document (step 1) or change the settings (step 2)." },
    ],
    shot: {
      src: `${SHOT_BASE}playground.webp`,
      width: 1600,
      height: 1193,
      alt: "The Playground: a question about delivery, the answer, and the composition of passages it came from, each with its folder colour and similarity score.",
    },
  },
  {
    tab: "embed",
    icon: CodeXmlIcon,
    name: "Put it on your site",
    lede: "Paste the script tag once. Documents you add and settings you save later reach your site without pasting again.",
    points: [
      { box: [2.1, 20.9, 62.4, 54.0], pin: [32.2, 18.5], title: "Add your website.", text: " Your widget loads only on websites you add. Requests from anywhere else are refused." },
      {
        box: [2.1, 88.0, 62.4, 98.4],
        pin: [65.2, 93.2],
        title: "Copy the script tag",
        text: (
          <>
            {" "}
            and paste it into your site, just before <code>&lt;/body&gt;</code>. The tabs show where it goes in WordPress, Shopify and other platforms.
          </>
        ),
      },
      { box: [87.6, 3.3, 97.8, 6.6], pin: [93.5, 11.0], title: "Save changes", text: " after you choose the folder it answers from and set the title, colour and greeting. Widget on, under Status, switches it off and on at once." },
      { box: [65.4, 20.9, 97.8, 67.4], pin: [81.6, 18.5], title: "Preview", text: " shows your saved settings on a sample page." },
    ],
    shot: {
      src: `${SHOT_BASE}embed.webp`,
      width: 1600,
      height: 1858,
      alt: "The Embed page with one unsaved change: the allowed websites, a refused site, the folder visitors get answers from, the script tag to install, and a preview of the chat bubble on a sample page.",
    },
  },
  {
    tab: "metrics",
    icon: ChartColumnIcon,
    name: "See what to add next",
    lede: "Once visitors chat, Metrics shows what they asked, how they rated the answers, and the knowledge gaps: topics your documents don't cover.",
    points: [
      { box: [3.1, 29.0, 48.1, 58.8], pin: [40, 52.5], title: "A knowledge gap", text: ": a topic visitors asked about that your documents don't cover, with one of their questions." },
      { box: [3.0, 47.0, 22.6, 55.0], pin: [12.8, 64.3], title: "See these conversations", text: " to read what visitors asked." },
      { box: [79.2, 6.3, 96.9, 17.9], pin: [75.3, 12.1], title: "Add documents", text: " takes you back to step 1 to close the gap." },
    ],
    shot: {
      src: `${SHOT_BASE}metrics.webp`,
      width: 1600,
      height: 671,
      alt: "The Metrics page: knowledge gaps from visitors' unanswered questions, and the topics visitors ask about.",
    },
  },
]

// The step survives a trip to another page and back
let rememberedStep = 0

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = () => setMatches(mq.matches)
    on()
    mq.addEventListener("change", on)
    return () => mq.removeEventListener("change", on)
  }, [query])
  return matches
}

function webglAvailable() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2")
    gl?.getExtension("WEBGL_lose_context")?.loseContext() // only a probe: free its context now
    return Boolean(gl)
  } catch {
    return false
  }
}

type TutorialScene = { show: (step: number) => void; start: () => void; stop: () => void; dispose: () => void }

export default function TutorialScreen() {
  const ws = useWorkspace()
  const [step, setStepState] = useState(rememberedStep)
  const [live, setLive] = useState("")
  const previous = useRef(step)
  const root = useRef<HTMLDivElement>(null)
  const nextButton = useRef<HTMLButtonElement>(null)

  function setStep(index: number, { announce = true } = {}) {
    const next = clamp(index, 0, STEPS.length - 1)
    if (document.activeElement?.id === "tutorial-prev" && next === 0) nextButton.current?.focus() // never strand focus on a hidden button
    previous.current = step
    rememberedStep = next
    setStepState(next)
    if (announce) setLive(`Step ${next + 1} of ${STEPS.length}: ${STEPS[next].name}`)
  }

  // Each step settles in from the side it came from; the outlines, pins and arrows follow
  useGSAP(
    () => {
      const panel = root.current?.querySelector<HTMLElement>(`[data-step-panel="${step}"]`)
      if (!panel) return
      const copy = panel.querySelectorAll("[data-copy] > *")
      if (prefersReducedMotion()) {
        gsap.fromTo(copy, { opacity: 0 }, { opacity: 1, duration: 0.15, clearProps: "opacity" })
        return
      }
      const direction = step >= previous.current ? 1 : -1
      const arrows = [...panel.querySelectorAll<SVGPathElement>("[data-arrow]")].filter((a) => a.getAttribute("d"))
      gsap
        .timeline({ defaults: { ease: "power2.out" } })
        .fromTo(copy, { opacity: 0, x: 12 * direction }, { opacity: 1, x: 0, duration: 0.25, stagger: 0.03, clearProps: "opacity,transform" })
        .fromTo(panel.querySelector("[data-frame]"), { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.25, clearProps: "opacity,transform" }, 0.04)
        .fromTo(panel.querySelector("[data-scrim]"), { opacity: 0 }, { opacity: 1, duration: 0.25, clearProps: "opacity" }, 0.2)
        .fromTo(panel.querySelectorAll("[data-box]"), { opacity: 0 }, { opacity: 1, duration: 0.2, stagger: 0.08, clearProps: "opacity" }, 0.28)
        .fromTo(panel.querySelectorAll("[data-pin]"), { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.2, stagger: 0.08, clearProps: "opacity,transform" }, 0.3)
        .fromTo(
          arrows,
          { strokeDasharray: (_: number, el: SVGPathElement) => `${el.getTotalLength()} ${el.getTotalLength()}`, strokeDashoffset: (_: number, el: SVGPathElement) => el.getTotalLength() },
          { strokeDashoffset: 0, duration: 0.3, ease: "power2.inOut", stagger: 0.08, clearProps: "strokeDasharray,strokeDashoffset" },
          0.34
        )
        .fromTo(panel.querySelectorAll("[data-head]"), { opacity: 0 }, { opacity: 1, duration: 0.12, stagger: 0.08, clearProps: "opacity" }, 0.6)
    },
    { dependencies: [step], scope: root }
  )

  // The next screenshot is fetched ahead, so the step after this one appears at once
  useEffect(() => {
    const upcoming = STEPS[step + 1]
    if (upcoming) new Image().src = upcoming.shot.src
  }, [step])

  const last = step === STEPS.length - 1
  const short = useMediaQuery("(max-height: 500px)")
  const noDocs = ws.docsLoaded && ws.docs.length === 0

  // The tour ends by sending you somewhere useful, not back to its start
  function finish() {
    if (noDocs) ws.setTab("kb", { focus: "upload-dropzone" })
    else ws.setTab("metrics", { focus: "metrics-title" })
  }

  return (
    <>
      <PageHeader id="tutorial-title" title="Tutorial" description="Four steps to a chatbot on your site, and a fifth that shows what to add next." />

      <div ref={root} className="flex flex-col gap-6 px-5 pt-5 md:px-8">
        {short ? null : <Stage step={step} onPick={(s) => setStep(s)} />}

        <Stepper
          value={step + 1}
          onValueChange={(v) => setStep(v - 1)}
          className="flex flex-col gap-8"
        >
          <StepperNav aria-label="Tutorial steps" data-settle className="gap-0">
            {STEPS.map((s, i) => (
              <StepperItem key={s.name} step={i + 1} className="relative">
                <StepperTrigger className="min-h-11 gap-2.5 rounded-md px-2 py-1.5 text-left max-sm:px-1.5 hover:bg-panel focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
                  <StepperIndicator
                    className={cn(
                      "tnum size-6 rounded-[3px] border border-[#43464d] bg-transparent text-[12px] font-semibold text-sub",
                      "data-[state=completed]:border-[#5a5d64] data-[state=completed]:text-[#c9cad0]",
                      "data-[state=active]:border-ink data-[state=active]:bg-raised data-[state=active]:text-ink"
                    )}
                  >
                    {i + 1}
                  </StepperIndicator>
                  {/* Plain text, not a heading: the step's own h2 follows below */}
                  <span
                    className={cn(
                      "text-[13px] leading-none font-medium whitespace-nowrap",
                      i === step ? "text-ink" : i < step ? "text-[#c9cad0]" : "text-sub",
                      // Narrow screens keep the current step's name; phones only the numbers (the heading below names it)
                      i !== step ? "max-lg:sr-only" : "max-sm:sr-only"
                    )}
                  >
                    {s.name}
                  </span>
                </StepperTrigger>
                {i < STEPS.length - 1 ? (
                  <StepperSeparator className="mx-2 h-px max-sm:mx-1 rounded-none bg-hairline group-data-[state=completed]/step:bg-[#5a5d64]" />
                ) : null}
              </StepperItem>
            ))}
          </StepperNav>

          <StepperPanel>
            {STEPS.map((s, i) => (
              <StepperContent key={s.name} value={i + 1} forceMount>
                <StepPanel index={i} data={s} onOpen={() => ws.setTab(s.tab, { focus: `${s.tab}-title` })} />
              </StepperContent>
            ))}
          </StepperPanel>
        </Stepper>

        <nav aria-label="Tutorial" className="sticky bottom-0 z-20 -mx-5 flex items-center justify-between gap-3 border-t border-hairline bg-background px-5 py-3 md:-mx-8 md:px-8">
          <Button
            id="tutorial-prev"
            variant="ghost"
            size="lg"
            className={cn(step === 0 && "invisible")}
            disabled={step === 0}
            onClick={() => setStep(step - 1)}
          >
            <ArrowLeftIcon aria-hidden="true" /> Back
          </Button>
          <div className="flex items-center gap-2">
            {last ? (
              <Button variant="ghost" size="lg" onClick={() => setStep(0)}>
                Start again
              </Button>
            ) : null}
            <Button ref={nextButton} size="lg" className="font-semibold" onClick={() => (last ? finish() : setStep(step + 1))}>
              {last ? (noDocs ? "Finish: add a document" : "Finish") : "Next step"} <ArrowRightIcon aria-hidden="true" />
            </Button>
          </div>
        </nav>
        <p className="sr-only" aria-live="polite">
          {live}
        </p>
      </div>
    </>
  )
}

function StepPanel({ index, data, onOpen }: { index: number; data: Step; onOpen: () => void }) {
  const [hot, setHot] = useState<number | null>(null)
  const narrow = useMediaQuery("(max-width: 639px)")
  const Icon = data.icon
  return (
    <article
      data-step-panel={index}
      aria-labelledby={`tutorial-step-${index + 1}`}
      className="grid items-start gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
    >
      <div data-copy className="flex min-w-0 flex-col items-start gap-3">
        <h2 id={`tutorial-step-${index + 1}`} className="display text-[24px] leading-tight font-semibold tracking-tight text-ink">
          {data.name}
        </h2>
        <p className="max-w-[52ch] text-[15px] leading-relaxed text-[#c9cad0]">{data.lede}</p>
        <ol className="my-1 flex w-full flex-col gap-0.5">
          {data.points.map((p, i) => (
            <li
              key={p.title}
              onPointerEnter={() => setHot(i)}
              onPointerLeave={() => setHot(null)}
              className={cn("-mx-2.5 grid grid-cols-[24px_minmax(0,1fr)] items-start gap-3 rounded-md px-2.5 py-2 transition-colors", hot === i && "bg-panel")}
            >
              <PinNumber n={i + 1} />
              <p className="text-[14px] leading-relaxed text-sub [overflow-wrap:anywhere] [&_code]:font-mono [&_code]:text-[12.5px] [&_code]:text-[#c9cad0]">
                <strong className="font-medium text-ink">{p.title}</strong>
                {p.text}
              </p>
            </li>
          ))}
        </ol>
        <Button variant="outline" size="lg" onClick={onOpen}>
          <Icon aria-hidden="true" /> Open {TAB_TITLES[data.tab]}
        </Button>
      </div>
      <figure className="m-0 min-w-0">
        <div
          className="max-sm:-mx-5 max-sm:overflow-x-auto max-sm:px-5 max-sm:pb-2"
          tabIndex={narrow ? 0 : undefined}
          role={narrow ? "region" : undefined}
          aria-label={narrow ? `Screenshot of ${TAB_TITLES[data.tab]}, scrolls sideways` : undefined}
        >
          <div className="max-sm:w-[680px]">
            <Shot index={index} data={data} hot={hot} />
          </div>
        </div>
        {narrow ? <figcaption className="mt-1 text-[12px] text-sub">Scroll sideways to see the whole screen.</figcaption> : null}
      </figure>
    </article>
  )
}

function PinNumber({ n, className, style }: { n: number; className?: string; style?: React.CSSProperties }) {
  return (
    <span
      aria-hidden="true"
      style={style}
      className={cn(
        "tnum inline-flex size-6 items-center justify-center rounded-full border-[1.5px] border-ink bg-background text-[12px] leading-none font-semibold text-ink",
        className
      )}
    >
      {n}
    </span>
  )
}

/* The screenshot with a dimmed layer, clear windows over each point, outlines, and
   curved arrows from each numbered pin. Line widths follow the rendered size. */
function Shot({ index, data, hot }: { index: number; data: Step; hot: number | null }) {
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const { shot, points } = data
  const H = (100 * shot.height) / shot.width // viewBox height, 100 across

  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const unit = width ? 100 / width : 0.12 // viewBox units per CSS pixel
  const pinPx = clamp(width * 0.044, 18, 26)
  const marks = points.map((p, i) => {
    const box = { x: p.box[0], y: (p.box[1] * H) / 100, w: p.box[2] - p.box[0], h: ((p.box[3] - p.box[1]) * H) / 100 }
    const pin = { x: p.pin[0], y: (p.pin[1] * H) / 100 }
    const radius = (pinPx / 2) * unit
    // The nearest point of the outline to the pin; no arrow when the pin sits on the outline
    const tx = clamp(pin.x, box.x, box.x + box.w)
    const ty = clamp(pin.y, box.y, box.y + box.h)
    const dx = tx - pin.x
    const dy = ty - pin.y
    const distance = Math.hypot(dx, dy)
    let arrow = ""
    let head = ""
    if (distance >= radius + 8 * unit) {
      const ux = dx / distance
      const uy = dy / distance
      const start = { x: pin.x + ux * (radius + 3 * unit), y: pin.y + uy * (radius + 3 * unit) }
      const tip = { x: tx - ux * 3 * unit, y: ty - uy * 3 * unit }
      const length = Math.hypot(tip.x - start.x, tip.y - start.y)
      const bend = Math.min(length * 0.22, 26 * unit) * (i % 2 ? -1 : 1)
      const control = { x: (start.x + tip.x) / 2 - uy * bend, y: (start.y + tip.y) / 2 + ux * bend }
      const hx = tip.x - control.x
      const hy = tip.y - control.y
      const hl = Math.hypot(hx, hy) || 1
      const ax = hx / hl
      const ay = hy / hl
      const size = 8 * unit
      const base = { x: tip.x - ax * size, y: tip.y - ay * size }
      arrow = `M${start.x} ${start.y}Q${control.x} ${control.y} ${base.x + ax * unit} ${base.y + ay * unit}`
      head = `M${tip.x} ${tip.y}L${base.x - ay * size * 0.55} ${base.y + ax * size * 0.55}L${base.x + ay * size * 0.55} ${base.y - ax * size * 0.55}Z`
    }
    return { box, pin: p.pin, arrow, head }
  })
  const maskId = `shot-mask-${index}`

  return (
    <div ref={frame} data-frame className="relative overflow-hidden rounded-lg border border-[#3a3c42] bg-background">
      <img
        src={shot.src}
        width={shot.width}
        height={shot.height}
        alt={shot.alt}
        decoding="async"
        loading={index === 0 ? "eager" : "lazy"}
        className="block h-auto w-full"
      />
      <svg viewBox={`0 0 100 ${H}`} aria-hidden="true" focusable="false" className="pointer-events-none absolute inset-0 size-full overflow-visible">
        <defs>
          <mask id={maskId}>
            <rect x={0} y={0} width={100} height={H} fill="#fff" />
            {marks.map((m, i) => (
              <rect key={i} x={m.box.x} y={m.box.y} width={m.box.w} height={m.box.h} rx={4 * unit} fill="#000" />
            ))}
          </mask>
        </defs>
        <rect data-scrim x={0} y={0} width={100} height={H} fill="rgb(8 9 10 / 0.6)" mask={`url(#${maskId})`} />
        {marks.map((m, i) => (
          <g key={i} className={cn("transition-opacity duration-200", hot != null && hot !== i && "opacity-25")}>
            <rect data-box x={m.box.x} y={m.box.y} width={m.box.w} height={m.box.h} rx={4 * unit} fill="none" stroke="var(--ink)" strokeWidth={1.5 * unit} />
            {m.arrow ? <path data-arrow d={m.arrow} fill="none" stroke="var(--ink)" strokeWidth={1.5 * unit} strokeLinecap="round" /> : null}
            {m.head ? <path data-head d={m.head} fill="var(--ink)" /> : null}
          </g>
        ))}
      </svg>
      {marks.map((m, i) => (
        <span
          key={i}
          data-pin
          className={cn("absolute z-[1] -translate-x-1/2 -translate-y-1/2 transition-opacity duration-200", hot != null && hot !== i && "opacity-35")}
          style={{ left: `${m.pin[0]}%`, top: `${m.pin[1]}%` }}
        >
          <PinNumber n={i + 1} style={{ width: pinPx, height: pinPx }} className="shadow-[0_0_0_3px_rgb(18_19_20/0.75)]" />
        </span>
      ))}
    </div>
  )
}

/* The 3D stage of the five steps (three.js). Decorative: the step list carries the
   content, so it leaves the page when WebGL isn't available. */
function Stage({ step, onPick }: { step: number; onPick: (step: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const scene = useRef<TutorialScene | null>(null)
  const stepRef = useRef(step)
  const pickRef = useRef(onPick)
  const [hidden, setHidden] = useState(false)
  stepRef.current = step
  pickRef.current = onPick

  useEffect(() => {
    if (!webglAvailable()) {
      setHidden(true)
      return
    }
    let gone = false
    const lose = () => {
      scene.current?.dispose()
      scene.current = null
      setHidden(true)
    }
    // The scene animates with the page's GSAP
    ;(window as unknown as { gsap: typeof gsap }).gsap = gsap
    // Loaded after the tab has painted, so the tap is answered first
    const url = "/static/tutorial3d.js"
    const timer = window.setTimeout(() => {
      import(/* @vite-ignore */ url)
        .then(({ createTutorialScene }) => {
          if (gone || !ref.current) return
          scene.current = createTutorialScene(ref.current, {
            reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)"),
            onPick: (s: number) => pickRef.current(s),
            onLost: lose,
          }) as TutorialScene
          scene.current.show(stepRef.current)
          scene.current.start()
        })
        .catch((err) => {
          console.warn("The tutorial's 3D view isn't available here:", err)
          if (!gone) setHidden(true)
        })
    }, 30)
    return () => {
      gone = true
      window.clearTimeout(timer)
      scene.current?.dispose()
      scene.current = null
    }
  }, [])

  useEffect(() => {
    scene.current?.show(step)
  }, [step])

  if (hidden) return null
  return (
    <div
      ref={ref}
      data-settle
      aria-hidden="true"
      className="tutorial-stage relative h-[clamp(200px,26vw,300px)] overflow-hidden [@media(max-height:900px)]:h-[clamp(150px,18vw,200px)] rounded-lg border border-hairline bg-[var(--color-surface-1)]"
    />
  )
}
