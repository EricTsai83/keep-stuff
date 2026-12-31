import { LogIn, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { startSignIn } from "../api.ts";
import { Button } from "../components/ui/button.tsx";
import { Problem } from "./problems.tsx";

type Props = {
  /** The page to go on to. */
  to: string;
  /** Why the last try led back here, in the words of Better Auth. */
  error: string | undefined;
};

/** They came back from Google with an account that may not come in. */
const REFUSED = ["not_allowed", "account_not_linked"];

export function SignIn({ to, error }: Props) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(
    error &&
      (REFUSED.includes(error)
        ? "This Google account can’t manage this site. Choose the one that belongs to its owner."
        : "Google didn’t sign you in. Try again."),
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
  return (
    <Problem icon={<LogIn />} title="Sign in" text="Only the owner of this site can manage it.">
      {problem && (
        <p role="alert" className="flex gap-2 text-left">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          {problem}
        </p>
      )}
      <Button disabled={busy} onClick={start}>
        {busy ? "Opening Google…" : "Continue with Google"}
      </Button>
    </Problem>
  );
}
