import { LIMITS, type Scope, TOKEN_NAME_TAKEN, tokenNameKey } from "@keepstuff/core";
import { cn } from "cn";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../api.ts";
import { Busy } from "../../components/busy.tsx";
import { Command } from "../../components/copy.tsx";
import { CopyButton } from "../../components/copy-button.tsx";
import { Scroller } from "../../components/scroller.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../../components/ui/field.tsx";
import { Input } from "../../components/ui/input.tsx";
import { SCOPE_ORDER, SCOPES } from "../../library.ts";
import { created, renewTokens, useGuest } from "../../queries.ts";

const TAKEN = `${TOKEN_NAME_TAKEN}. Choose one that tells them apart.`;
const DEFAULTS: Scope[] = ["read", "write", "publish"];

/** Importing a backup only works together with reading and saving drafts. */
function withNeeds(scopes: Scope[], scope: Scope, on: boolean): Scope[] {
  const needed: Scope[] = ["read", "write"];
  if (on) {
    const all = [...scopes, scope, ...(scope === "restore" ? needed : [])];
    return SCOPE_ORDER.filter((s) => all.includes(s));
  }
  return scopes.filter((s) => s !== scope && !(s === "restore" && needed.includes(scope)));
}

type NewTokenProps = {
  open: boolean;
  close: () => void;
  names: string[];
};

/** Asks for a name and what the token may do, and then shows the token once. */
export function NewToken({ open, close, names }: NewTokenProps) {
  const [name, setName] = useState("");
  const [chosen, setScopes] = useState(DEFAULTS);
  const [problem, setProblem] = useState({ name: "", scopes: "", send: "" });
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState(false);
  /** How many times somebody tried to leave without a copy. */
  const [asked, setAsked] = useState(0);
  const lost = !!secret && !copied;
  const isGuest = !!useGuest();
  const offered = isGuest ? DEFAULTS : SCOPE_ORDER;
  // That they are a guest can turn out after they have chosen something.
  const scopes = chosen.filter((scope) => offered.includes(scope));

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    const tidy = name.normalize().trim().replace(/\s+/g, " ");
    const missing = {
      name: !tokenNameKey(tidy)
        ? "Enter a name."
        : tidy.length > LIMITS.tokenNameLength
          ? [...tidy].length === tidy.length
            ? `Use at most ${LIMITS.tokenNameLength} characters. This has ${tidy.length}.`
            : `Use at most ${LIMITS.tokenNameLength} characters. Emoji count as two or more.`
          : names.some((other) => tokenNameKey(other) === tokenNameKey(tidy))
            ? TAKEN
            : "",
      scopes: scopes.length ? "" : "Choose at least one.",
      send: "",
    };
    setProblem(missing);
    if (missing.name) return document.getElementById("token-name")?.focus();
    if (missing.scopes) return document.querySelector<HTMLElement>("[role=checkbox]")?.focus();
    setBusy(true);
    try {
      const { token, summary } = await api.createToken(tidy, scopes);
      setSecret(token);
      created(summary);
    } catch (error) {
      if (error instanceof ApiError && error.detail === TOKEN_NAME_TAKEN) {
        // Made somewhere else since this page was loaded.
        setProblem({ ...missing, name: TAKEN });
        document.getElementById("token-name")?.focus();
        renewTokens();
      } else setProblem({ ...missing, send: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const reset = () => {
    setName("");
    setScopes(DEFAULTS);
    setProblem({ name: "", scopes: "", send: "" });
    setSecret("");
    setCopied(false);
    setAsked(0);
  };
  /** Without a copy the token is lost, so that needs a second yes. */
  const leave = () => {
    if (lost) setAsked((times) => times + 1);
    else close();
  };
  // Only now has the warning taken its room.
  useEffect(() => {
    if (!asked) return;
    const button = document.querySelector<HTMLElement>("[data-token] button");
    button?.focus({ preventScroll: true });
    document.querySelector("[data-warning]")?.scrollIntoView({ block: "nearest" });
    button?.scrollIntoView({ block: "nearest" });
  }, [asked]);
  // What comes next starts at its top, wherever the button was that led there.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!secret) return;
    title.current?.focus();
    title.current?.closest("[role=dialog]")?.scrollTo(0, 0);
  }, [secret]);
  // In view together with the button that was pressed, which is below it.
  const failed = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!problem.send) return;
    failed.current?.scrollIntoView({ block: "nearest" });
    document.activeElement?.scrollIntoView({ block: "nearest" });
  }, [problem.send]);
  // On a low screen some of the permissions are out of view, and most are on from the start.
  const [long, setLong] = useState(false);
  // Closing the tab is no different.
  const holds = open && (busy || lost);
  useEffect(() => {
    if (!holds) return;
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", stay);
    return () => removeEventListener("beforeunload", stay);
  }, [holds]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next, { reason }) => {
        // A slip outside must not throw away a form, or a token that is shown only once.
        if (next || busy || reason === "outside-press") return;
        leave();
      }}
      onOpenChangeComplete={(next) => {
        if (next) return;
        if (secret) reset();
        // What was typed is still there next time, unless it was cancelled.
        else setProblem({ name: "", scopes: "", send: "" });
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
                  >{`keepstuff login --url ${location.origin}`}</Command>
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
                      setName(event.target.value);
                      setProblem({ ...problem, name: "" });
                    }}
                  />
                  <FieldError id="token-name-error">{problem.name}</FieldError>
                </Field>
                <FieldSet className="gap-3">
                  <FieldLegend variant="label">What it can do</FieldLegend>
                  <FieldError className="-mt-1.5">{problem.scopes}</FieldError>
                  {offered.map((scope) => (
                    <Field key={scope} orientation="horizontal" className="group/scope relative">
                      <Checkbox
                        id={`scope-${scope}`}
                        className="z-1"
                        readOnly={busy}
                        checked={scopes.includes(scope)}
                        aria-describedby={`scope-${scope}-note`}
                        onCheckedChange={(on) => {
                          setScopes(withNeeds(scopes, scope, on));
                          setProblem({ ...problem, scopes: "" });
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
                          {(isGuest && SCOPES[scope].forGuests) || SCOPES[scope].note}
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
                  reset();
                  close();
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
  );
}
