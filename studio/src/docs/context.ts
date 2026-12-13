import { createContext, useContext } from "react"

import type { SnippetParams } from "@/lib/snippets"
import type { Widget } from "@/lib/types"

/** What the docs know about the reader: their widget when they're signed in to the studio */
export type DocsInfo = {
  origin: string
  widget: Widget | null
  /** The signed-in reader's snippet values; otherwise this server's widget.js and a placeholder key */
  params: SnippetParams
  personal: boolean
}

export const DocsContext = createContext<DocsInfo | null>(null)

export function useDocs() {
  const info = useContext(DocsContext)
  if (!info) throw new Error("useDocs needs <DocsContext.Provider>")
  return info
}
