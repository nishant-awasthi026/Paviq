import { useEffect, useRef, useState } from "react"
import { CheckIcon, CopyIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"

/**
 * Copies the AI-coding-tool prompt. The label turns into "Copied" with a check for two seconds,
 * so the state reads without the toast; a blocked clipboard says how to copy by hand.
 */
export function CopyPromptButton({
  getPrompt,
  label = "Copy prompt",
  variant = "outline",
  size = "default",
  className,
  onFallback,
}: {
  getPrompt: () => string
  label?: string
  variant?: "default" | "outline" | "ghost"
  size?: "default" | "sm" | "lg"
  className?: string
  /** Called when the browser blocks the clipboard, for example to reveal the prompt text */
  onFallback?: () => void
}) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(getPrompt())
      setCopied(true)
      toast.success("Prompt copied. Paste it into your AI coding tool.")
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error("Your browser blocked copying. Select the prompt text and press Ctrl+C.")
      onFallback?.()
    }
  }

  return (
    <Button type="button" variant={variant} size={size} className={className} onClick={copy}>
      {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      <span aria-live="polite">{copied ? "Copied" : label}</span>
    </Button>
  )
}
