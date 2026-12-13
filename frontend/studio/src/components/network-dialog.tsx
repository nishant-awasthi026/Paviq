import { WifiOffIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { checkConnection, closeNetworkDialog, useNetwork } from "@/lib/api"

/** Connection problems: the browser is offline, the server isn't answering, or the server
    can't reach its database. The words come from lib/api for each case. */
export function NetworkDialog() {
  const net = useNetwork()
  return (
    <Dialog open={net.open} onOpenChange={(open) => !open && closeNetworkDialog()}>
      <DialogContent showCloseButton={false} className="gap-5 sm:max-w-md">
        <DialogHeader className="gap-3">
          <span
            aria-hidden="true"
            className="grid size-12 place-items-center rounded-md border border-hairline bg-panel text-ink"
          >
            <WifiOffIcon className="size-6" strokeWidth={1.75} />
          </span>
          <DialogTitle className="display text-[20px] font-semibold">{net.title}</DialogTitle>
          <DialogDescription className="text-[14px] leading-relaxed text-sub">{net.text}</DialogDescription>
        </DialogHeader>
        <p role="status" aria-live="polite" className="text-[13px] text-sub">
          {net.status}
        </p>
        {net.technical ? (
          <details className="rounded-md border border-hairline bg-panel px-3 py-2 text-[13px]">
            <summary className="text-sub">Technical details</summary>
            <code className="mt-2 block font-mono text-[12px] break-words text-ink">{net.technical}</code>
          </details>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={closeNetworkDialog}>
            Close
          </Button>
          <Button autoFocus disabled={net.checking} onClick={() => void checkConnection({ manual: true })}>
            {net.checking ? (
              <>
                <Spinner /> Checking…
              </>
            ) : (
              "Try again"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
