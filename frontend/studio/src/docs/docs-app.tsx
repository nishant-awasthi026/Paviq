// The docs page at /docs: a sticky header with search, the section nav on the left (ReUI
// Scrollspy, with one selection box that glides to the section you're reading), the content,
// and "On this page" on the right. Read mode: the page serves reading, motion only marks state.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ArrowUpRightIcon, HouseIcon, MenuIcon, SearchIcon } from "lucide-react"

import { CopyPromptButton } from "@/components/copy-prompt"
import { Scrollspy } from "@/components/reui/scrollspy"
import { Button } from "@/components/ui/button"
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Kbd } from "@/components/ui/kbd"
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { buildAgentPrompt, PLACEHOLDER_KEY } from "@/lib/agent-prompt"
import { TOKEN_KEY } from "@/lib/api"
import { gsap, prefersReducedMotion } from "@/lib/motion"
import { snippetParams } from "@/lib/snippets"
import type { Widget } from "@/lib/types"
import { cn } from "@/lib/utils"
import { DocsContext, type DocsInfo } from "@/docs/context"
import { NAV, SECTIONS } from "@/docs/nav"
import { AiPrompt, Configuration, Introduction, KnowledgeBase, Playground, Quickstart } from "@/docs/sections-build"
import { ApiReference, Embed, Install, Limits, Metrics, Troubleshooting, WidgetReference } from "@/docs/sections-ship"

const HEADER_OFFSET = 72 // the sticky header plus a little air above a section's top rule

/** Scroll to a section or heading, put the address in the bar, and move focus there for keyboard and screen-reader users */
function goTo(id: string, instant = false) {
  const el = document.getElementById(id)
  if (!el) return
  const top = el.getBoundingClientRect().top + window.scrollY - HEADER_OFFSET
  window.scrollTo({ top, behavior: instant || prefersReducedMotion() ? "auto" : "smooth" })
  history.replaceState(null, "", `#${id}`)
  const heading = el.matches("h2, h3") ? el : el.querySelector<HTMLElement>("h2, h3")
  if (heading) {
    if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1")
    heading.focus({ preventScroll: true })
  }
}

function usePersonalWidget() {
  const [widget, setWidget] = useState<Widget | null>(null)
  useEffect(() => {
    const token = localStorage.getItem(TOKEN_KEY)
    if (!token) return
    const ctrl = new AbortController()
    // Signed in to the studio on this browser: the snippets and the prompt can carry the real key
    fetch("/api/widget", { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((w: Widget | null) => w && w.public_key && setWidget(w))
      .catch(() => {})
    return () => ctrl.abort()
  }, [])
  return widget
}

export default function DocsApp() {
  const widget = usePersonalWidget()
  const info = useMemo<DocsInfo>(() => {
    const origin = location.origin
    return widget
      ? { origin, widget, params: snippetParams(widget, location.href), personal: true }
      : { origin, widget: null, params: { key: PLACEHOLDER_KEY, src: `${origin}/static/widget.js`, api: null }, personal: false }
  }, [widget])

  const [active, setActive] = useState(SECTIONS[0].id)
  const [menuOpen, setMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const pending = useRef<string | null>(null)

  // Ctrl+K or ⌘K anywhere, or "/" outside a field, opens search
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const inField = e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable=true]")
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !inField)) {
        e.preventDefault()
        setSearchOpen((o) => !o)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // A link to a heading (#embed-why) lands on it at once, like the browser's own jump. Fonts and
  // highlighted code still change heights above it for a moment, so it stays pinned to the
  // heading while the page settles: until the reader scrolls, types or clicks, or 4 seconds pass.
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1))
    const main = document.getElementById("doc-content")
    if (!id || !document.getElementById(id) || !main) return
    const land = () => goTo(id, true)
    const frame = requestAnimationFrame(land)
    const resize = new ResizeObserver(land)
    resize.observe(main)
    const release = () => {
      resize.disconnect()
      window.removeEventListener("wheel", release)
      window.removeEventListener("touchstart", release)
      window.removeEventListener("keydown", release)
      window.removeEventListener("pointerdown", release)
    }
    window.addEventListener("wheel", release, { passive: true })
    window.addEventListener("touchstart", release, { passive: true })
    window.addEventListener("keydown", release)
    window.addEventListener("pointerdown", release)
    const timer = window.setTimeout(release, 4000)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      release()
    }
  }, [])

  // Dialogs lock scrolling while open, so a pick waits until the dialog has closed
  const goAfterClose = useCallback((id: string, close: () => void) => {
    pending.current = id
    close()
  }, [])
  const flushPending = useCallback((open: boolean) => {
    if (open || !pending.current) return
    const id = pending.current
    pending.current = null
    requestAnimationFrame(() => goTo(id))
  }, [])

  const prompt = useCallback(
    () =>
      buildAgentPrompt({
        params: info.personal ? info.params : null,
        origin: info.origin,
        allowedDomains: info.widget?.allowed_domains,
        paused: info.widget ? !info.widget.enabled : false,
      }),
    [info]
  )

  return (
    <DocsContext.Provider value={info}>
      <TooltipProvider delay={300}>
        <div className="min-h-svh bg-ground text-ink">
          <a
            href="#doc-content"
            className="sr-only z-50 rounded-md bg-ink px-3 py-2 text-[13px] font-medium text-ground focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
          >
            Skip to the documentation
          </a>

          <header className="sticky top-0 z-40 border-b border-hairline bg-ground">
            <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-4 md:px-6">
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open the docs menu" onClick={() => setMenuOpen(true)}>
                <MenuIcon aria-hidden="true" />
              </Button>
              <a href="/" className="flex flex-none items-center gap-2.5 rounded-md" title="Paviq home page">
                <img src="/static/logo-mark.png" alt="" width={28} height={28} className="size-7" />
                <span className="text-[15px] font-semibold tracking-[-0.01em]">Paviq</span>
                <span className="text-[15px] text-sub">Docs</span>
                <span className="sr-only">, Paviq home page</span>
              </a>

              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                className="ms-auto flex h-9 items-center gap-2 rounded-md border border-hairline bg-panel px-2.5 text-[13px] text-sub transition-colors duration-150 hover:border-[#43464d] hover:text-ink md:ms-6 md:w-72"
                aria-keyshortcuts="Control+K Meta+K"
              >
                <SearchIcon aria-hidden="true" className="size-4" />
                <span className="sr-only md:not-sr-only">Search the docs</span>
                <Kbd aria-hidden="true" className="ms-auto hidden border border-hairline bg-ground text-[11px] text-sub md:inline-flex">
                  Ctrl K
                </Kbd>
              </button>

              <nav aria-label="Paviq" className="ms-auto hidden items-center gap-1 md:flex">
                <Button variant="ghost" render={<a href="/" />} nativeButton={false} className="text-sub hover:text-ink">
                  <HouseIcon aria-hidden="true" /> Home
                </Button>
                <Button variant="outline" render={<a href="/app" />} nativeButton={false}>
                  Open studio <ArrowUpRightIcon aria-hidden="true" />
                </Button>
              </nav>
            </div>
          </header>

          <div className="mx-auto flex max-w-[1440px]">
            <aside className="sticky top-14 hidden h-[calc(100svh-3.5rem)] w-64 flex-none overflow-y-auto border-r border-hairline py-8 lg:block">
              <SectionNav active={active} onActive={setActive} />
            </aside>

            <main id="doc-content" tabIndex={-1} className="min-w-0 flex-1 px-5 pt-12 pb-24 outline-none md:px-10 xl:px-16">
              <div className="mx-auto max-w-[880px]">
                <Introduction />
                <Quickstart />
                <AiPrompt />
                <KnowledgeBase />
                <Configuration />
                <Playground />
                <Embed />
                <Install />
                <WidgetReference />
                <Metrics />
                <ApiReference />
                <Limits />
                <Troubleshooting />
                <footer className="mt-16 flex flex-col gap-4 border-t border-hairline pt-8 text-[13.5px] text-sub sm:flex-row sm:items-center sm:justify-between">
                  <span>Paviq documentation</span>
                  <span className="flex flex-wrap gap-x-5 gap-y-2">
                    <a className="hover:text-ink" href="/">Home page</a>
                    <a className="hover:text-ink" href="/app">Studio</a>
                    <a className="hover:text-ink" href="#introduction" onClick={(e) => (e.preventDefault(), goTo("introduction"))}>
                      Back to top
                    </a>
                  </span>
                </footer>
              </div>
            </main>

            <aside className="sticky top-14 hidden h-[calc(100svh-3.5rem)] w-64 flex-none overflow-y-auto py-12 pe-6 xl:block" aria-label="On this page">
              <OnThisPage active={active} />
              <div className="mt-10 rounded-lg border border-hairline p-4">
                <p className="text-[13px] font-medium text-ink">Building with an AI tool?</p>
                <p className="mt-1 text-[12.5px] leading-[1.5] text-sub">A prompt that tells Claude Code, Cursor or Codex what Paviq is and how to install it.</p>
                <CopyPromptButton size="sm" className="mt-3 w-full" getPrompt={prompt} />
              </div>
            </aside>
          </div>

          <Sheet open={menuOpen} onOpenChange={setMenuOpen} onOpenChangeComplete={flushPending}>
            <SheetContent side="left" className="w-[300px] gap-0 border-hairline bg-rail p-0">
              <SheetHeader className="border-b border-hairline px-4 py-4">
                <SheetTitle className="text-[15px]">Docs</SheetTitle>
              </SheetHeader>
              <div className="overflow-y-auto py-4">
                <PlainNav active={active} onPick={(id) => goAfterClose(id, () => setMenuOpen(false))} />
              </div>
            </SheetContent>
          </Sheet>

          <CommandDialog
            open={searchOpen}
            onOpenChange={setSearchOpen}
            onOpenChangeComplete={flushPending}
            title="Search the docs"
            description="Find a section or a heading"
            className="border border-hairline bg-raised sm:max-w-lg"
          >
            {/* CommandDialog is only the dialog: cmdk's items need a Command root inside it */}
            <Command className="bg-raised">
              <CommandInput placeholder="e.g. allowed websites, WordPress, rate limit" />
              <CommandList className="max-h-[min(420px,60svh)]">
                <CommandEmpty>Nothing matches. Try a platform, a setting or an error code.</CommandEmpty>
                {NAV.map((g) => (
                  <CommandGroup key={g.group} heading={g.group}>
                    {g.items.flatMap((item) => [
                      <CommandItem
                        key={item.id}
                        value={`${item.title} ${item.id}`}
                        keywords={item.keywords ? item.keywords.split(" ") : undefined}
                        onSelect={() => goAfterClose(item.id, () => setSearchOpen(false))}
                      >
                        <span className="text-ink">{item.title}</span>
                      </CommandItem>,
                      ...item.subs.map((s) => (
                        <CommandItem
                          key={s.id}
                          value={`${item.title} ${s.title} ${s.id}`}
                          keywords={s.keywords ? s.keywords.split(" ") : undefined}
                          onSelect={() => goAfterClose(s.id, () => setSearchOpen(false))}
                        >
                          <span className="text-sub">{item.title}</span>
                          <span aria-hidden="true" className="text-faint">
                            /
                          </span>
                          <span className="text-ink">{s.title}</span>
                        </CommandItem>
                      )),
                    ])}
                  </CommandGroup>
                ))}
              </CommandList>
            </Command>
          </CommandDialog>

          <Toaster position="bottom-right" />
        </div>
      </TooltipProvider>
    </DocsContext.Provider>
  )
}

/* -------------------------------------------------------------------------- */
/* Left: sections, tracked by the ReUI Scrollspy                              */

function SectionNav({ active, onActive }: { active: string; onActive: (id: string) => void }) {
  const page = useRef<Document>(document) // the Scrollspy reads the page's own scrolling
  const list = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLSpanElement>(null)
  const first = useRef(true)

  // One selection box that glides to the current section: the move itself says "you're here now"
  useLayoutEffect(() => {
    const link = list.current?.querySelector<HTMLElement>(`[data-scrollspy-anchor="${active}"]`)
    if (!link || !box.current || !list.current) return
    const y = link.getBoundingClientRect().top - list.current.getBoundingClientRect().top
    const to = { y, height: link.offsetHeight, opacity: 1 }
    if (first.current || prefersReducedMotion()) gsap.set(box.current, to)
    else gsap.to(box.current, { ...to, duration: 0.25, ease: "power3.out", overwrite: true })
    first.current = false
  }, [active])

  return (
    <nav aria-label="Documentation">
      <Scrollspy targetRef={page} offset={HEADER_OFFSET + 8} smooth={!prefersReducedMotion()} onUpdate={onActive} className="px-3">
        <div ref={list} className="relative">
          <span
            ref={box}
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 rounded-md bg-raised opacity-0 outline outline-1 -outline-offset-1 outline-ink"
          />
          {NAV.map((g) => (
            <div key={g.group} className="mb-6 last:mb-0">
              <p className="px-3 pb-1.5 text-[12px] font-medium text-faint">{g.group}</p>
              <ul className="flex flex-col gap-0.5">
                {g.items.map((item) => (
                  <li key={item.id}>
                    <a
                      href={`#${item.id}`}
                      data-scrollspy-anchor={item.id}
                      aria-current={active === item.id ? "location" : undefined}
                      className="relative flex min-h-9 items-center rounded-md px-3 py-1.5 text-[14px] leading-snug text-sidebar-foreground transition-colors duration-150 hover:bg-panel hover:text-ink data-[active=true]:text-ink data-[active=true]:hover:bg-transparent"
                    >
                      {item.title}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Scrollspy>
    </nav>
  )
}

/** The menu on small screens: the same map, as plain links that wait for the sheet to close */
function PlainNav({ active, onPick }: { active: string; onPick: (id: string) => void }) {
  return (
    <nav aria-label="Documentation" className="px-3">
      {NAV.map((g) => (
        <div key={g.group} className="mb-6 last:mb-0">
          <p className="px-3 pb-1.5 text-[12px] font-medium text-faint">{g.group}</p>
          <ul className="flex flex-col gap-0.5">
            {g.items.map((item) => (
              <li key={item.id}>
                <a
                  href={`#${item.id}`}
                  onClick={(e) => (e.preventDefault(), onPick(item.id))}
                  aria-current={active === item.id ? "location" : undefined}
                  className={cn(
                    "flex min-h-11 items-center rounded-md px-3 text-[15px] text-sidebar-foreground hover:bg-panel hover:text-ink",
                    active === item.id && "bg-raised text-ink outline outline-1 -outline-offset-1 outline-ink"
                  )}
                >
                  {item.title}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

/* -------------------------------------------------------------------------- */
/* Right: the headings in the section you're reading                          */

/**
 * The heading you've scrolled past most recently, measured on screen. (The ReUI Scrollspy reads
 * offsetTop, which is relative to the nearest positioned box: wrong for headings inside the
 * Quickstart timeline, so this rail measures with getBoundingClientRect instead.)
 */
function useCurrentHeading(ids: string[]) {
  const [current, setCurrent] = useState<string | null>(null)
  const key = ids.join(" ")
  useEffect(() => {
    const list = key ? key.split(" ") : []
    let frame = 0
    const measure = () => {
      frame = 0
      // Nothing is current until the reader has scrolled to the first heading
      let found: string | null = null
      for (const id of list) {
        const el = document.getElementById(id)
        if (el && el.getBoundingClientRect().top <= HEADER_OFFSET + 24) found = id
      }
      setCurrent(found)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      window.removeEventListener("scroll", onScroll)
      cancelAnimationFrame(frame)
    }
  }, [key])
  return current
}

function OnThisPage({ active }: { active: string }) {
  const section = SECTIONS.find((s) => s.id === active) ?? SECTIONS[0]
  const current = useCurrentHeading(section.subs.map((s) => s.id))
  return (
    <div>
      <p className="mb-2 px-2 text-[12px] font-medium text-faint">On this page</p>
      <p className="mb-1.5 px-2 text-[13.5px] font-medium text-ink">{section.title}</p>
      {section.subs.length ? (
        <ul className="flex flex-col gap-0.5">
          {section.subs.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                onClick={(e) => (e.preventDefault(), goTo(s.id))}
                aria-current={current === s.id ? "location" : undefined}
                className={cn(
                  "block rounded-md px-2 py-1.5 text-[13px] leading-snug text-sub transition-colors duration-150 hover:text-ink",
                  current === s.id && "bg-raised text-ink outline outline-1 -outline-offset-1 outline-ink"
                )}
              >
                {s.title}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
