import { useEffect, useRef, useState, type ReactNode } from "react"
import { useGSAP } from "@gsap/react"
import gsap from "gsap"
import {
  BookOpenIcon,
  ChartColumnIcon,
  CircleDotIcon,
  CodeXmlIcon,
  FolderIcon,
  HouseIcon,
  LogOutIcon,
  MessageSquareTextIcon,
  RouteIcon,
  SlidersHorizontalIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Tab } from "@/lib/types"
import { TAB_TITLES, useWorkspace } from "@/state/workspace"
import { cn } from "@/lib/utils"

const NAV: { group: string; items: { tab: Tab; icon: typeof FolderIcon }[] }[] = [
  { group: "Learn", items: [{ tab: "tutorial", icon: RouteIcon }] },
  {
    group: "Build",
    items: [
      { tab: "kb", icon: FolderIcon },
      { tab: "config", icon: SlidersHorizontalIcon },
    ],
  },
  { group: "Test", items: [{ tab: "chat", icon: MessageSquareTextIcon }] },
  { group: "Ship", items: [{ tab: "embed", icon: CodeXmlIcon }] },
  { group: "Measure", items: [{ tab: "metrics", icon: ChartColumnIcon }] },
]

export function AppSidebar() {
  const { tab, setTab, user, logout } = useWorkspace()
  const { isMobile, setOpenMobile } = useSidebar()
  const workspaceName = user.business_name || user.customer_id || "Workspace"
  const initial = (user.name || "U")[0].toUpperCase()

  const go = (next: Tab) => {
    setTab(next, isMobile ? { focus: `${next}-title` } : undefined)
    if (isMobile) setOpenMobile(false)
  }

  return (
    <Sidebar role="navigation" aria-label="Studio" className="border-r border-sidebar-border">
      <SidebarHeader className="px-4 pt-5 pb-3">
        <div className="flex min-w-0 items-center gap-2.5 px-1">
          <BrandMark />
          <div className="min-w-0">
            <p className="display truncate text-[17px] leading-tight font-bold text-ink">Paviq Studio</p>
            <p className="truncate text-xs text-sub" title={workspaceName}>
              {workspaceName}
            </p>
          </div>
        </div>
      </SidebarHeader>

      <SidebarContent className="gap-0 px-2">
        <nav aria-label="Primary">
          {NAV.map(({ group, items }) => (
            <SidebarGroup key={group} className="py-1.5">
              <SidebarGroupLabel className="h-6 text-[11px] font-semibold text-sub">{group}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {items.map(({ tab: t, icon: Icon }) => (
                    <SidebarMenuItem key={t}>
                    <SidebarMenuButton
                      isActive={tab === t}
                      aria-current={tab === t ? "page" : undefined}
                      onClick={() => go(t)}
                      className={cn(
                        "h-9 rounded-md px-2.5 text-[14px] text-sidebar-foreground",
                        "data-active:bg-raised data-active:font-medium data-active:text-ink",
                        "data-active:outline data-active:outline-1 data-active:-outline-offset-1 data-active:outline-ink"
                      )}
                    >
                      <Icon aria-hidden="true" />
                      <span>{TAB_TITLES[t]}</span>
                    </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>

      <SidebarFooter className="gap-3 border-t border-sidebar-border px-3 py-3">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton render={<a href="/" />} className="h-8 px-2 text-[13px] text-sub hover:text-ink">
              <HouseIcon aria-hidden="true" />
              <span>Paviq home page</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              render={<a href="/docs" target="_blank" rel="noopener" />}
              className="h-8 px-2 text-[13px] text-sub hover:text-ink"
            >
              <BookOpenIcon aria-hidden="true" />
              <span>Documentation</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <div className="flex items-center gap-2.5 px-1">
          <span
            aria-hidden="true"
            className="grid size-8 flex-none place-items-center rounded-md border border-hairline bg-panel text-[13px] font-semibold text-ink"
          >
            {initial}
          </span>
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[13px] font-medium text-ink">{user.name || "User"}</p>
            <p className="truncate text-xs text-sub" title={user.email}>
              {user.email}
            </p>
            <p className="truncate font-mono text-[12px] text-faint" title={user.customer_id}>
              ID: {user.customer_id}
            </p>
          </div>
          <Tooltip>
            <TooltipTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label="Log out" onClick={() => logout(true)} />}
            >
              <LogOutIcon aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>Log out</TooltipContent>
          </Tooltip>
        </div>
      </SidebarFooter>
    </Sidebar>
  )
}

/** The Paviq mark, on every screen: it links back to the Paviq home page */
export function BrandMark({ className }: { className?: string }) {
  return (
    <a href="/" title="Paviq home page" className={cn("flex-none rounded-md", className)}>
      <img src="/static/logo-mark.png" alt="Paviq home page" width={32} height={32} className="block size-8" />
    </a>
  )
}

/** Each screen's header: title, one-line purpose, and the screen's actions */
export function PageHeader({
  id,
  title,
  description,
  actions,
}: {
  id: string
  title: string
  description: ReactNode
  actions?: ReactNode
}) {
  const { isMobile } = useSidebar()
  return (
    <header
      data-settle
      className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-hairline px-5 pt-6 pb-5 md:px-8 md:pt-7 [@media(max-height:480px)]:items-center [@media(max-height:480px)]:gap-y-2 [@media(max-height:480px)]:py-3"
    >
      <div className="flex min-w-0 items-start gap-3">
        {/* The sidebar folds away on small screens; the mark stays, so the brand and the way home never leave */}
        {isMobile ? <BrandMark className="mt-0.5" /> : null}
        {isMobile ? (
          <SidebarTrigger
            className="-ml-1 size-9 flex-none border border-hairline"
            aria-label="Open navigation"
          />
        ) : null}
        <div className="min-w-0">
          <h1 id={id} tabIndex={-1} className="display text-[26px] leading-tight font-semibold text-ink outline-none md:text-[28px]">
            {title}
          </h1>
          <p className="mt-1 max-w-[68ch] text-sub [@media(max-height:480px)]:hidden">{description}</p>
        </div>
      </div>
      {actions ? (
        <div data-page-actions className="flex flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  )
}

/**
 * Unsaved changes keep their way out in reach. While the header's Save is on screen it does the job;
 * once it scrolls away, the same three things rise from the bottom edge. Never both at once, so the
 * page still has one white action.
 */
export function SaveBar({
  dirty,
  busy,
  onSave,
  onDiscard,
}: {
  dirty: boolean
  busy: "" | "save" | "discard" | string
  onSave: () => void
  onDiscard: () => void
}) {
  const [headerVisible, setHeaderVisible] = useState(true)
  const [mounted, setMounted] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  const show = dirty && !headerVisible

  useEffect(() => {
    const target = document.querySelector("[data-page-actions]")
    if (!target) return
    const io = new IntersectionObserver(([entry]) => setHeaderVisible(entry.isIntersecting), { threshold: 0.5 })
    io.observe(target)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (show) setMounted(true)
  }, [show])

  // Toasts rise above the bar instead of covering Save
  useEffect(() => {
    if (!mounted) return
    document.body.dataset.saveBar = ""
    return () => {
      delete document.body.dataset.saveBar
    }
  }, [mounted])

  useGSAP(
    () => {
      const el = bar.current
      if (!el) return
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      if (show) {
        gsap.fromTo(el, reduce ? { opacity: 0 } : { yPercent: 100 }, { opacity: 1, yPercent: 0, duration: 0.22, ease: "power2.out" })
      } else {
        gsap.to(el, {
          ...(reduce ? { opacity: 0 } : { yPercent: 100 }),
          duration: 0.16,
          ease: "power2.in",
          onComplete: () => setMounted(false),
        })
      }
    },
    { dependencies: [show, mounted] }
  )

  if (!mounted) return null
  return (
    <div
      ref={bar}
      role="region"
      aria-label="Unsaved changes"
      className="sticky bottom-0 z-30 mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-hairline bg-panel px-5 py-3 md:px-8"
    >
      <span className="stamp mr-auto text-sub">
        <CircleDotIcon className="size-3" aria-hidden="true" />
        Unsaved changes
      </span>
      <Button variant="ghost" size="lg" onClick={onDiscard} disabled={Boolean(busy)}>
        Discard changes
      </Button>
      <Button size="lg" className="font-semibold" onClick={onSave} disabled={Boolean(busy)}>
        {busy === "save" ? "Saving…" : "Save changes"}
      </Button>
    </div>
  )
}

/** A titled region inside a screen: hairline-ruled, never a floating card */
export function Section({
  title,
  description,
  actions,
  children,
  className,
  id,
  titleId,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  id?: string
  titleId?: string
}) {
  return (
    <section data-settle id={id} aria-labelledby={titleId} className={cn("min-w-0", className)}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id={titleId} tabIndex={titleId ? -1 : undefined} className="display text-[18px] leading-snug font-semibold text-ink outline-none">
            {title}
          </h2>
          {description ? <p className="mt-0.5 max-w-[70ch] text-[13px] text-sub">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  )
}
