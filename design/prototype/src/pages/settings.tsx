import { cn } from "cn"
import { CircleCheck, Plus, TriangleAlert } from "lucide-react"
import {
  useContext,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type SetStateAction,
} from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  inline,
  moment,
  ORIGIN,
  SCOPES,
  send,
  works as samples,
  type Scope,
  type Token,
  type Work,
} from "../data"
import { rebuild, PHASES, useHealth } from "../parts/health"
import { Busy } from "../parts/busy"
import { Confirm, type Question } from "../parts/confirm"
import { Command, CopyButton } from "../parts/copy"
import { PROBLEMS, Works } from "../parts/header"
import { Scroller } from "../parts/scroller"
import { linkTo, scenario } from "../route"
import { Line, Shell, Unreachable } from "./library"

type Props = { works: Work[] } & TokensProps

export function Settings({ works, tokens, setTokens }: Props) {
  if (scenario("offline"))
    return (
      <Shell>
        <main className="grid min-h-0 flex-1 place-items-center overflow-auto pb-24 [@media(height<32rem)]:pb-4 small:flex-none small:overflow-visible">
          <h1 className="sr-only">Settings</h1>
          <Unreachable />
        </main>
      </Shell>
    )
  return (
    <Shell>
      <main
        data-part="page"
        data-scroll
        className="min-h-0 flex-1 overflow-auto small:flex-none small:overflow-visible"
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-10 px-5 pt-8 pb-20 two:pt-10 two:px-8">
          <h1 className="title-page">Settings</h1>
          <Tokens tokens={tokens} setTokens={setTokens} />
          {scenario("maintenance") && <Rebuild />}
          <System works={works} />
        </div>
      </main>
    </Shell>
  )
}

type SectionProps = { title: string; text?: string; action?: ReactNode; children: ReactNode }

function Section({ title, text, action, children }: SectionProps) {
  return (
    <section>
      <div className="flex items-start justify-between gap-4 max-[14rem]:flex-col">
        <div>
          <h2 className="font-medium">{title}</h2>
          {text && <p className="mt-0.5 text-muted-foreground">{text}</p>}
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  )
}

type TokensProps = { tokens: Token[]; setTokens: Dispatch<SetStateAction<Token[]>> }

function Tokens({ tokens, setTokens }: TokensProps) {
  const [creating, setCreating] = useState(false)
  const [question, setQuestion] = useState<Question | null>(null)
  const revoke = (token: Token) => {
    const at = tokens.indexOf(token)
    setQuestion({
      title: `Revoke “${token.name}”?`,
      body: "It can’t sign in any more, starting now. Pages it published stay as they are.",
      confirm: "Revoke",
      busy: "Revoking…",
      danger: true,
      rest: () => {
        const others = document.querySelectorAll<HTMLElement>("[data-revoke]")
        return others[Math.min(at, others.length - 1)] ?? document.getElementById("new-token")
      },
      done: () => {
        setTokens((all) => all.filter((other) => other !== token))
        toast.success(`Revoked: “${token.name}”`)
      },
    })
  }
  return (
    <Section
      title="Access tokens"
      text="Give every agent or device its own, so you can revoke one without the others."
      action={
        <Button
          id="new-token"
          variant="outline"
          disabled={scenario("loading")}
          onClick={() => {
            toast.dismiss()
            setCreating(true)
          }}
        >
          <Plus />
          New token
        </Button>
      }
    >
      {scenario("loading") ? (
        <div role="status" aria-label="Loading" className="divide-y rounded-lg border">
          {[0, 1, 2].map((i) => (
            <div key={i} className="py-3 pr-2 pl-4">
              <Line className="w-40" />
              <span className="mt-0.5 block">
                <Line small className="w-64 max-w-[80%]" />
                {/* On phones, most lists of permissions need a second line. */}
                {i < 2 && (
                  <span className="min-[32rem]:hidden">
                    <Line small className="w-32" />
                  </span>
                )}
                {/* And on the smallest ones, yet another. */}
                {i !== 1 && (
                  <span className="min-[22rem]:hidden">
                    <Line small className="w-24" />
                  </span>
                )}
              </span>
            </div>
          ))}
        </div>
      ) : tokens.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-muted-foreground">
          No tokens yet.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {tokens.map((token) => (
            <li
              key={token.id}
              className="flex items-center gap-4 py-3 pr-2 pl-4 max-[18rem]:flex-col max-[18rem]:items-start max-[18rem]:gap-1"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{token.name}</p>
                <p className="mt-0.5 text-[0.8125rem] leading-[1.1875rem] text-muted-foreground">
                  {token.scopes.map((scope) => SCOPES[scope].name).join(", ")}
                  <span className="fact leading-none!">
                    {" · "}
                    {token.used && (
                      <span className="min-[18rem]:whitespace-nowrap">
                        Last used {inline(token.used)}
                      </span>
                    )}
                  </span>
                  {!token.used && "Not used yet"}
                </p>
              </div>
              <Button
                variant="ghost"
                data-revoke
                aria-label={`Revoke ${token.name}`}
                className="text-muted-foreground"
                onClick={() => revoke(token)}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <NewToken
        open={creating}
        close={() => setCreating(false)}
        names={tokens.map(({ name }) => name)}
        add={(token) => setTokens((all) => [token, ...all])}
      />
      <Confirm question={question} close={() => setQuestion(null)} />
    </Section>
  )
}

const DEFAULTS: Scope[] = ["read", "write", "publish"]

/** Importing a backup only works together with reading and saving drafts. */
function withNeeds(scopes: Scope[], scope: Scope, on: boolean): Scope[] {
  const needed: Scope[] = ["read", "write"]
  if (on) {
    const all = [...scopes, scope, ...(scope === "restore" ? needed : [])]
    return (Object.keys(SCOPES) as Scope[]).filter((s) => all.includes(s))
  }
  return scopes.filter((s) => s !== scope && !(s === "restore" && needed.includes(scope)))
}

/** The same for two names that nobody could tell apart. Empty if there is nothing to see. */
const looks = (name: string) =>
  name
    .normalize("NFKC")
    // Characters without a shape, and the empty Braille pattern.
    .replace(/[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]/gu, (c) =>
      /\s/.test(c) ? " " : "",
    )
    // An accent needs a letter to sit on.
    .replace(/^\s*\p{M}+/u, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()

type NewTokenProps = {
  open: boolean
  close: () => void
  names: string[]
  add: (token: Token) => void
}

function NewToken({ open, close, names, add }: NewTokenProps) {
  const [name, setName] = useState("")
  const [scopes, setScopes] = useState(DEFAULTS)
  const [problem, setProblem] = useState({ name: "", scopes: "", send: "" })
  const [busy, setBusy] = useState(false)
  const [secret, setSecret] = useState("")
  const [copied, setCopied] = useState(false)
  /** How many times somebody tried to leave without a copy. */
  const [asked, setAsked] = useState(0)
  const lost = !!secret && !copied

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const tidy = name.normalize().trim().replace(/\s+/g, " ")
    const missing = {
      name: !looks(tidy)
        ? "Enter a name."
        : tidy.length > 80
          ? [...tidy].length === tidy.length
            ? `Use at most 80 characters. This has ${tidy.length}.`
            : "Use at most 80 characters. Emoji count as two or more."
          : names.some((other) => looks(other) === looks(tidy))
            ? "Another token has this name. Choose one that tells them apart."
            : "",
      scopes: scopes.length ? "" : "Choose at least one.",
      send: "",
    }
    setProblem(missing)
    if (missing.name) return document.getElementById("token-name")?.focus()
    if (missing.scopes) return document.querySelector<HTMLElement>("[role=checkbox]")?.focus()
    setBusy(true)
    try {
      await send()
      add({ id: String(Date.now()), name: tidy, scopes, used: null })
      setSecret("ks_sample_9vQ2xL7mRt4KpW8nYc3HbZ6d")
    } catch (error) {
      setProblem({ ...missing, send: (error as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const reset = () => {
    setName("")
    setScopes(DEFAULTS)
    setProblem({ name: "", scopes: "", send: "" })
    setSecret("")
    setCopied(false)
    setAsked(0)
  }
  /** Without a copy the token is lost, so that needs a second yes. */
  const leave = () => {
    if (lost) setAsked((times) => times + 1)
    else close()
  }
  // Only now has the warning taken its room.
  useEffect(() => {
    if (!asked) return
    const button = document.querySelector<HTMLElement>("[data-token] button")
    button?.focus({ preventScroll: true })
    document.querySelector("[data-warning]")?.scrollIntoView({ block: "nearest" })
    button?.scrollIntoView({ block: "nearest" })
  }, [asked])
  // What comes next starts at its top, wherever the button was that led there.
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!secret) return
    title.current?.focus()
    title.current?.closest("[role=dialog]")?.scrollTo(0, 0)
  }, [secret])
  // In view together with the button that was pressed, which is below it.
  const failed = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!problem.send) return
    failed.current?.scrollIntoView({ block: "nearest" })
    document.activeElement?.scrollIntoView({ block: "nearest" })
  }, [problem.send])
  // On a low screen some of the permissions are out of view, and most are on from the start.
  const [long, setLong] = useState(false)
  // Closing the tab is no different.
  const holds = open && (busy || lost)
  useEffect(() => {
    if (!holds) return
    const stay = (event: BeforeUnloadEvent) => event.preventDefault()
    addEventListener("beforeunload", stay)
    return () => removeEventListener("beforeunload", stay)
  }, [holds])

  return (
    <Dialog
      open={open}
      onOpenChange={(next, { reason }) => {
        // A slip outside must not throw away a form, or a token that is shown only once.
        if (next || busy || reason === "outside-press") return
        leave()
      }}
      onOpenChangeComplete={(next) => {
        if (next) return
        if (secret) reset()
        // What was typed is still there next time, unless it was cancelled.
        else setProblem({ name: "", scopes: "", send: "" })
      }}
    >
      <DialogContent
        showCloseButton={!secret}
        className="flex flex-col overflow-hidden tight:overflow-y-auto tight:scroll-py-2"
      >
        {secret ? (
          <>
            <Scroller whole className="flex flex-col gap-4 *:shrink-0">
              <DialogHeader>
                <DialogTitle ref={title} tabIndex={-1} className="outline-none">
                  Sign in with your new token
                </DialogTitle>
                <DialogDescription>
                  The token is shown only now. Copy it before you close this.
                </DialogDescription>
              </DialogHeader>
              <ol className="flex flex-col gap-4">
                <li className="flex flex-col gap-2">
                  <p>1. Run this on the computer that will use it:</p>
                  {/* Only one thing fits in the clipboard, so the token has to be copied again. */}
                  <Command
                    onCopied={() => setCopied(false)}
                  >{`keepstuff login --url ${ORIGIN}`}</Command>
                </li>
                <li className="flex flex-col gap-2">
                  <p>2. Paste this token when it asks:</p>
                  <div data-token className="flex flex-col gap-2.5 rounded-lg border bg-side p-3">
                    <code className="font-mono text-[0.8125rem] leading-5 break-all">{secret}</code>
                    <CopyButton
                      text={secret}
                      label={copied ? "Copy again" : "Copy token"}
                      main={!copied}
                      className="scroll-my-2 self-start max-[14rem]:[&_svg]:hidden"
                      onCopied={() => setCopied(true)}
                    />
                  </div>
                </li>
              </ol>
            </Scroller>
            {asked > 0 && (
              // Keeps its height, so that the button above stays where it was pressed.
              <p role="alert" data-warning className="grid shrink-0 *:[grid-area:1/1]">
                <span className={copied ? "invisible" : "text-destructive"}>
                  Have you saved the token? You can’t see it again after closing this.
                </span>
                <span className={copied ? "text-muted-foreground" : "invisible"}>
                  Copied. You can close this now.
                </span>
              </p>
            )}
            <DialogFooter>
              <Button variant={copied ? "default" : "outline"} onClick={asked ? close : leave}>
                {asked > 0 && !copied ? "Close anyway" : "Done"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} noValidate className="flex min-h-0 flex-col gap-4 tight:shrink-0">
            {/* The buttons and what went wrong stay in view while this scrolls. */}
            {/* Above what scrolls, so that no field comes to lie under "Close". */}
            <DialogHeader className="shrink-0 pr-8">
              <DialogTitle>New access token</DialogTitle>
              <DialogDescription className="[@media(height<30rem)]:hidden">
                For one agent or device.
              </DialogDescription>
            </DialogHeader>
            <Scroller whole onLong={setLong} className="flex flex-col gap-5 *:shrink-0">
              <FieldGroup className={cn("transition-opacity", busy && "opacity-60")}>
                <Field data-invalid={!!problem.name || undefined}>
                  <FieldLabel htmlFor="token-name">Name</FieldLabel>
                  <Input
                    id="token-name"
                    value={name}
                    readOnly={busy}
                    autoComplete="off"
                    placeholder="Codex on MacBook"
                    aria-invalid={!!problem.name || undefined}
                    aria-describedby={problem.name ? "token-name-error" : undefined}
                    onChange={(event) => {
                      setName(event.target.value)
                      setProblem({ ...problem, name: "" })
                    }}
                  />
                  <FieldError id="token-name-error">{problem.name}</FieldError>
                </Field>
                <FieldSet className="gap-3">
                  <FieldLegend variant="label">What it can do</FieldLegend>
                  <FieldError className="-mt-1.5">{problem.scopes}</FieldError>
                  {(Object.keys(SCOPES) as Scope[]).map((scope) => (
                    <Field key={scope} orientation="horizontal" className="group/scope relative">
                      <Checkbox
                        id={`scope-${scope}`}
                        className="z-1"
                        readOnly={busy}
                        checked={scopes.includes(scope)}
                        aria-describedby={`scope-${scope}-note`}
                        onCheckedChange={(on) => {
                          setScopes(withNeeds(scopes, scope, on))
                          setProblem({ ...problem, scopes: "" })
                        }}
                      />
                      <FieldContent>
                        <FieldLabel
                          htmlFor={`scope-${scope}`}
                          className="after:absolute after:inset-x-0 after:-inset-y-1.5 group-last/scope:after:bottom-0"
                        >
                          {SCOPES[scope].name}
                        </FieldLabel>
                        <FieldDescription id={`scope-${scope}-note`} className="text-[0.8125rem]">
                          {SCOPES[scope].note}
                        </FieldDescription>
                      </FieldContent>
                    </Field>
                  ))}
                </FieldSet>
              </FieldGroup>
            </Scroller>
            {long && (
              <p id="token-can" className="shrink-0 text-[0.8125rem]">
                <span className="text-muted-foreground">This token can: </span>
                {scopes.map((scope) => SCOPES[scope].name).join(", ") || "nothing yet"}
              </p>
            )}
            <div ref={failed} className="shrink-0 empty:hidden">
              {problem.send && <FieldError>{problem.send}</FieldError>}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  reset()
                  close()
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                aria-disabled={busy || undefined}
                aria-describedby={long ? "token-can" : undefined}
              >
                <Busy busy={busy} meanwhile="Creating…">
                  Create token
                </Busy>
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

function System({ works }: { works: Work[] }) {
  const loading = scenario("loading")
  const { has, missing } = useHealth()
  const all = PROBLEMS.filter(({ name }) => has(name))
  // The urgent ones are already at the top of the page.
  const problems = all.filter(({ everywhere }) => !everywhere)
  const facts = [
    ["Items", works.length],
    ["Versions", works.reduce((sum, work) => sum + (work.version ?? 0), 0)],
    // Files of deleted pages stay for 30 days.
    [
      "Storage used",
      scenario("empty")
        ? "0 MB"
        : works.length < samples.length
          ? "18.4 MB with deleted pages"
          : "18.4 MB",
    ],
    ["Last backup", moment(scenario("backup") ? "2026-12-26 03:12" : "2026-12-30 03:12")],
    ["Last hourly check", moment(scenario("stopped") ? "2026-12-29 21:00" : "2026-12-30 09:00")],
    ["Missing files", missing],
  ] as const
  return (
    <Section title="System">
      <div className="rounded-lg border">
        {loading && (
          <div role="status" aria-label="Loading" className="border-b px-4 py-3">
            <Line className="w-72 max-w-full" />
            {/* Where the sentence that follows needs a second line. */}
            <span className="min-[26rem]:hidden">
              <Line className="w-32" />
            </span>
          </div>
        )}
        {all.length === 0 && !loading && (
          <p className="flex gap-2.5 border-b px-4 py-3">
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
            Everything is working, and the backup is up to date.
          </p>
        )}
        {problems.map(({ name, title, text }) => (
          <div key={name} className="flex gap-2.5 border-b px-4 py-3">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              <p>
                <strong className="font-medium">{title}</strong> {text}
              </p>
              {name === "backup" && !scenario("maintenance") && (
                <Command>keepstuff export --out ./backup</Command>
              )}
            </div>
          </div>
        ))}
        <dl className="grid gap-x-10 px-4 py-2 two:grid-cols-2">
          {facts.map(([name, value]) => (
            <div key={name} className="flex min-h-8.5 items-baseline justify-between gap-4 py-1.5">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className={cn("fact", loading && "self-center")}>
                {loading ? <Line className="w-20" /> : value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Section>
  )
}

function Rebuild() {
  const { phase, error, rebuilt, has } = useHealth()
  const busy = phase !== null
  const gaps = has("gaps")
  const other = useContext(Works).find(({ id }) => id === "c9f3hm8rza")
  return (
    <Section
      title="Rebuild from the backup records"
      text="Run this after you restore the database. Deleted pages won’t come back."
      action={
        <Button
          variant={rebuilt ? "outline" : "default"}
          aria-disabled={busy || undefined}
          onClick={rebuild}
        >
          <Busy busy={busy} meanwhile="Rebuilding…">
            {!rebuilt && !error ? "Start rebuild" : "Rebuild again"}
          </Busy>
        </Button>
      }
    >
      <div className="rounded-lg border px-4 py-3">
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div role="status" className="flex flex-col gap-2.5 text-muted-foreground">
          {!busy && !rebuilt && !error && <p>Not run since maintenance was turned on.</p>}
          {busy && (
            <p>
              {PHASES[phase]}… Step {phase + 1} of {PHASES.length}, {(phase + 1) * 14} records so
              far.
            </p>
          )}
          {rebuilt && !gaps && (
            <p className="text-foreground">
              Finished: 70 records, and no files are missing.{" "}
              {has("pending")
                ? "Wait until no backup records are waiting. Then look over your library, and turn maintenance off with "
                : "Look over your library, then turn maintenance off with "}
              <code className="font-mono text-[0.8125rem]">pnpm release</code>.
            </p>
          )}
          {rebuilt && gaps && (
            <>
              <p className="text-foreground">
                Finished, but 2 files are missing. Import them from your backup before you turn
                maintenance off.
              </p>
              <p className="text-foreground">
                v4 of{" "}
                {other ? (
                  <a
                    {...linkTo({ page: "library", item: other.id, detail: true })}
                    className="underline underline-offset-3"
                  >
                    {other.title}
                  </a>
                ) : (
                  "a deleted page"
                )}{" "}
                (<code className="font-mono text-[0.8125rem]">c9f3hm8rza</code>) was not restored,
                because its number is now used for other content. The page keeps what it has, and
                nobody new can see it. See “Restore” in the operations guide.
              </p>
            </>
          )}
        </div>
      </div>
    </Section>
  )
}
