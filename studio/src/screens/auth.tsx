import { useRef, useState, type FormEvent } from "react"
import { ArrowLeftIcon } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { apiFetch, notifyError, setToken } from "@/lib/api"
import { assignFolderColours } from "@/lib/folders"
import { settle, useGSAP } from "@/lib/motion"

type Mode = "login" | "signup"

export function AuthScreen({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [mode, setMode] = useState<Mode>(() => (location.hash === "#signup" ? "signup" : "login"))
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useGSAP(() => settle(root.current?.querySelectorAll("[data-settle]") ?? []), { scope: root })

  async function submit(e: FormEvent<HTMLFormElement>, kind: Mode) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const text = (name: string) => String(form.get(name) ?? "").trim()
    setBusy(true)
    try {
      let res: { access_token: string }
      if (kind === "login") {
        res = await apiFetch("/api/auth/login", {
          method: "POST",
          json: { email: text("email"), password: String(form.get("password") ?? "") },
        })
      } else {
        const payload: Record<string, string> = {
          name: text("name"),
          country: text("country"),
          email: text("email"),
          password: String(form.get("password") ?? ""),
        }
        if (text("business_name")) payload.business_name = text("business_name")
        if (text("business_niche")) payload.business_niche = text("business_niche")
        res = await apiFetch("/api/auth/signup", { method: "POST", json: payload })
      }
      setToken(res.access_token)
      toast.success(kind === "login" ? "Signed in" : "Account created")
      if (location.hash === "#signup") history.replaceState(null, "", location.pathname)
      await onSignedIn()
    } catch (err) {
      notifyError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={root} className="grid min-h-svh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <main className="flex items-center justify-center px-5 py-12 sm:px-10">
        <div className="w-full max-w-[400px]">
          <a data-settle href="/" title="Paviq home page" className="inline-block rounded-md">
            <img src="/static/logo-lockup.png" alt="Paviq home page" width={112} height={40} className="block h-10 w-auto" />
          </a>

          <h1 data-settle className="display mt-10 text-[32px] leading-tight font-semibold text-ink">
            Welcome to Paviq
          </h1>
          <p data-settle className="mt-2 text-[15px] text-sub">
            Sign in to your workspace, or create one to start building your assistant.
          </p>

          <Tabs data-settle value={mode} onValueChange={(v) => setMode(v as Mode)} className="mt-8 gap-6">
            <TabsList aria-label="Account" className="h-10 w-full rounded-md border border-hairline bg-panel p-1">
              <TabsTrigger value="login" className="h-full rounded-[4px] text-[14px]">
                Sign in
              </TabsTrigger>
              <TabsTrigger value="signup" className="h-full rounded-[4px] text-[14px]">
                Create account
              </TabsTrigger>
            </TabsList>

            <TabsContent value="login">
              <form onSubmit={(e) => submit(e, "login")}>
                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="login-email">Work email</FieldLabel>
                    <Input id="login-email" name="email" type="email" required placeholder="you@company.com" autoComplete="email" className="h-10" />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="login-password">Password</FieldLabel>
                    <Input id="login-password" name="password" type="password" required autoComplete="current-password" className="h-10" />
                  </Field>
                  <Button type="submit" size="lg" disabled={busy} className="mt-2 h-10 w-full font-semibold">
                    {busy ? (
                      <>
                        <Spinner /> Signing in…
                      </>
                    ) : (
                      "Sign in"
                    )}
                  </Button>
                </FieldGroup>
              </form>
            </TabsContent>

            <TabsContent value="signup">
              <form onSubmit={(e) => submit(e, "signup")}>
                <FieldGroup className="gap-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="signup-name">Name</FieldLabel>
                      <Input id="signup-name" name="name" required autoComplete="name" className="h-10" />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="signup-country">Country</FieldLabel>
                      <Input id="signup-country" name="country" required autoComplete="country-name" className="h-10" />
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel htmlFor="signup-email">Work email</FieldLabel>
                    <Input id="signup-email" name="email" type="email" required placeholder="you@company.com" autoComplete="email" className="h-10" />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="signup-password">
                      Password <span className="font-normal text-sub">At least 6 characters</span>
                    </FieldLabel>
                    <Input id="signup-password" name="password" type="password" required minLength={6} autoComplete="new-password" className="h-10" />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="signup-business-name">
                        Company <span className="font-normal text-sub">Optional</span>
                      </FieldLabel>
                      <Input id="signup-business-name" name="business_name" placeholder="Acme Inc." autoComplete="organization" className="h-10" />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="signup-business-niche">
                        Industry <span className="font-normal text-sub">Optional</span>
                      </FieldLabel>
                      <Input id="signup-business-niche" name="business_niche" placeholder="Customer support" className="h-10" />
                    </Field>
                  </div>
                  <Button type="submit" size="lg" disabled={busy} className="mt-2 h-10 w-full font-semibold">
                    {busy ? (
                      <>
                        <Spinner /> Creating account…
                      </>
                    ) : (
                      "Create account"
                    )}
                  </Button>
                </FieldGroup>
              </form>
            </TabsContent>
          </Tabs>

          <a data-settle href="/" className="mt-8 inline-flex items-center gap-2 text-[13px] text-sub hover:text-ink">
            <ArrowLeftIcon className="size-4" aria-hidden="true" />
            Back to home
          </a>
        </div>
      </main>

      <aside
        aria-label="What you can do in Paviq"
        className="relative hidden border-l border-hairline bg-rail lg:flex lg:items-center lg:justify-center lg:px-14"
      >
        <div data-settle className="w-full max-w-[480px]">
          <h2 className="display text-[30px] leading-[1.12] font-semibold text-ink">
            Answers from your documents, and nothing else.
          </h2>
          <ol className="mt-8 grid gap-0 border-t border-hairline">
            {[
              ["Build your knowledge base", "Upload PDFs, Word, Excel, PowerPoint, Markdown or text, then organise them in folders and tags."],
              ["Set how it sounds", "Give it a name and a tone, or keep the defaults. The finer settings wait under Advanced."],
              ["Test it in the playground", "Ask real questions and check which passages each answer used."],
            ].map(([title, text], i) => (
              <li key={title} className="grid grid-cols-[28px_1fr] gap-3 border-b border-hairline py-3.5">
                <span className="tnum pt-px text-[13px] font-semibold text-sub">{i + 1}</span>
                <div>
                  <p className="text-[14px] font-semibold text-ink">{title}</p>
                  <p className="mt-0.5 text-[13px] text-sub">{text}</p>
                </div>
              </li>
            ))}
          </ol>
          <InsertPreview />
        </div>
      </aside>
    </div>
  )
}

/** The signature in small: an answer with its composition listed. Illustration only. */
function InsertPreview() {
  // The same rule the studio uses, so the first colour anyone sees is the one their own first folder gets
  const hr = assignFolderColours(["hr"]).get("hr")
  return (
    <div aria-hidden="true" className="mt-10 rounded-md border border-hairline bg-panel">
      <div className="flex items-center justify-between border-b border-hairline px-4 py-2.5">
        <span className="text-[12px] font-semibold text-sub">Playground</span>
        <span className="stamp text-sub">Example</span>
      </div>
      <div className="space-y-3 px-4 py-4">
        <p className="ml-auto w-fit max-w-[80%] rounded-lg rounded-br-sm bg-raised px-3.5 py-2.5 text-[14px] text-ink">
          How many days of annual leave do I get?
        </p>
        <p className="max-w-[88%] text-[14px] leading-relaxed text-ink">
          Full-time employees get 25 days of annual leave, plus public holidays.
        </p>
      </div>
      <div className="border-t border-hairline px-4 py-3">
        <p className="mb-2 text-[11px] font-semibold text-sub">Composition</p>
        <div className="grid grid-cols-[4px_1fr_88px_36px] items-center gap-3">
          <span className="h-8 w-1" style={{ background: hr }} />
          <span className="min-w-0">
            <span className="block truncate font-mono text-[12.5px] text-ink">employee-handbook.pdf</span>
            <span className="block text-[12px] text-sub">hr · passage 4</span>
          </span>
          <span className="h-1.5 bg-[#2a2c31]">
            <span className="block h-full w-[78%]" style={{ background: "var(--chart-1)" }} />
          </span>
          <span className="tnum text-right text-[13px] text-ink">0.78</span>
        </div>
      </div>
    </div>
  )
}
