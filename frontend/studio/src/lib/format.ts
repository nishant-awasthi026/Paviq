export const numberFormat = new Intl.NumberFormat()
export const compactFormat = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 })
const percentFormat = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 0 })
export const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: "short" })
const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: "long" })
export const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" })
export const dateFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" })
export const longDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })
const hourFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric" })
export const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short" })
export const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

// Monday first, like the API's heatmap (1 January 2024 was a Monday)
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i))
export const WEEKDAY_SHORT = WEEKDAYS.map((d) => weekdayShort.format(d))
export const WEEKDAY_LONG = WEEKDAYS.map((d) => weekdayLong.format(d))

export const formatCount = (n: number | null | undefined) => numberFormat.format(Number(n) || 0)
export const formatTokens = (n: number | null | undefined) =>
  (Number(n) || 0) >= 10000 ? compactFormat.format(Number(n)) : formatCount(n)
export const formatPercent = (rate: number | null | undefined) => (rate == null ? "—" : percentFormat.format(rate))
export const formatSeconds = (ms: number | null | undefined) =>
  ms == null ? "—" : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`
const minuteFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
export const formatMinutes = (m: number) => `${minuteFormat.format(m)} min`

// Team time: minutes up to an hour, then hours
export function formatDuration(minutes: number | null | undefined) {
  if (minutes == null) return "—"
  if (minutes < 60) return formatMinutes(Math.round(minutes * 10) / 10)
  const hours = minutes / 60
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: hours < 10 ? 1 : 0 }).format(hours)} h`
}

export const plural = (n: number | null | undefined, one: string, many: string) =>
  `${formatCount(n)} ${Number(n) === 1 ? one : many}`
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
export const hourLabel = (h: number) => hourFormat.format(new Date(2024, 0, 1, h))
export const hourRange = (h: number) => `${hourLabel(h)}–${hourLabel((h + 1) % 24)}`

// The API's days are the owner's local dates, like "2026-12-06"
export function parseDay(iso: string) {
  const [y, m, d] = iso.split("-").map(Number)
  return new Date(y, m - 1, d)
}

export function formatPassages(n: number | null | undefined) {
  const count = Number(n) || 0
  return `${count} ${count === 1 ? "passage" : "passages"}`
}

export function timeAgo(iso: string | null | undefined) {
  if (!iso) return ""
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (!Number.isFinite(seconds)) return ""
  if (seconds < 60) return "just now"
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`
  const days = Math.floor(seconds / 86400)
  return `${days} ${days === 1 ? "day" : "days"} ago`
}

export function originHost(origin: string) {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

export function splitTags(value: string) {
  return value
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
}
