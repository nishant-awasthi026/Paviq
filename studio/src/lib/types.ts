export type User = {
  name?: string
  email?: string
  customer_id: string
  business_name?: string | null
}

export type KbDocument = {
  doc_id: string
  file_name?: string | null
  title?: string | null
  source_type: string
  folder_path: string
  tags: string[]
  total_chunks?: number
  chunk_count?: number
  created_at?: string | null
  updated_at?: string | null
  preview?: string
}

export type KbDocumentDetail = {
  doc_id: string
  file_name?: string | null
  folder_path: string
  tags: string[]
  chunks: { text: string }[]
}

export type EmbeddingModel = { canonical: string; tier: string; dimension: number }

export type RagOptions = { embedding_models: EmbeddingModel[] }

export type RagConfig = {
  chunking: {
    strategy: "fixed" | "recursive" | "semantic" | "late" | "agentic"
    chunk_size: number
    chunk_overlap: number
    min_chunk_size: number
    max_chunk_size: number
  }
  embedding_model: string
  llm_model: string
  temperature: number
  max_tokens: number
  retrieval: {
    strategy: "top_k" | "top_p" | "both"
    top_k?: number
    top_p?: number
    max_candidates: number
    score_threshold: number | null
    deduplicate: boolean
    include_subfolders: boolean
  }
  system_prompt: {
    mode: "auto" | "custom"
    name: string
    role: string
    tone: string
    custom_instructions: string | null
  }
  resolved_system_prompt?: string
}

export type ChatSource = {
  id?: string
  score: number
  text: string
  doc_id?: string
  folder_path?: string
  tags?: string[]
  file_name?: string
  chunk_index?: number
}

export type Widget = {
  public_key: string
  script_url: string
  api_base: string
  status: "live" | "needs_website" | "paused"
  enabled: boolean
  allowed_domains: string[]
  blocked_origins: { origin: string; at: string; suggested_entry?: string | null }[]
  last_seen?: { origin?: string; at?: string } | null
  appearance: {
    title: string
    greeting: string
    accent_color: string
    position: "right" | "left"
    theme: "light" | "dark" | "auto"
    suggestions: string[]
    show_sources: boolean
  }
  scope: { folder_path: string | null }
}

export type MetricsDay = {
  date: string
  conversations: number
  questions: number
  answered: number
  visitor_tokens: number
  test_tokens: number
}

export type Metrics = {
  totals: {
    loads: number
    opens: number
    conversations: number
    questions: number
    answered: number
    unanswered: number
    helpful: number
    not_helpful: number
    person_requests: number
    errors: number
    avg_wait_ms: number | null
    tokens: { total: number; visitors: number; tests: number; preview: number; playground: number }
  }
  previous: { conversations: number; questions: number }
  engagement: {
    answered_rate: number | null
    satisfaction: number | null
    open_rate: number | null
    start_rate: number | null
    questions_per_conversation: number | null
    rated_rate: number | null
    fast_rate: number | null
    fast_answer_ms?: number
    tokens_per_conversation: number | null
  }
  settings?: { minutes_per_question: number | null }
  time_saved_minutes: number | null
  daily: MetricsDay[]
  heatmap: number[][]
  peak: {
    day: { date: string; conversations: number } | null
    hour: { weekday: number; hour: number; questions: number } | null
  }
  gaps: {
    items: { key: string; label: string; labels?: string[]; questions: number; example: string }[]
    questions: number
    recent: string[]
    capped: boolean
  }
  keywords: { items: { key: string; label: string; conversations: number }[]; conversations: number; capped: boolean }
  pages: { items: { page: string; conversations: number }[]; conversations: number }
  range: { start: string; end: string; timezone: string }
  retention_days?: number
}

export type ConversationSummary = {
  id: string
  first_question?: string
  last_at: string
  page?: string | null
  origin?: string | null
  questions: number
  unanswered?: number
  not_helpful?: number
  errors?: number
  person_requests?: number
  topics?: string[]
}

export type ConversationMessage = {
  role: "user" | "assistant"
  text?: string
  at?: string
  asked_for_person?: boolean
  error?: boolean
  answered?: boolean
  rating?: "up" | "down" | null
  wait_ms?: number | null
  tokens?: number | null
}

export type ConversationDetail = ConversationSummary & {
  started_at: string
  messages: ConversationMessage[]
}

export type Tab = "tutorial" | "kb" | "config" | "chat" | "embed" | "metrics"
