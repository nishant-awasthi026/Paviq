// Building blocks for the docs page. Prose runs at a reading measure; code, tables and
// figures may run wider. Every block is a ReUI or shadcn component dressed in studio tokens.
import { useMemo, useSyncExternalStore, type ReactNode } from "react"
import { type ColumnDef, useTable } from "@tanstack/react-table"
import { CircleAlertIcon, CopyIcon, InfoIcon, LinkIcon, TriangleAlertIcon } from "lucide-react"
import { toast } from "sonner"

import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import {
  CodeBlock,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/reui/code-block/code-block"
import { DataGrid, DataGridContainer, dataGridFeatures, type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import { cn } from "@/lib/utils"

/* -------------------------------------------------------------------------- */
/* Sections and headings                                                       */

export function DocSection({
  id,
  title,
  lead,
  level = 2,
  children,
}: {
  id: string
  title: string
  lead?: ReactNode
  /** 1 for the page's opening section only */
  level?: 1 | 2
  children: ReactNode
}) {
  const Heading = level === 1 ? "h1" : "h2"
  return (
    <section id={id} aria-labelledby={`${id}-title`} data-doc-section className="scroll-mt-20 border-t border-hairline pt-14 pb-4 first:border-t-0 first:pt-0">
      <Heading
        id={`${id}-title`}
        className={cn(
          "group flex items-baseline gap-2 leading-[1.15] font-semibold text-balance text-ink",
          level === 1 ? "text-[34px] tracking-[-0.025em] md:text-[44px]" : "text-[28px] tracking-[-0.02em] md:text-[32px]"
        )}
      >
        {title}
        <HeadingLink id={id} label={title} />
      </Heading>
      {lead ? <p className="mt-4 max-w-[56ch] text-[17px] leading-[1.6] text-[#c9cad0]">{lead}</p> : null}
      <div className="mt-8 flex flex-col gap-5">{children}</div>
    </section>
  )
}

/** A subheading. Under the page's h1 (the introduction) it's an h2, so the outline never skips a level */
export function H3({ id, children, level = 3 }: { id: string; children: string; level?: 2 | 3 }) {
  const Tag = level === 2 ? "h2" : "h3"
  return (
    <Tag id={id} className="group mt-6 flex scroll-mt-20 items-baseline gap-2 text-[19px] leading-snug font-semibold text-ink">
      {children}
      <HeadingLink id={id} label={children} />
    </Tag>
  )
}

function HeadingLink({ id, label }: { id: string; label: string }) {
  async function copy() {
    const url = `${location.origin}${location.pathname}#${id}`
    try {
      await navigator.clipboard.writeText(url)
      toast.success("Link copied")
    } catch {
      toast.error("Your browser blocked copying. Copy the address from the address bar.")
    }
    history.replaceState(null, "", `#${id}`)
  }
  return (
    <button
      type="button"
      onClick={copy}
      className="flex-none translate-y-[1px] rounded-sm p-1 text-sub opacity-0 transition-opacity duration-150 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100"
    >
      <LinkIcon aria-hidden="true" className="size-3.5" />
      <span className="sr-only">Copy link to {label}</span>
    </button>
  )
}

/* -------------------------------------------------------------------------- */
/* Prose                                                                       */

export function P({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("max-w-[60ch] text-[15.5px] leading-[1.7] text-[#d6d6d2]", className)}>{children}</p>
}

export function List({ children, ordered }: { children: ReactNode; ordered?: boolean }) {
  const Tag = ordered ? "ol" : "ul"
  return (
    <Tag
      className={cn(
        "flex max-w-[60ch] flex-col gap-2 ps-5 text-[15.5px] leading-[1.65] text-[#d6d6d2] marker:text-sub [&>li]:text-pretty",
        ordered ? "list-decimal marker:font-mono marker:text-[13px]" : "list-disc"
      )}
    >
      {children}
    </Tag>
  )
}

/** Inline code: file names, attributes, paths, values the reader types */
export function C({ children }: { children: ReactNode }) {
  return <code className="rounded-sm border border-hairline bg-panel px-1 py-px font-mono text-[0.88em] text-ink">{children}</code>
}

/** A studio location, written the way the studio names it */
export function UI({ children }: { children: ReactNode }) {
  return <strong className="font-medium text-ink">{children}</strong>
}

export function A({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="text-ink underline decoration-[#5a5d64] underline-offset-[3px] transition-colors hover:decoration-ink">
      {children}
    </a>
  )
}

/* -------------------------------------------------------------------------- */
/* Notes: a state carries an icon and a word                                  */

const NOTE = {
  note: { icon: InfoIcon, word: "Note" },
  important: { icon: CircleAlertIcon, word: "Important" },
  warning: { icon: TriangleAlertIcon, word: "Careful" },
}

export function Note({ kind = "note", title, children }: { kind?: keyof typeof NOTE; title?: string; children: ReactNode }) {
  const { icon: Icon, word } = NOTE[kind]
  return (
    <Alert className={cn("max-w-[72ch] border-hairline bg-panel", kind === "warning" && "border-[#5c5646]")}>
      <Icon aria-hidden="true" />
      <AlertTitle className="text-ink">
        {word}
        {title ? <span className="font-normal text-[#d6d6d2]">: {title}</span> : null}
      </AlertTitle>
      <AlertDescription className="text-[14.5px] leading-[1.6] text-[#c9cad0]">{children}</AlertDescription>
    </Alert>
  )
}

/* -------------------------------------------------------------------------- */
/* Code                                                                        */

export function Snippet({ code, lang = "html", title, className }: { code: string; lang?: string; title?: string; className?: string }) {
  return (
    <CodeBlock
      code={code}
      language={lang}
      label={`${title || lang.toUpperCase()}, ${lang} code`}
      themes={{ light: "css-variables", dark: "css-variables" }}
      wrap
      className={cn("max-w-[880px] rounded-md border border-hairline bg-[#0f1011]", className)}
    >
      <CodeBlockHeader className="border-hairline bg-panel">
        <CodeBlockTitle className="font-mono text-[12px] text-sub">{title || lang.toUpperCase()}</CodeBlockTitle>
        <CodeBlockCopyButton
          className="ml-auto"
          variant="outline"
          size="sm"
          alwaysVisible
          labels={{ copy: `Copy ${title || "code"}`, copied: "Copied" }}
          onCopy={() => toast.success("Copied")}
          onCopyError={() => toast.error("Your browser blocked copying. Select the code and press Ctrl+C.")}
        >
          <CopyIcon /> Copy
        </CodeBlockCopyButton>
      </CodeBlockHeader>
      <CodeBlockContent />
    </CodeBlock>
  )
}

/* -------------------------------------------------------------------------- */
/* Reference tables                                                            */

const NARROW = "(max-width: 639px)"

/** Phones: tables become stacked rows, since three columns don't fit 390px without clipping */
export function useNarrow() {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(NARROW)
      mql.addEventListener("change", onChange)
      return () => mql.removeEventListener("change", onChange)
    },
    () => window.matchMedia(NARROW).matches
  )
}

export type SpecColumn<T> = { key: keyof T & string; header: string; mono?: boolean; width?: number; render?: (row: T) => ReactNode }

/** A read-only ReUI DataGrid for reference rows: limits, settings, matching rules */
export function SpecTable<T extends Record<string, unknown>>({
  rows,
  columns,
  label,
  className,
}: {
  rows: T[]
  columns: SpecColumn<T>[]
  label: string
  className?: string
}) {
  const defs = useMemo<ColumnDef<DataGridFeatures, T>[]>(
    () =>
      columns.map((c) => ({
        id: c.key,
        header: c.header,
        size: c.width,
        cell: ({ row }) => (
          <div className={cn("py-1 text-[14px] leading-[1.5] whitespace-normal", c.mono ? "font-mono text-[13px] text-ink" : "text-[#d6d6d2]")}>
            {c.render ? c.render(row.original) : (row.original[c.key] as ReactNode)}
          </div>
        ),
      })),
    [columns]
  )
  const table = useTable({
    features: dataGridFeatures,
    columns: defs,
    data: rows,
    state: { pagination: { pageIndex: 0, pageSize: Math.max(10, rows.length) } },
  })
  const narrow = useNarrow()
  if (narrow) {
    const [head, ...rest] = columns
    const value = (c: SpecColumn<T>, r: T) => (c.render ? c.render(r) : (r[c.key] as ReactNode))
    return (
      <ul aria-label={label} className={cn("divide-y divide-hairline rounded-md border border-hairline", className)}>
        {rows.map((r, i) => (
          <li key={i} className="flex flex-col gap-2 px-4 py-3.5">
            <div className={cn("text-[14.5px] text-ink", head.mono ? "font-mono text-[13.5px]" : "font-medium")}>{value(head, r)}</div>
            {rest.map((c) => (
              <div key={c.key} className="text-[14px] leading-[1.5]">
                <div className="text-[12px] text-sub">{c.header}</div>
                <div className={c.mono ? "font-mono text-[13px] text-ink" : "text-[#d6d6d2]"}>{value(c, r)}</div>
              </div>
            ))}
          </li>
        ))}
      </ul>
    )
  }
  return (
    <div role="region" aria-label={label} className={cn("max-w-[880px]", className)}>
      <DataGrid table={table} recordCount={rows.length} tableLayout={{ rowBorder: true, headerBackground: true, width: "auto" }}>
        <DataGridContainer className="rounded-md border-hairline">
          <DataGridTable />
        </DataGridContainer>
      </DataGrid>
    </div>
  )
}
