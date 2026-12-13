/* Each top-level folder gets one of eight flat code colours. Subfolders share their
   parent's colour, so "support/billing" reads as part of "support" everywhere: the
   Knowledge base, a Playground answer's composition, the Embed scope and Metrics.
   Colours go to the top-level folders in alphabetical order, from a sequence where each
   colour differs most from the ones before it: a workspace with three or four folders
   never gets two that read alike (saffron next to ochre, ultramarine next to sky). */

export const CODE_COLOURS = [
  { name: "vermilion", value: "var(--code-vermilion)" },
  { name: "ultramarine", value: "var(--code-ultramarine)" },
  { name: "saffron", value: "var(--code-saffron)" },
  { name: "violet", value: "var(--code-violet)" },
  { name: "leaf", value: "var(--code-leaf)" },
  { name: "rose", value: "var(--code-rose)" },
  { name: "sky", value: "var(--code-sky)" },
  { name: "ochre", value: "var(--code-ochre)" },
] as const

export const NO_FOLDER_COLOUR = "var(--code-none)"

export function topFolder(path: string | null | undefined) {
  return String(path || "").split("/").filter(Boolean)[0] || ""
}

export function assignFolderColours(folders: string[]): Map<string, string> {
  const tops = [...new Set(folders.map(topFolder).filter(Boolean))].sort()
  // Past eight top-level folders, colours repeat
  return new Map(tops.map((top, i) => [top, CODE_COLOURS[i % CODE_COLOURS.length].value]))
}

export function folderLabel(path: string | null | undefined) {
  return path ? path : "No folder"
}
