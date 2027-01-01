import { TRIAL, type TrialState } from "@keepstuff/core";
import { cn } from "cn";
import { TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { HOME, PRIVACY } from "../addresses.ts";
import { startSignIn } from "../api.ts";
import { GoogleButton } from "../components/google-button.tsx";
import { PublicFrame } from "../components/public-frame.tsx";
import { Wall } from "../components/wall.tsx";
import { settleSignOut } from "../signed-out.ts";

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
      const google = await startSignIn(to);
      await settleSignOut();
      location.assign(google);
    } catch (error) {
      setBusy(false);
      setProblem((error as Error).message);
    }
  };
  // Whoever has had their turn is not asked again.
  const canTry = trial === "open" && error !== "trial_over";
  return (
    <div className="relative isolate overflow-clip">
      <Wall />
      <PublicFrame className="max-w-[100rem]">
        {/* On its own ground, which covers the wall from here on. With more room the wall ends beside it. */}
        <main className="mt-auto flex flex-col items-start gap-5 [--fade:8rem] bg-[linear-gradient(transparent,var(--background)_var(--fade))] px-5 pt-36 pb-8 two:px-8 two:pb-14 lg:my-auto lg:w-[min(50%,45rem)] lg:bg-none lg:pt-4 lg:pb-20 [@media(height<32rem)]:[--fade:2.5rem] [@media(height<32rem)]:pt-10">
          <h1
            className={cn(
              "text-[min(11.8vw,2.875rem)] leading-none font-semibold tracking-[-0.05em] text-balance",
              canTry ? "lg:text-6xl lg:leading-none" : "lg:text-[4.75rem] lg:leading-none",
            )}
          >
            {canTry ? `Try KeepStuff for ${TRIAL.hours} hours` : "Sign in"}
          </h1>
          <p className="max-w-120 text-base text-pretty text-muted-foreground two:text-lg">
            {canTry
              ? "Sign in with Google, and you get a library of your own."
              : trial === "full"
                ? "The owner of this site and people with a trial can sign in. All places for new trials are taken right now."
                : "For the owner of this site, and anyone they’ve let in."}
          </p>
          {canTry && <Terms />}
          <p>
            <a href={PRIVACY} className="underline underline-offset-3">
              What is stored about you, and for how long
            </a>
          </p>
          {problem && (
            <p
              role="alert"
              className="flex max-w-120 gap-2.5 rounded-lg bg-warning-surface px-3.5 py-3 text-[0.9375rem] text-pretty"
            >
              <TriangleAlert className="mt-0.5 size-4.5 shrink-0 text-warning" />
              {problem}
            </p>
          )}
          <GoogleButton busy={busy} onClick={start} aria-describedby={canTry ? TERMS : undefined} />
          {canTry && (
            <p className="text-[0.8125rem] text-pretty text-muted-foreground">
              The owner of this site signs in here too. For a library that stays,{" "}
              <a href={`${HOME}#host`} className="underline underline-offset-3">
                host your own
              </a>
              .
            </p>
          )}
        </main>
      </PublicFrame>
    </div>
  );
}

const UP_TO_MB = `up to ${TRIAL.versionBytes / 1_000_000}\u00a0MB`;

const TERMS = "terms";

/** What somebody has to know before they start, as nothing can be brought back. */
const Terms = () => (
  <dl
    id={TERMS}
    className="grid gap-x-8 gap-y-4 border-t border-foreground/20 pt-4.5 two:grid-cols-2"
  >
    <Term name="What you can keep">
      {TRIAL.pages} pages with {TRIAL.versions} versions each, {UP_TO_MB} per version. You can’t
      share them, and nobody else who tries KeepStuff can see them.
    </Term>
    <Term name="How it ends">
      {TRIAL.hours} hours after you first sign in, your pages can’t be opened any more. They are
      deleted for good within the hour.
    </Term>
    <Term name="What is stored about you">
      Your name, picture, email address and Google account number, until your pages are deleted.
      After that, for {TRIAL.memoryDays} days, a code that stops the same account from starting
      over. Automatic database backups may hold deleted data for up to 30 days.
    </Term>
    <Term name="Who runs this">
      The owner of this site, who sees your name, address and how much you use, and could look into
      the database and your files. Don’t keep anything confidential here.
    </Term>
  </dl>
);

const Term = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt className="font-medium">{name}</dt>
    <dd className="text-pretty text-muted-foreground">{children}</dd>
  </div>
);
