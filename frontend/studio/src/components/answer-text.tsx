import type { ReactNode } from "react"

import { cn } from "@/lib/utils"

/*
 * An answer formatted the way the website widget shows it (renderMarkdown in frontend/public/widget.js):
 * paragraphs, bold, italic, inline code, links, bullet and numbered lists, headings as bold lines and
 * code blocks. Everything is built as React elements, so nothing in an answer is ever read as HTML.
 */

const INLINE =
  /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(^|[\s(])\*([^*\s][^*\n]*)\*(?=[\s).,!?:;]|$)|(^|[\s(])(https?:\/\/[^\s<)]+)/g

const linkClass = "text-ink underline underline-offset-3 hover:no-underline"

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className={linkClass}>
      {children}
    </a>
  )
}

function inline(text: string, key = "i"): ReactNode[] {
  const out: ReactNode[] = []
  text.split(/(`[^`\n]+`)/).forEach((part, i) => {
    if (i % 2) {
      out.push(
        <code key={`${key}c${i}`} className="rounded-sm bg-raised px-1 py-px font-mono text-[0.9em] text-ink">
          {part.slice(1, -1)}
        </code>
      )
      return
    }
    let last = 0
    for (const m of part.matchAll(INLINE)) {
      const at = m.index ?? 0
      const k = `${key}-${i}-${at}`
      if (m[1] !== undefined) {
        out.push(part.slice(last, at), <strong key={k} className="font-semibold text-ink">{inline(m[1], k)}</strong>)
      } else if (m[2] !== undefined) {
        out.push(part.slice(last, at), <Link key={k} href={m[3]}>{m[2]}</Link>)
      } else if (m[5] !== undefined) {
        out.push(part.slice(last, at), m[4], <em key={k}>{m[5]}</em>)
      } else {
        // A bare address: trailing punctuation belongs to the sentence, not the link
        const url = m[7]
        const trail = url.match(/[.,!?:;]+$/)?.[0] ?? ""
        const href = trail ? url.slice(0, -trail.length) : url
        out.push(part.slice(last, at), m[6], <Link key={k} href={href}>{href}</Link>, trail)
      }
      last = at + m[0].length
    }
    out.push(part.slice(last))
  })
  return out.filter((n) => n !== "")
}

function withBreaks(lines: string[], key: string): ReactNode[] {
  return lines.flatMap((line, i) => (i ? [<br key={`${key}br${i}`} />, ...inline(line, `${key}l${i}`)] : inline(line, `${key}l${i}`)))
}

export function AnswerText({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = []
  let para: string[] = []
  let list: { type: "ul" | "ol"; items: string[] } | null = null
  let code: string[] | null = null

  const flushPara = () => {
    if (para.length) blocks.push(<p key={`p${blocks.length}`}>{withBreaks(para, `p${blocks.length}`)}</p>)
    para = []
  }
  const flushList = () => {
    if (list) {
      const k = `l${blocks.length}`
      const items = list.items.map((item, i) => <li key={i}>{inline(item, `${k}i${i}`)}</li>)
      blocks.push(
        list.type === "ul" ? (
          <ul key={k} className="list-disc space-y-1 pl-5 marker:text-sub">{items}</ul>
        ) : (
          <ol key={k} className="list-decimal space-y-1 pl-5 marker:text-sub">{items}</ol>
        )
      )
    }
    list = null
  }
  const flushCode = (lines: string[]) =>
    blocks.push(
      <pre key={`c${blocks.length}`} className="overflow-x-auto rounded-md bg-raised px-3 py-2.5 font-mono text-[13px] leading-relaxed text-ink">
        <code>{lines.join("\n")}</code>
      </pre>
    )

  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*```/.test(line)) {
      if (code) {
        flushCode(code)
        code = null
      } else {
        flushPara()
        flushList()
        code = []
      }
      continue
    }
    if (code) {
      code.push(line)
      continue
    }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/)
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/)
    if (bullet || numbered) {
      flushPara()
      const type = bullet ? "ul" : "ol"
      if (!list || list.type !== type) {
        flushList()
        list = { type, items: [] }
      }
      list.items.push((bullet ?? numbered)![1])
      continue
    }
    const heading = line.match(/^\s*#{1,6}\s+(.*)$/)
    if (heading) {
      flushPara()
      flushList()
      blocks.push(
        <p key={`h${blocks.length}`}>
          <strong className="font-semibold text-ink">{inline(heading[1], `h${blocks.length}`)}</strong>
        </p>
      )
      continue
    }
    if (!line.trim()) {
      flushPara()
      flushList()
      continue
    }
    if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += " " + line.trim()
      continue
    }
    flushList()
    para.push(line)
  }
  if (code) flushCode(code) // still streaming
  flushPara()
  flushList()

  return <div className={cn("space-y-3", className)}>{blocks}</div>
}
