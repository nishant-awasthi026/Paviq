import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { useDialogs } from "@/components/dialogs"
import { apiFetch, notifyError } from "@/lib/api"
import { assignFolderColours, NO_FOLDER_COLOUR, topFolder } from "@/lib/folders"
import type { KbDocument, RagConfig, RagOptions, Tab, User } from "@/lib/types"

const TABS: Tab[] = ["tutorial", "kb", "config", "chat", "embed", "metrics"]

export const TAB_TITLES: Record<Tab, string> = {
  tutorial: "Tutorial",
  kb: "Knowledge base",
  config: "Configuration",
  chat: "Playground",
  embed: "Embed",
  metrics: "Metrics",
}

function tabFromHash(): Tab {
  const hash = location.hash.replace(/^#\/?/, "") as Tab
  return TABS.includes(hash) ? hash : "kb"
}

type TabOptions = { focus?: string; pasteTitle?: string }

type Workspace = {
  user: User
  tab: Tab
  setTab: (tab: Tab, opts?: TabOptions) => void
  /** an element id to focus once the new screen has rendered (an upload field, a heading) */
  pendingFocus: string | null
  clearPendingFocus: () => void
  /** a title to start a pasted document with: a question the assistant couldn't answer */
  pendingPaste: string | null
  clearPendingPaste: () => void
  /** the screen holding unsaved changes, so leaving it asks first */
  setUnsaved: (screen: string | null) => void
  folders: string[]
  docs: KbDocument[]
  docsLoaded: boolean
  config: RagConfig | null
  options: RagOptions | null
  setConfig: (cfg: RagConfig) => void
  refreshKnowledgeBase: () => Promise<void>
  loadConfig: () => Promise<RagConfig | null>
  folderColour: (path: string | null | undefined) => string
  /** documents per folder, subfolders included */
  folderCount: (path: string) => number
  logout: (notify?: boolean) => void
}

const WorkspaceContext = createContext<Workspace | null>(null)

export function useWorkspace() {
  const ws = useContext(WorkspaceContext)
  if (!ws) throw new Error("useWorkspace needs <WorkspaceProvider>")
  return ws
}

export function WorkspaceProvider({
  user,
  onLogout,
  children,
}: {
  user: User
  onLogout: (notify?: boolean) => void
  children: ReactNode
}) {
  const [tab, setTabState] = useState<Tab>(tabFromHash)
  const [pendingFocus, setPendingFocus] = useState<string | null>(null)
  const [pendingPaste, setPendingPaste] = useState<string | null>(null)
  const dialogs = useDialogs()
  const unsaved = useRef<string | null>(null)
  const tabRef = useRef(tab)
  tabRef.current = tab
  const [folders, setFolders] = useState<string[]>([])
  const [docs, setDocs] = useState<KbDocument[]>([])
  const [docsLoaded, setDocsLoaded] = useState(false)
  const [config, setConfig] = useState<RagConfig | null>(null)
  const [options, setOptions] = useState<RagOptions | null>(null)

  const setUnsaved = useCallback((screen: string | null) => {
    unsaved.current = screen
  }, [])

  const setTab = useCallback(
    (next: Tab, opts?: TabOptions) => {
      const go = () => {
        unsaved.current = null
        setTabState(next)
        setPendingFocus(opts?.focus ?? null)
        setPendingPaste(opts?.pasteTitle ?? null)
        if (location.hash !== `#${next}`) history.replaceState(null, "", `#${next}`)
        window.scrollTo(0, 0)
      }
      const screen = unsaved.current
      if (!screen || next === tabRef.current) return go()
      void dialogs
        .confirm({
          title: "Leave without saving?",
          description: `Your changes in ${screen} haven't been saved. Leaving discards them.`,
          confirmLabel: "Leave without saving",
          destructive: true,
        })
        .then((ok) => ok && go())
    },
    [dialogs]
  )

  useEffect(() => {
    document.title = `${TAB_TITLES[tab]} · Paviq Studio`
  }, [tab])

  useEffect(() => {
    const onHash = () => setTabState(tabFromHash())
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])

  const refreshKnowledgeBase = useCallback(async () => {
    const [f, d] = await Promise.all([
      apiFetch<{ folders: string[] }>("/api/kb/folders"),
      apiFetch<{ total: number; documents: KbDocument[] }>("/api/kb/documents"),
    ])
    setFolders(f.folders || [])
    setDocs(d.documents || [])
    setDocsLoaded(true)
  }, [])

  const loadConfig = useCallback(async () => {
    const cfg = await apiFetch<RagConfig>("/api/rag/config")
    setConfig(cfg)
    return cfg
  }, [])

  useEffect(() => {
    Promise.all([
      apiFetch<RagOptions>("/api/rag/options").then(setOptions),
      loadConfig(),
      refreshKnowledgeBase(),
    ]).catch(notifyError)
  }, [loadConfig, refreshKnowledgeBase])

  const colours = useMemo(() => assignFolderColours(folders.concat(docs.map((d) => d.folder_path))), [folders, docs])

  const folderColour = useCallback(
    (path: string | null | undefined) => colours.get(topFolder(path)) || NO_FOLDER_COLOUR,
    [colours]
  )

  const folderCount = useCallback(
    (path: string) => docs.filter((d) => d.folder_path === path || d.folder_path.startsWith(`${path}/`)).length,
    [docs]
  )

  const value: Workspace = {
    user,
    tab,
    setTab,
    pendingFocus,
    clearPendingFocus: () => setPendingFocus(null),
    pendingPaste,
    clearPendingPaste: () => setPendingPaste(null),
    setUnsaved,
    folders,
    docs,
    docsLoaded,
    config,
    options,
    setConfig,
    refreshKnowledgeBase,
    loadConfig,
    folderColour,
    folderCount,
    logout: onLogout,
  }

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>
}

/** Unsaved changes ask before they're lost: closing the page, or opening another screen */
export function useUnsavedGuard(dirty: boolean, screen: string) {
  const { setUnsaved } = useWorkspace()
  useEffect(() => {
    if (!dirty) return
    setUnsaved(screen)
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ""
    }
    window.addEventListener("beforeunload", onUnload)
    return () => {
      setUnsaved(null)
      window.removeEventListener("beforeunload", onUnload)
    }
  }, [dirty, screen, setUnsaved])
}
