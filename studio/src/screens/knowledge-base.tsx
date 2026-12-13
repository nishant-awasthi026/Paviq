import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react"
import { hotkeysCoreFeature, syncDataLoaderFeature } from "@headless-tree/core"
import { useTree } from "@headless-tree/react"
import { type ColumnDef, type PaginationState, type SortingState, useTable } from "@tanstack/react-table"
import {
  CheckIcon,
  EllipsisIcon,
  FileTextIcon,
  FolderPlusIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCwIcon,
  ScanTextIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"
import { useIsMobile } from "@/hooks/use-mobile"

import { useDialogs } from "@/components/dialogs"
import { PageHeader, Section } from "@/components/shell"
import { Badge } from "@/components/reui/badge"
import { DataGrid, DataGridContainer, dataGridFeatures, type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header"
import { DataGridPagination } from "@/components/reui/data-grid/data-grid-pagination"
import { DataGridScrollArea } from "@/components/reui/data-grid/data-grid-scroll-area"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import { FileType, getFileType } from "@/components/reui/file-type"
import { Tree, TreeItem, TreeItemLabel } from "@/components/reui/tree"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Progress } from "@/components/ui/progress"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useFileUpload } from "@/hooks/use-file-upload"
import { apiFetch, notifyError } from "@/lib/api"
import { folderLabel } from "@/lib/folders"
import { formatCount, formatPassages, splitTags, timeAgo } from "@/lib/format"
import type { KbDocument, KbDocumentDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useWorkspace } from "@/state/workspace"

const ACCEPT = ".pdf,.docx,.xlsx,.pptx,.md,.markdown,.txt"

export function KnowledgeBaseScreen() {
  const ws = useWorkspace()
  const dialogs = useDialogs()
  const { docs, folders, docsLoaded, refreshKnowledgeBase } = ws
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null)
  const [tagFilter, setTagFilter] = useState("")
  const [refreshing, setRefreshing] = useState(false)
  const [reindexing, setReindexing] = useState(false)
  const [inspecting, setInspecting] = useState<KbDocumentDetail | null>(null)
  const [uploadFolder, setUploadFolder] = useState("")

  // Picking a folder filters the documents and pre-fills uploads
  const pickFolder = (fp: string | null) => {
    setSelectedFolder(fp)
    if (fp) setUploadFolder(fp)
  }

  const filtered = useMemo(() => {
    const wanted = splitTags(tagFilter).map((t) => t.toLowerCase())
    return docs.filter((d) => {
      if (selectedFolder && !(d.folder_path === selectedFolder || d.folder_path.startsWith(`${selectedFolder}/`))) return false
      if (wanted.length && !(d.tags || []).some((t) => wanted.includes(t.toLowerCase()))) return false
      return true
    })
  }, [docs, selectedFolder, tagFilter])

  const passages = useMemo(() => docs.reduce((n, d) => n + (d.total_chunks ?? d.chunk_count ?? 0), 0), [docs])
  const lastAdded = useMemo(
    () => docs.reduce<string | null>((latest, d) => (d.created_at && (!latest || d.created_at > latest) ? d.created_at : latest), null),
    [docs]
  )

  const jumpToUpload = () => {
    const card = document.getElementById("kb-upload")
    card?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" })
    document.getElementById("upload-dropzone")?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (ws.pendingFocus === "upload-dropzone") {
      const t = setTimeout(jumpToUpload, 80)
      ws.clearPendingFocus()
      return () => clearTimeout(t)
    }
  }, [ws])

  async function refresh() {
    setRefreshing(true)
    try {
      await refreshKnowledgeBase()
    } catch (err) {
      notifyError(err)
    } finally {
      setRefreshing(false)
    }
  }

  async function confirmReindex() {
    const ok = await dialogs.confirm({
      title: `Reindex ${docs.length === 1 ? "1 document" : `${formatCount(docs.length)} documents`}?`,
      description: "Every document is split and indexed again with the current configuration. Answers may be slower until it finishes.",
      confirmLabel: "Reindex all",
    })
    if (ok) await reindex()
  }

  async function reindex() {
    setReindexing(true)
    try {
      const res = await apiFetch<{ reindexed_files: number; reindexed_dumps: number }>("/api/kb/reindex", { method: "POST" })
      toast.success(
        `Reindexed ${res.reindexed_files} file${res.reindexed_files === 1 ? "" : "s"} and ${res.reindexed_dumps} text entr${res.reindexed_dumps === 1 ? "y" : "ies"}`
      )
      await refreshKnowledgeBase()
    } catch (err) {
      notifyError(err)
    } finally {
      setReindexing(false)
    }
  }

  async function inspect(doc: KbDocument) {
    try {
      setInspecting(await apiFetch<KbDocumentDetail>(`/api/kb/documents/${encodeURIComponent(doc.doc_id)}`))
    } catch (err) {
      notifyError(err)
    }
  }

  return (
    <>
      <PageHeader
        id="kb-title"
        title="Knowledge base"
        description="The documents your assistant answers from, organised in folders and tags."
        actions={
          <>
            <Button variant="ghost" size="lg" onClick={refresh} disabled={refreshing}>
              {refreshing ? <Spinner /> : <RefreshCwIcon aria-hidden="true" />}
              {refreshing ? "Refreshing…" : "Refresh"}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="icon-lg" aria-label={reindexing ? "More actions, reindexing" : "More actions"} />}
              >
                {reindexing ? <Spinner /> : <EllipsisIcon aria-hidden="true" />}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72">
                <DropdownMenuItem disabled={reindexing || !docs.length} onClick={() => void confirmReindex()} className="items-start">
                  <RotateCwIcon className="mt-0.5" aria-hidden="true" />
                  <span>
                    <span className="block">Reindex all</span>
                    <span className="block text-[12px] text-sub">Split and index every document again with the current configuration</span>
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {/* With no documents the empty state carries the white Upload, so the header's steps back */}
            <Button size="lg" variant={docsLoaded && !docs.length ? "outline" : "default"} className="font-semibold" onClick={jumpToUpload}>
              <UploadIcon aria-hidden="true" />
              Upload files
            </Button>
          </>
        }
      />

      <div className="flex flex-col gap-10 px-5 pt-6 pb-16 md:px-8">
        <SpecLine
          items={[
            { label: "Documents", value: docsLoaded ? formatCount(docs.length) : null },
            { label: "Folders", value: docsLoaded ? formatCount(folders.length) : null },
            { label: "Passages", value: docsLoaded ? formatCount(passages) : null, note: docsLoaded ? "what answers are made from" : undefined },
            { label: "Last added", value: docsLoaded ? (lastAdded ? timeAgo(lastAdded) : "Nothing yet") : null },
          ]}
        />

        <div className="grid gap-10 xl:grid-cols-[256px_minmax(0,1fr)]">
          <FolderPanel selected={selectedFolder} onSelect={pickFolder} />

          <Section
            title={
              <span className="inline-flex items-baseline gap-2">
                Documents <span className="tnum text-[14px] font-normal text-sub">{formatCount(filtered.length)}</span>
              </span>
            }
            description="Everything indexed in this workspace. Inspect a document to see its passages."
            actions={
              <InputGroup className="h-9 w-56">
                <InputGroupInput
                  aria-label="Filter documents by tag"
                  placeholder="Filter by tag"
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                />
                {tagFilter ? (
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton size="icon-xs" aria-label="Clear the tag filter" onClick={() => setTagFilter("")}>
                      <XIcon />
                    </InputGroupButton>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>
            }
          >
            {selectedFolder ? (
              <div className="mb-3 flex items-center gap-2 text-[13px] text-sub">
                <span className="size-3 flex-none" style={{ background: ws.folderColour(selectedFolder) }} aria-hidden="true" />
                Showing <span className="font-mono text-ink">{selectedFolder}</span> and its subfolders
                <Button variant="ghost" size="xs" onClick={() => setSelectedFolder(null)}>
                  Show all
                </Button>
              </div>
            ) : null}
            <DocumentsGrid
              docs={filtered}
              loaded={docsLoaded}
              filtered={Boolean(selectedFolder || tagFilter.trim())}
              selectedFolder={selectedFolder}
              tagFilter={tagFilter.trim()}
              onClearFilters={() => {
                setSelectedFolder(null)
                setTagFilter("")
              }}
              onUpload={jumpToUpload}
              onInspect={inspect}
            />
          </Section>
        </div>

        <div className="grid gap-10 border-t border-hairline pt-8 lg:grid-cols-2">
          <UploadPanel folder={uploadFolder} onFolderChange={setUploadFolder} />
          <PastePanel defaultFolder={selectedFolder ?? ""} />
        </div>
      </div>

      <Sheet open={Boolean(inspecting)} onOpenChange={(open) => !open && setInspecting(null)}>
        <SheetContent side="right" className="w-full gap-0 border-l border-hairline bg-panel p-0 sm:max-w-xl">
          {inspecting ? (
            <>
              <SheetHeader className="gap-1 border-b border-hairline px-6 pt-6 pb-4">
                <div className="flex items-start gap-3 pr-8">
                  <span className="band min-h-10" style={{ background: ws.folderColour(inspecting.folder_path) }} aria-hidden="true" />
                  <div className="min-w-0">
                    <SheetTitle className="truncate font-mono text-[15px] font-medium">
                      {inspecting.file_name || inspecting.doc_id}
                    </SheetTitle>
                    <SheetDescription className="text-[13px]">
                      {folderLabel(inspecting.folder_path)} · {formatPassages(inspecting.chunks.length)} · Tags:{" "}
                      {(inspecting.tags || []).join(", ") || "none"}
                    </SheetDescription>
                  </div>
                </div>
              </SheetHeader>
              <ScrollArea className="min-h-0 flex-1">
                <ol className="divide-y divide-hairline">
                  {inspecting.chunks.map((c, i) => (
                    <li key={i} className="px-6 py-4">
                      <p className="tnum mb-1.5 text-[11px] font-semibold text-sub">
                        Passage {i + 1} / {inspecting.chunks.length}
                      </p>
                      <p className="text-[14px] leading-relaxed whitespace-pre-wrap text-ink">{c.text}</p>
                    </li>
                  ))}
                </ol>
              </ScrollArea>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  )
}

/* -------------------------------------------------------------------------- */

/** The workspace's spec line: label over value, columns ruled by hairlines */
export function SpecLine({
  items,
}: {
  items: { label: string; value: ReactNode | null; mono?: boolean; note?: ReactNode; title?: string; action?: ReactNode }[]
}) {
  return (
    <dl data-settle className="grid grid-cols-2 border-y border-hairline md:grid-cols-4">
      {items.map((item, i) => (
        <div
          key={item.label}
          className={cn(
            "min-w-0 px-4 py-3.5 first:pl-0",
            i % 2 === 1 && "border-l border-hairline",
            i >= 2 && "max-md:border-t max-md:border-hairline max-md:pl-0 max-md:[&:nth-child(4)]:pl-4",
            i === 2 && "md:border-l md:border-hairline"
          )}
        >
          <dt className="text-[12px] font-medium text-sub">{item.label}</dt>
          <dd
            title={item.title}
            className={cn("mt-1 truncate text-[20px] leading-tight text-ink", item.mono ? "font-mono text-[15px] leading-[26px]" : "tnum font-semibold")}
          >
            {item.value ?? <Skeleton className="mt-1.5 h-4 w-20" />}
          </dd>
          {item.note ? <dd className="mt-0.5 truncate text-[12px] text-sub">{item.note}</dd> : null}
          {item.action ? <dd className="mt-2">{item.action}</dd> : null}
        </div>
      ))}
    </dl>
  )
}

/* -------------------------------------------------------------------------- */
/* Folders: a tree from the folder paths, each top-level folder in its colour */

type FolderNode = { id: string; name: string; children: string[] }

function buildFolderNodes(folders: string[]) {
  const nodes: Record<string, FolderNode> = { root: { id: "root", name: "All", children: [] } }
  for (const path of [...folders].sort()) {
    const parts = path.split("/").filter(Boolean)
    parts.forEach((part, i) => {
      const id = parts.slice(0, i + 1).join("/")
      const parent = i === 0 ? "root" : parts.slice(0, i).join("/")
      if (!nodes[id]) nodes[id] = { id, name: part, children: [] }
      if (!nodes[parent]) nodes[parent] = { id: parent, name: parent.split("/").pop() || parent, children: [] }
      if (!nodes[parent].children.includes(id)) nodes[parent].children.push(id)
    })
  }
  return nodes
}

function FolderPanel({ selected, onSelect }: { selected: string | null; onSelect: (fp: string | null) => void }) {
  const ws = useWorkspace()
  const dialogs = useDialogs()
  const [newFolder, setNewFolder] = useState("")
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const nodes = useMemo(() => buildFolderNodes(ws.folders), [ws.folders])

  async function create(e: FormEvent) {
    e.preventDefault()
    const folderPath = newFolder.trim()
    if (!folderPath) return
    setCreating(true)
    try {
      await apiFetch("/api/kb/folders", { method: "POST", json: { folder_path: folderPath } })
      setNewFolder("")
      toast.success("Folder created")
      await ws.refreshKnowledgeBase()
    } catch (err) {
      notifyError(err)
    } finally {
      setCreating(false)
    }
  }

  async function rename(fp: string) {
    const next = await dialogs.prompt({
      title: "Rename folder",
      label: "New folder path",
      hint: "Use a slash for a subfolder, like support/billing.",
      defaultValue: fp,
      confirmLabel: "Rename",
      mono: true,
    })
    if (!next || next.trim() === fp) return
    setBusy(true)
    try {
      await apiFetch("/api/kb/folders", { method: "PATCH", json: { old_folder_path: fp, new_folder_path: next.trim() } })
      if (selected === fp) onSelect(next.trim())
      toast.success("Folder renamed")
      await ws.refreshKnowledgeBase()
    } catch (err) {
      notifyError(err)
    } finally {
      setBusy(false)
    }
  }

  async function remove(fp: string) {
    const count = ws.folderCount(fp)
    const ok = await dialogs.confirm({
      title: `Delete ${fp}?`,
      description: `This deletes the folder, its subfolders and ${count === 1 ? "the 1 document" : `all ${count} documents`} inside. It can't be undone.`,
      confirmLabel: "Delete folder",
      destructive: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      await apiFetch(`/api/kb/folders?folder_path=${encodeURIComponent(fp)}`, { method: "DELETE" })
      if (selected === fp || selected?.startsWith(`${fp}/`)) onSelect(null)
      toast.success("Folder deleted")
      await ws.refreshKnowledgeBase()
    } catch (err) {
      notifyError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Folders" description="Pick a folder to filter documents and pre-fill uploads.">
      <form onSubmit={create} className="mb-4 flex gap-2">
        <Input
          aria-label="New folder path"
          placeholder="e.g. support/billing"
          value={newFolder}
          onChange={(e) => setNewFolder(e.target.value)}
          className="h-9 font-mono text-[13px]"
          required
        />
        <Button type="submit" variant="outline" size="lg" disabled={creating}>
          {creating ? <Spinner /> : <FolderPlusIcon aria-hidden="true" />}
          Create
        </Button>
      </form>

      <button
        type="button"
        onClick={() => onSelect(null)}
        aria-pressed={selected === null}
        className={cn(
          "mb-1 flex h-9 w-full items-center justify-between rounded-md px-2.5 text-left text-[14px] text-sidebar-foreground hover:bg-accent",
          selected === null && "bg-raised text-ink outline outline-1 -outline-offset-1 outline-ink"
        )}
      >
        All documents
        <span className="tnum text-[13px] text-sub">{formatCount(ws.docs.length)}</span>
      </button>

      {!ws.docsLoaded ? (
        <div className="space-y-2 pt-1" aria-busy="true">
          <Skeleton className="h-7 w-3/4" />
          <Skeleton className="h-7 w-1/2" />
          <Skeleton className="h-7 w-2/3" />
        </div>
      ) : nodes.root.children.length === 0 ? (
        <p className="px-2.5 py-3 text-[13px] text-sub">No folders yet. Create one above, or type a folder name when you upload.</p>
      ) : (
        <FolderTree key={ws.folders.join("|")} nodes={nodes} selected={selected} onSelect={onSelect} />
      )}

      {selected ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-sub" title={selected}>
            {selected}
          </span>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => rename(selected)}>
            <PencilIcon aria-hidden="true" />
            Rename
          </Button>
          <Button variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={busy} onClick={() => remove(selected)}>
            <Trash2Icon aria-hidden="true" />
            Delete
          </Button>
        </div>
      ) : null}
    </Section>
  )
}

function FolderTree({
  nodes,
  selected,
  onSelect,
}: {
  nodes: Record<string, FolderNode>
  selected: string | null
  onSelect: (fp: string | null) => void
}) {
  const ws = useWorkspace()
  const indent = 16
  const tree = useTree<FolderNode>({
    initialState: { expandedItems: Object.keys(nodes).filter((id) => id !== "root" && !id.includes("/")) },
    indent,
    rootItemId: "root",
    // The accessible name carries the count too, so it matches what's on screen
    getItemName: (item) => {
      const count = ws.folderCount(item.getId())
      return `${item.getItemData().name} ${count} ${count === 1 ? "document" : "documents"}`
    },
    isItemFolder: (item) => (item.getItemData()?.children?.length ?? 0) > 0,
    onPrimaryAction: (item) => onSelect(item.getId()),
    dataLoader: {
      getItem: (id) => nodes[id],
      getChildren: (id) => nodes[id]?.children ?? [],
    },
    features: [syncDataLoaderFeature, hotkeysCoreFeature],
  })

  return (
    <Tree indent={indent} tree={tree} aria-label="Folders" className="gap-0.5">
      {tree.getItems().map((item) => {
        const id = item.getId()
        const isSelected = selected === id
        return (
          <TreeItem key={id} item={item} className="w-full">
            <TreeItemLabel
              className={cn(
                "h-9 gap-2 rounded-md bg-transparent pr-2 text-left text-[14px] text-sidebar-foreground hover:bg-accent not-in-data-[folder=true]:ps-8",
                isSelected && "bg-raised text-ink outline outline-1 -outline-offset-1 outline-ink"
              )}
            >
              <span className="size-3 flex-none" style={{ background: ws.folderColour(id) }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate" title={id}>
                {item.getItemData().name}
              </span>{" "}
              <span className="tnum text-[13px] text-sub">
                {formatCount(ws.folderCount(id))}
                <span className="sr-only"> {ws.folderCount(id) === 1 ? "document" : "documents"}</span>
              </span>
            </TreeItemLabel>
          </TreeItem>
        )
      })}
    </Tree>
  )
}

/* -------------------------------------------------------------------------- */
/* Documents                                                                  */

function DocumentsGrid({
  docs,
  loaded,
  filtered,
  selectedFolder,
  tagFilter,
  onClearFilters,
  onUpload,
  onInspect,
}: {
  docs: KbDocument[]
  loaded: boolean
  filtered: boolean
  selectedFolder: string | null
  tagFilter: string
  onClearFilters: () => void
  onUpload: () => void
  onInspect: (doc: KbDocument) => void
}) {
  const ws = useWorkspace()
  const isMobile = useIsMobile()
  const dialogs = useDialogs()
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 })
  const [sorting, setSorting] = useState<SortingState>([])
  const [removing, setRemoving] = useState<Set<string>>(new Set())

  useEffect(() => setPagination((p) => ({ ...p, pageIndex: 0 })), [selectedFolder, tagFilter])

  async function editTags(doc: KbDocument) {
    const next = await dialogs.prompt({
      title: "Edit tags",
      description: doc.file_name || doc.title || doc.doc_id,
      label: "Tags",
      hint: "Separate tags with commas.",
      defaultValue: (doc.tags || []).join(", "),
      confirmLabel: "Save tags",
    })
    if (next === null) return
    try {
      await apiFetch(`/api/kb/documents/${encodeURIComponent(doc.doc_id)}`, { method: "PATCH", json: { tags: splitTags(next) } })
      toast.success("Document tags updated")
      await ws.refreshKnowledgeBase()
    } catch (err) {
      notifyError(err)
    }
  }

  async function remove(doc: KbDocument) {
    const title = doc.file_name || doc.title || doc.doc_id
    const ok = await dialogs.confirm({
      title: `Delete ${title}?`,
      description: "Your assistant stops answering from it right away. It can't be undone.",
      confirmLabel: "Delete document",
      destructive: true,
    })
    if (!ok) return
    // Struck in place first, so nothing vanishes silently
    setRemoving((s) => new Set(s).add(doc.doc_id))
    try {
      await apiFetch(`/api/kb/documents/${encodeURIComponent(doc.doc_id)}`, { method: "DELETE" })
      await new Promise((r) => setTimeout(r, 360))
      toast.success("Document deleted")
      await ws.refreshKnowledgeBase()
    } catch (err) {
      notifyError(err)
    } finally {
      setRemoving((s) => {
        const next = new Set(s)
        next.delete(doc.doc_id)
        return next
      })
    }
  }

  const columns = useMemo<ColumnDef<DataGridFeatures, KbDocument>[]>(
    () => [
      {
        id: "band",
        header: () => <span className="sr-only">Folder colour</span>,
        cell: ({ row }) => (
          <span className="band h-9 min-h-0" style={{ background: ws.folderColour(row.original.folder_path) }} aria-hidden="true" />
        ),
        size: 20,
        enableSorting: false,
        meta: { cellClassName: "py-1.5 pe-0", headerClassName: "pe-0" },
      },
      {
        id: "name",
        accessorFn: (d) => d.file_name || d.title || d.doc_id,
        header: ({ column }) => <DataGridColumnHeader title="Document" column={column} />,
        cell: ({ row }) => {
          const d = row.original
          const name = d.file_name || d.title || d.doc_id
          const isText = d.source_type === "text_dump"
          return (
            <div className="flex min-w-0 items-center gap-3">
              {isText ? (
                <FileType type="txt" variant="mono" size="sm" label="TEXT" className="flex-none" aria-hidden="true" />
              ) : (
                <FileType type={getFileType(name)} variant="mono" size="sm" className="flex-none" aria-hidden="true" />
              )}
              <div className="min-w-0">
                <button
                  type="button"
                  title={name}
                  aria-label={`Inspect ${name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onInspect(d)
                  }}
                  className={cn(
                    "block max-w-full truncate rounded-sm text-left font-mono text-[13px] text-ink underline-offset-3 hover:underline",
                    removing.has(d.doc_id) && "struck"
                  )}
                >
                  {name}
                </button>
                {d.preview ? <p className="truncate text-[12px] text-sub">{d.preview}</p> : null}
              </div>
            </div>
          )
        },
        size: 240,
        meta: { fillWidth: true },
      },
      {
        id: "folder",
        accessorFn: (d) => d.folder_path || "",
        header: ({ column }) => <DataGridColumnHeader title="Folder" column={column} />,
        cell: ({ row }) => (
          <span className={cn("truncate text-[13px]", row.original.folder_path ? "text-ink" : "text-sub")}>
            {folderLabel(row.original.folder_path)}
          </span>
        ),
        size: 130,
      },
      {
        id: "chunks",
        accessorFn: (d) => d.total_chunks ?? d.chunk_count ?? 0,
        header: ({ column }) => <DataGridColumnHeader title="Passages" column={column} />,
        cell: (info) => <span className="tnum">{formatCount(info.getValue() as number)}</span>,
        size: 76,
        meta: { headerClassName: "text-right", cellClassName: "text-right" },
      },
      {
        id: "tags",
        header: "Tags",
        cell: ({ row }) =>
          row.original.tags?.length ? (
            <div className="flex flex-wrap gap-1">
              {row.original.tags.map((t) => (
                <Badge key={t} variant="outline" size="sm" className="h-auto px-1.5 py-0.5 text-[12px] leading-4 font-normal text-sub">
                  {t}
                </Badge>
              ))}
            </div>
          ) : (
            <span className="text-[13px] text-faint">None</span>
          ),
        size: 150,
        enableSorting: false,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => {
          const d = row.original
          const name = d.file_name || d.title || d.doc_id
          return removing.has(d.doc_id) ? (
            <span className="stamp text-destructive">
              <Trash2Icon className="size-3" aria-hidden="true" /> Removed
            </span>
          ) : (
            <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`More actions for ${name}`} />}>
                  <EllipsisIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
                  <DropdownMenuItem onClick={() => onInspect(d)}>
                    <ScanTextIcon /> Inspect passages
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => editTags(d)}>
                    <PencilIcon /> Edit tags
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={() => remove(d)}>
                    <Trash2Icon /> Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        },
        size: 52,
        enableSorting: false,
        meta: { cellClassName: "text-right" },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ws.folderColour, removing]
  )

  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: docs,
    pageCount: Math.ceil(docs.length / pagination.pageSize),
    getRowId: (row: KbDocument) => row.doc_id,
    // On a phone the colour band stands for the folder, and tags are one tap away in the inspector
    state: { pagination, sorting, columnVisibility: { folder: !isMobile, tags: !isMobile } },
    onPaginationChange: setPagination,
    onSortingChange: setSorting,
  })

  if (loaded && docs.length === 0) {
    return filtered ? (
      <Empty className="rounded-md border border-dashed border-hairline py-12">
        <EmptyHeader>
          <EmptyTitle>No documents match these filters</EmptyTitle>
          <EmptyDescription>
            Nothing in {selectedFolder ? <span className="font-mono text-ink">{selectedFolder}</span> : "this workspace"}
            {tagFilter ? (
              <>
                {" "}
                is tagged <span className="font-mono text-ink">{tagFilter}</span>
              </>
            ) : null}
            .
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={onClearFilters}>
            Clear filters
          </Button>
        </EmptyContent>
      </Empty>
    ) : (
      <Empty className="rounded-md border border-dashed border-hairline py-14">
        <EmptyHeader>
          <EmptyMedia variant="icon" className="border border-hairline bg-panel">
            <FileTextIcon />
          </EmptyMedia>
          <EmptyTitle>No documents yet</EmptyTitle>
          <EmptyDescription>Upload files or paste text to give your assistant something to answer from.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={onUpload} className="font-semibold">
            <UploadIcon aria-hidden="true" /> Upload files
          </Button>
        </EmptyContent>
      </Empty>
    )
  }

  return (
    <DataGrid
      table={table}
      recordCount={docs.length}
      isLoading={!loaded}
      loadingMode="skeleton"
      onRowClick={(row) => onInspect(row)}
      tableLayout={{ headerSticky: false, rowBorder: true, headerBackground: false, width: "fixed" }}
      tableClassNames={{ bodyRow: "cursor-pointer hover:bg-panel" }}
    >
      <div className="w-full space-y-3">
        <DataGridContainer className="rounded-md border-hairline">
          <DataGridScrollArea>
            <DataGridTable />
          </DataGridScrollArea>
        </DataGridContainer>
        {docs.length > pagination.pageSize ? <DataGridPagination sizes={[10, 25, 50]} /> : null}
      </div>
    </DataGrid>
  )
}

/* -------------------------------------------------------------------------- */
/* Adding documents                                                           */

function UploadPanel({ folder, onFolderChange }: { folder: string; onFolderChange: (v: string) => void }) {
  const ws = useWorkspace()
  const [tags, setTags] = useState("")
  const [phase, setPhase] = useState<"idle" | "uploading" | "done" | "failed">("idle")
  const [status, setStatus] = useState("")
  const [elapsed, setElapsed] = useState(0)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  const [{ files, isDragging, errors }, { removeFile, clearFiles, openFileDialog, getInputProps, handleDragEnter, handleDragLeave, handleDragOver, handleDrop }] =
    useFileUpload({ multiple: true, accept: ACCEPT, maxSize: 50 * 1024 * 1024 })

  useEffect(() => () => void (timer.current && clearInterval(timer.current)), [])

  const clock = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`)

  async function upload(e: FormEvent) {
    e.preventDefault()
    const list = files.map((f) => f.file).filter((f): f is File => f instanceof File)
    if (!list.length) {
      openFileDialog()
      return
    }
    const fd = new FormData()
    list.forEach((f) => fd.append("files", f))
    fd.append("folder_path", folder.trim())
    fd.append("tags", tags.trim())
    let seconds = 0
    setElapsed(0)
    setPhase("uploading")
    setStatus(`Uploading ${list.length} file${list.length === 1 ? "" : "s"}…`)
    timer.current = setInterval(() => setElapsed(++seconds), 1000)
    try {
      const res = await apiFetch<{ files: number; total_points: number }>("/api/kb/files", { method: "POST", body: fd })
      setPhase("done")
      setStatus(`Indexed ${res.files} file${res.files === 1 ? "" : "s"} · ${formatPassages(res.total_points)} · ${clock(seconds)}`)
      toast.success(`Uploaded ${res.files} file${res.files === 1 ? "" : "s"} · ${formatPassages(res.total_points)} indexed`)
      clearFiles()
      await ws.refreshKnowledgeBase()
    } catch (err) {
      setPhase("failed")
      setStatus("Upload failed")
      notifyError(err)
    } finally {
      if (timer.current) clearInterval(timer.current)
      setTimeout(() => setPhase((p) => (p === "uploading" ? p : "idle")), 4000)
    }
  }

  return (
    <Section
      id="kb-upload"
      title="Upload files"
      description="PDF, Word, Excel, PowerPoint, Markdown or text. Each file is split into passages and indexed."
    >
      <form onSubmit={upload} className="flex flex-col gap-4">
        <div
          id="upload-dropzone"
          role="button"
          tabIndex={0}
          onClick={openFileDialog}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault()
              openFileDialog()
            }
          }}
          onDragEnter={handleDragEnter}
          onDragLeave={handleDragLeave}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          className={cn(
            "flex min-h-32 flex-col items-center justify-center gap-2 rounded-md border border-dashed border-[#4a4d54] bg-panel px-4 py-6 text-center transition-colors hover:border-sub",
            isDragging && "border-ink bg-raised"
          )}
        >
          <div className="flex items-center gap-1.5" aria-hidden="true">
            {["pdf", "docx", "xlsx", "pptx", "md", "txt"].map((t) => (
              <FileType key={t} type={t} variant="mono" size="xs" />
            ))}
          </div>
          <p className="text-[14px] text-ink">
            {isDragging ? "Drop to add them" : "Drop files here, or choose files"}
          </p>
          <p className="text-[12px] text-sub">.pdf .docx .xlsx .pptx .md .txt</p>
        </div>
        {/* Outside the drop area: a control inside a button can't be reached properly */}
        <input {...getInputProps()} className="sr-only" tabIndex={-1} aria-hidden="true" />

        {errors.length ? (
          <p role="alert" className="text-[13px] text-destructive">
            {errors[0]}
          </p>
        ) : null}

        {files.length ? (
          <ul className="divide-y divide-hairline rounded-md border border-hairline" aria-label="Files to upload">
            {files.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-3 py-2">
                <FileType type={getFileType(f.file.name)} variant="mono" size="xs" className="flex-none" />
                <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-ink">{f.file.name}</span>
                <span className="tnum text-[12px] text-sub">{Math.max(1, Math.round(f.file.size / 1024))} KB</span>
                <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${f.file.name}`} onClick={() => removeFile(f.id)}>
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="upload-folder-input">Folder</FieldLabel>
            <Input
              id="upload-folder-input"
              placeholder="e.g. policies"
              value={folder}
              onChange={(e) => onFolderChange(e.target.value)}
              className="h-9 font-mono text-[13px]"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="upload-tags-input">Tags</FieldLabel>
            <Input id="upload-tags-input" placeholder="e.g. faq, billing" value={tags} onChange={(e) => setTags(e.target.value)} className="h-9" />
          </Field>
        </div>

        {phase !== "idle" ? (
          <div role="status" className="space-y-1.5">
            <Progress value={phase === "uploading" ? null : 100} aria-label="Upload progress" />
            <div className="flex justify-between text-[12px] text-sub">
              <span className="inline-flex items-center gap-1.5">
                {phase === "done" ? <CheckIcon className="size-3.5" aria-hidden="true" /> : null}
                {status}
              </span>
              <span className="tnum">{clock(elapsed)}</span>
            </div>
          </div>
        ) : null}

        {files.length || phase === "uploading" ? (
          <Button type="submit" size="lg" disabled={phase === "uploading"} className="font-semibold">
            {phase === "uploading" ? (
              <>
                <Spinner /> Uploading…
              </>
            ) : (
              `Upload ${files.length} file${files.length === 1 ? "" : "s"}`
            )}
          </Button>
        ) : null}
      </form>
    </Section>
  )
}

function PastePanel({ defaultFolder }: { defaultFolder: string }) {
  const ws = useWorkspace()
  const { pendingPaste, clearPendingPaste } = ws
  useEffect(() => {
    if (pendingPaste) clearPendingPaste()
  }, [pendingPaste, clearPendingPaste])
  const [busy, setBusy] = useState(false)
  const [folder, setFolder] = useState(defaultFolder)
  useEffect(() => setFolder(defaultFolder), [defaultFolder])

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const data = new FormData(form)
    const title = String(data.get("title") ?? "").trim()
    const text = String(data.get("text") ?? "").trim()
    if (!title || !text) return
    setBusy(true)
    try {
      const res = await apiFetch<{ points?: number }>("/api/kb/dumps", {
        method: "POST",
        json: { folder_path: folder.trim(), tags: splitTags(String(data.get("tags") ?? "")), dumps: [{ title, text }] },
      })
      ;(form.elements.namedItem("title") as HTMLInputElement).value = ""
      ;(form.elements.namedItem("text") as HTMLTextAreaElement).value = ""
      toast.success(`Text saved · ${formatPassages(res.points ?? 1)} indexed`)
      await ws.refreshKnowledgeBase()
    } catch (err) {
      notifyError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Paste text" description="Add a policy, FAQ answer or note without making a file.">
      <form onSubmit={save}>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="dump-title-input">Title</FieldLabel>
            <Input
              id="dump-title-input"
              name="title"
              placeholder="e.g. Refund policy"
              defaultValue={ws.pendingPaste ?? undefined}
              required
              className="h-9"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="dump-folder-input">Folder</FieldLabel>
              <Input
                id="dump-folder-input"
                placeholder="e.g. support/faq"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                className="h-9 font-mono text-[13px]"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="dump-tags-input">Tags</FieldLabel>
              <Input id="dump-tags-input" name="tags" placeholder="e.g. billing, policy" className="h-9" />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="dump-content-input">Content</FieldLabel>
            <Textarea
              id="dump-content-input"
              name="text"
              rows={5}
              required
              placeholder="Paste the text your assistant should know…"
              className="min-h-32"
            />
          </Field>
          <Button type="submit" variant="outline" size="lg" disabled={busy}>
            {busy ? (
              <>
                <Spinner /> Saving…
              </>
            ) : (
              "Save text"
            )}
          </Button>
        </FieldGroup>
      </form>
    </Section>
  )
}
