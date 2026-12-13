import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"

import { DialogProvider } from "@/components/dialogs"
import { NetworkDialog } from "@/components/network-dialog"
import { AppSidebar } from "@/components/shell"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ApiError, apiFetch, getToken, notifyError, setRestoreHandler, setToken, setUnauthorizedHandler } from "@/lib/api"
import { settle, useGSAP } from "@/lib/motion"
import type { Tab, User } from "@/lib/types"
import { AuthScreen } from "@/screens/auth"
import { useWorkspace, WorkspaceProvider } from "@/state/workspace"

// Every screen loads on demand, so the sign-in page stays small
const KnowledgeBaseScreen = lazy(() => import("@/screens/knowledge-base").then((m) => ({ default: m.KnowledgeBaseScreen })))
const ConfigurationScreen = lazy(() => import("@/screens/configuration"))
const PlaygroundScreen = lazy(() => import("@/screens/playground"))
const EmbedScreen = lazy(() => import("@/screens/embed"))
const MetricsScreen = lazy(() => import("@/screens/metrics"))
const TutorialScreen = lazy(() => import("@/screens/tutorial"))

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [booting, setBooting] = useState(Boolean(getToken()))

  const logout = useCallback((notify = true) => {
    setToken(null)
    setUser(null)
    if (notify) toast("Logged out")
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(() => logout(false))
    return () => setUnauthorizedHandler(null)
  }, [logout])

  const init = useCallback(async () => {
    if (!getToken()) {
      setBooting(false)
      return
    }
    try {
      setUser(await apiFetch<User>("/api/auth/me"))
    } catch (err) {
      // The connection dialog explains the problem; load everything again once it's back
      if ((err as ApiError).network) setRestoreHandler(() => void init())
      else notifyError(err)
    } finally {
      setBooting(false)
    }
  }, [])

  useEffect(() => {
    void init()
  }, [init])

  return (
    <TooltipProvider delay={300}>
      <DialogProvider>
        {booting ? (
          <BootScreen />
        ) : user ? (
          <WorkspaceProvider key={user.customer_id} user={user} onLogout={logout}>
            <Studio />
          </WorkspaceProvider>
        ) : (
          <AuthScreen onSignedIn={init} />
        )}
        <NetworkDialog />
        <Toaster position="bottom-right" />
      </DialogProvider>
    </TooltipProvider>
  )
}

function BootScreen() {
  return (
    <div className="grid min-h-svh place-items-center" aria-busy="true" aria-label="Loading Paviq Studio">
      <Skeleton className="h-2 w-40" />
    </div>
  )
}

const SCREENS: Record<Tab, React.ComponentType> = {
  kb: KnowledgeBaseScreen,
  config: ConfigurationScreen,
  chat: PlaygroundScreen,
  embed: EmbedScreen,
  metrics: MetricsScreen,
  tutorial: TutorialScreen,
}

function Studio() {
  const { tab, pendingFocus, clearPendingFocus } = useWorkspace()
  const Screen = SCREENS[tab]

  // Focus moves to a screen's heading (or a named control) once that screen exists:
  // a lazy screen can take a moment to arrive
  useEffect(() => {
    if (!pendingFocus) return
    let frame = 0
    const started = performance.now()
    const tryFocus = () => {
      const el = document.getElementById(pendingFocus)
      if (el) {
        el.focus({ preventScroll: false })
        clearPendingFocus()
      } else if (performance.now() - started < 4000) {
        frame = requestAnimationFrame(tryFocus)
      } else {
        clearPendingFocus()
      }
    }
    frame = requestAnimationFrame(tryFocus)
    return () => cancelAnimationFrame(frame)
  }, [pendingFocus, tab, clearPendingFocus])

  return (
    <SidebarProvider style={{ "--sidebar-width": "232px" } as React.CSSProperties}>
      <a
        href="#studio-main"
        className="sr-only z-50 rounded-md bg-ink px-3 py-2 text-[#121314] focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <AppSidebar />
      <SidebarInset id="studio-main" className="min-w-0 bg-background">
        <div key={tab} className="flex min-h-svh min-w-0 flex-col">
          <Suspense fallback={<ScreenFallback />}>
            <Settled>
              <Screen />
            </Settled>
          </Suspense>
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

/* A screen that has just opened settles in, so it's clear what changed. This mounts
   with the screen, lazy or not, so its sections exist when it runs. */
function Settled({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useGSAP(
    () => {
      const sections = ref.current?.querySelectorAll("[data-settle]")
      if (sections?.length) settle(sections)
    },
    { scope: ref }
  )
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  )
}

function ScreenFallback() {
  return (
    <div className="space-y-3 px-8 pt-8" aria-busy="true">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-4 w-80" />
    </div>
  )
}
