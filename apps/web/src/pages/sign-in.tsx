import { TRIAL, type TrialState } from "@keepstuff/core";
import { LogIn, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { WELCOME } from "../addresses.ts";
import { startSignIn } from "../api.ts";
import { Button } from "../components/ui/button.tsx";
import { Problem } from "./problems.tsx";

type Props = {
  /** The page to go on to. */
  to: string;
  /** Why the last try led back here, in the words of Better Auth or of the API Worker. */
  error: string | undefined;
  /** Whether somebody new can try KeepStuff here. */
  trial: TrialState;
};

/** They came back from Google with an account that may not come in. */
const NOT_ALLOWED =
  "This Google account can’t manage this site. Choose the one that belongs to its owner.";
const REASONS = new Map([
  ["not_allowed", NOT_ALLOWED],
  ["account_not_linked", NOT_ALLOWED],
  ["unavailable", "Signing in isn’t possible right now. Try again in a minute."],
  ["trial_closed", "Nobody new can try KeepStuff here right now."],
  ["trial_full", "All places are taken right now. Try again later."],
  [
    "trial_over",
    `Your trial is over, and everything in it is deleted within the hour. You can start another one after ${TRIAL.memoryDays} days, or host your own.`,
  ],
]);

export function SignIn({ to, error, trial }: Props) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(
    error && (REASONS.get(error) ?? "Google didn’t sign you in. Try again."),
  );
  // The way back from Google can show this page again as it was left.
  useEffect(() => {
    const reset = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    addEventListener("pageshow", reset);
    return () => removeEventListener("pageshow", reset);
  }, []);
  const start = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      location.assign(await startSignIn(to));
    } catch (error) {
      setBusy(false);
      setProblem((error as Error).message);
    }
  };
  // Whoever has had their turn is not asked again.
  const canTry = trial === "open" && error !== "trial_over";
  return (
    <Problem
      icon={<LogIn />}
      title={canTry ? `Try KeepStuff for ${TRIAL.hours} hours` : "Sign in"}
      text={
        canTry
          ? "Sign in with Google, and you get a library of your own."
          : trial === "full"
            ? "The owner of this site and people with a trial can sign in. All places for new trials are taken right now."
            : "Only the owner of this site can manage it."
      }
    >
      {problem && (
        <p role="alert" className="flex gap-2 text-left">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          {problem}
        </p>
      )}
      {canTry && <Terms />}
      <Button disabled={busy} onClick={start}>
        {busy ? "Opening Google…" : "Continue with Google"}
      </Button>
      {canTry && (
        <p className="text-[0.8125rem] text-muted-foreground">
          The owner of this site signs in here too. For a library that stays,{" "}
          <a href={`${WELCOME}#host`} className="underline underline-offset-3">
            host your own
          </a>
          .
        </p>
      )}
    </Problem>
  );
}

const UP_TO_MB = `up to ${TRIAL.versionBytes / 1_000_000}\u00a0MB`;

/** What somebody has to know before they start, as nothing can be brought back. */
const Terms = () => (
  <dl className="flex w-full flex-col gap-3 rounded-lg border bg-side p-4 text-left">
    <Term name="What you can keep">
      {TRIAL.pages} pages with {TRIAL.versions} versions each, {UP_TO_MB} per version. You can’t
      share them, and nobody else who tries KeepStuff can see them.
    </Term>
    <Term name="How it ends">
      {TRIAL.hours} hours after you first sign in, your pages can’t be opened any more. They are
      deleted for good within the hour.
    </Term>
    <Term name="What is stored about you">
      Your email address and Google account number, until your pages are deleted. After that, for{" "}
      {TRIAL.memoryDays} days, only a code that stops the same account from starting over. Automatic
      database backups may hold deleted data for up to 30 days.
    </Term>
    <Term name="Who runs this">
      The owner of this site, who sees your address and how much you use, and could look into the
      database. Don’t keep anything confidential here.
    </Term>
  </dl>
);

const Term = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt className="font-medium">{name}</dt>
    <dd className="text-pretty text-muted-foreground">{children}</dd>
  </div>
);
