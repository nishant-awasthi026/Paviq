import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"

type ConfirmOptions = {
  title: string
  description?: ReactNode
  confirmLabel: string
  destructive?: boolean
}

type PromptOptions = {
  title: string
  description?: ReactNode
  label: string
  hint?: string
  defaultValue?: string
  confirmLabel: string
  placeholder?: string
  mono?: boolean
}

type DialogApi = {
  confirm: (options: ConfirmOptions) => Promise<boolean>
  prompt: (options: PromptOptions) => Promise<string | null>
}

const DialogContext = createContext<DialogApi | null>(null)

export function useDialogs() {
  const api = useContext(DialogContext)
  if (!api) throw new Error("useDialogs needs <DialogProvider>")
  return api
}

/** One confirm and one prompt dialog for the whole studio, in place of window.confirm/prompt */
export function DialogProvider({ children }: { children: ReactNode }) {
  const [confirmState, setConfirmState] = useState<ConfirmOptions | null>(null)
  const [promptState, setPromptState] = useState<PromptOptions | null>(null)
  const [value, setValue] = useState("")
  const resolveConfirm = useRef<((ok: boolean) => void) | null>(null)
  const resolvePrompt = useRef<((v: string | null) => void) | null>(null)

  const confirm = useCallback((options: ConfirmOptions) => {
    setConfirmState(options)
    return new Promise<boolean>((resolve) => {
      resolveConfirm.current = resolve
    })
  }, [])

  const prompt = useCallback((options: PromptOptions) => {
    setValue(options.defaultValue ?? "")
    setPromptState(options)
    return new Promise<string | null>((resolve) => {
      resolvePrompt.current = resolve
    })
  }, [])

  const finishConfirm = (ok: boolean) => {
    resolveConfirm.current?.(ok)
    resolveConfirm.current = null
    setConfirmState(null)
  }

  const finishPrompt = (result: string | null) => {
    resolvePrompt.current?.(result)
    resolvePrompt.current = null
    setPromptState(null)
  }

  return (
    <DialogContext.Provider value={{ confirm, prompt }}>
      {children}

      <AlertDialog open={Boolean(confirmState)} onOpenChange={(open) => !open && finishConfirm(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmState?.title}</AlertDialogTitle>
            {confirmState?.description ? (
              <AlertDialogDescription>{confirmState.description}</AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant={confirmState?.destructive ? "destructive" : "default"} onClick={() => finishConfirm(true)}>
              {confirmState?.confirmLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={Boolean(promptState)} onOpenChange={(open) => !open && finishPrompt(null)}>
        <DialogContent className="sm:max-w-md">
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              finishPrompt(value)
            }}
          >
            <DialogHeader>
              <DialogTitle>{promptState?.title}</DialogTitle>
              {promptState?.description ? <DialogDescription>{promptState.description}</DialogDescription> : null}
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="studio-prompt-input">{promptState?.label}</FieldLabel>
              <Input
                id="studio-prompt-input"
                autoFocus
                value={value}
                placeholder={promptState?.placeholder}
                className={promptState?.mono ? "font-mono" : undefined}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setValue(e.target.value)}
              />
              {promptState?.hint ? <FieldDescription>{promptState.hint}</FieldDescription> : null}
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => finishPrompt(null)}>
                Cancel
              </Button>
              <Button type="submit">{promptState?.confirmLabel}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </DialogContext.Provider>
  )
}
