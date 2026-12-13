import { useSyncExternalStore } from "react"
import { toast } from "sonner"

export const TOKEN_KEY = "paviq_access_token"

let token: string | null = localStorage.getItem(TOKEN_KEY)
let onUnauthorized: (() => void) | null = null

export function getToken() {
  return token
}

export function setToken(next: string | null) {
  token = next
  if (next) localStorage.setItem(TOKEN_KEY, next)
  else localStorage.removeItem(TOKEN_KEY)
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  onUnauthorized = handler
}

/* -------------------------------------------------------------------------- */
/* Connection problems: one dialog for an offline browser, a server that      */
/* doesn't answer, and a server that can't reach its database. It keeps       */
/* checking and closes by itself once the connection is back.                 */
/* -------------------------------------------------------------------------- */

type ProblemCopy = { title: string; text: string }

const NETWORK_PROBLEMS: Record<string, ProblemCopy> = {
  browser: {
    title: "You're offline",
    text: "Your browser lost its network connection. Check your Wi-Fi or network cable.",
  },
  server: {
    title: "Can't reach Paviq",
    text: "The Paviq server isn't responding. Check your internet connection. If you run Paviq yourself, check that the server is still running.",
  },
  offline: {
    title: "No internet connection",
    text: "This computer seems to be offline, so Paviq can't reach its database. Check your Wi-Fi or network cable.",
  },
  unreachable: {
    title: "Can't reach the database",
    text: "Paviq is running, but its database isn't answering. Check your internet connection, then that MongoDB is running and allows this computer's IP address (MongoDB Atlas → Network Access).",
  },
  unavailable: {
    title: "Paviq can't reach its database",
    text: "The problem is on our side, not with your connection. Please try again in a few minutes.",
  },
}

// Qdrant holds the documents; the texts above are about MongoDB, the main database
const QDRANT_PROBLEMS: Record<string, ProblemCopy> = {
  offline: {
    title: "No internet connection",
    text: "This computer seems to be offline, so Paviq can't reach Qdrant, where your documents are stored. Check your Wi-Fi or network cable.",
  },
  unreachable: {
    title: "Can't reach your documents",
    text: "Paviq is running, but Qdrant, where your documents are stored, isn't answering. Check your internet connection, then that your Qdrant cluster is running and Qdrant_Cluster_Endpoint in .env is right.",
  },
}

export function problemCopy(kind: string, service?: string): ProblemCopy {
  return (service === "qdrant" && QDRANT_PROBLEMS[kind]) || NETWORK_PROBLEMS[kind] || NETWORK_PROBLEMS.server
}

export type NetworkState = {
  open: boolean
  title: string
  text: string
  technical: string
  status: string
  checking: boolean
}

const RETRY_EVERY_MS = 15000
let networkState: NetworkState = { open: false, title: "", text: "", technical: "", status: "", checking: false }
const listeners = new Set<() => void>()
let retryTimer: ReturnType<typeof setInterval> | null = null
let onRestore: (() => void) | null = null

function setNetwork(patch: Partial<NetworkState>) {
  networkState = { ...networkState, ...patch }
  listeners.forEach((l) => l())
}

export function useNetwork() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => networkState
  )
}

export function setRestoreHandler(handler: (() => void) | null) {
  onRestore = handler
}

export function showNetworkProblem(kind: string, technical = "", service = "") {
  const copy = problemCopy(kind, service)
  setNetwork({
    title: copy.title,
    text: copy.text,
    technical,
    ...(networkState.open ? {} : { open: true, status: "We'll keep checking and reconnect automatically." }),
  })
  if (retryTimer) clearInterval(retryTimer)
  retryTimer = setInterval(() => void checkConnection(), RETRY_EVERY_MS)
}

export function closeNetworkDialog() {
  if (retryTimer) clearInterval(retryTimer)
  retryTimer = null
  setNetwork({ open: false })
}

export async function checkConnection({ manual = false } = {}) {
  if (networkState.checking) return
  setNetwork({ checking: true, status: "Checking the connection…" })
  try {
    if (!navigator.onLine) return showNetworkProblem("browser")
    const res = await fetch("/health/db", { cache: "no-store" })
    if (res.ok) {
      const wasOpen = networkState.open
      closeNetworkDialog()
      if (wasOpen) toast.success("You're back online")
      const restore = onRestore
      onRestore = null
      restore?.()
      return
    }
    if (res.status === 502 || res.status === 504) return showNetworkProblem("server")
    const detail = ((await res.json().catch(() => null)) as { detail?: Record<string, string> } | null)?.detail || {}
    showNetworkProblem(detail.reason || "unavailable", detail.technical || "", detail.service)
  } catch {
    showNetworkProblem(navigator.onLine ? "server" : "browser")
  } finally {
    setNetwork({ checking: false })
    if (networkState.open) {
      setNetwork({
        status: manual
          ? "Still no connection. We'll try again every 15 seconds."
          : "Still no connection. We'll keep trying automatically.",
      })
    }
  }
}

window.addEventListener("offline", () => showNetworkProblem("browser"))
window.addEventListener("online", () => {
  if (networkState.open || onRestore) void checkConnection()
})

/* -------------------------------------------------------------------------- */
/* Requests                                                                   */
/* -------------------------------------------------------------------------- */

export class ApiError extends Error {
  network = false
  status = 0
}

function networkError(kind: string, technical = "", service = "") {
  showNetworkProblem(kind, technical, service)
  const err = new ApiError(problemCopy(kind, service).title)
  err.network = true
  return err
}

// FastAPI errors arrive as a string, a list of validation errors, or {code, message}
function errorDetail(data: unknown): string {
  const detail = typeof data === "object" && data ? (data as { detail?: unknown }).detail : data
  if (Array.isArray(detail)) return detail.map((d) => (d && typeof d === "object" && "msg" in d ? String(d.msg) : String(d))).join("; ")
  if (detail && typeof detail === "object") return (detail as { message?: string }).message || JSON.stringify(detail)
  return detail ? String(detail) : ""
}

export async function send(path: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(path, options)
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err
    throw networkError(navigator.onLine ? "server" : "browser")
  }
}

export async function readBody(res: Response): Promise<unknown> {
  const contentType = res.headers.get("content-type") || ""
  return contentType.includes("application/json") ? res.json() : res.text()
}

export function responseError(res: Response, data: unknown): ApiError {
  const detail = data && typeof data === "object" ? (data as { detail?: Record<string, string> }).detail : null
  if (res.status === 503 && detail && typeof detail === "object" && detail.code === "database_unreachable") {
    return networkError(detail.reason || "unavailable", detail.technical || "", detail.service)
  }
  if (res.status === 502 || res.status === 504) return networkError("server") // a proxy found no server behind it
  const err = new ApiError(errorDetail(data) || `Request failed (${res.status})`)
  err.status = res.status
  return err
}

export function authHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra || {})
  if (token) headers.set("Authorization", `Bearer ${token}`)
  return headers
}

export async function apiFetch<T = unknown>(path: string, options: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...init } = options
  const headers = authHeaders(init.headers)
  let body = init.body
  if (json !== undefined) {
    body = JSON.stringify(json)
    headers.set("Content-Type", "application/json")
  }
  const res = await send(path, { ...init, body, headers })
  if (res.status === 401) {
    onUnauthorized?.()
    const err = new ApiError("Your session expired. Please sign in again.")
    err.status = 401
    throw err
  }
  const data = await readBody(res)
  if (!res.ok) throw responseError(res, data)
  return data as T
}

/** Error toasts stay quiet while the connection dialog already explains why things fail */
export function notifyError(err: unknown) {
  if (networkState.open || (err as ApiError)?.network) return
  toast.error(err instanceof Error ? err.message : String(err))
}
