import { Check } from "lucide-react";
import type { ReactNode } from "react";

import { ButtonLink } from "../components/button-link.tsx";
import { Command } from "../components/copy.tsx";
import { CopyButton } from "../components/copy-button.tsx";
import { RetryButton } from "../components/failure.tsx";
import { Button } from "../components/ui/button.tsx";
import { useSession, useTokens } from "../queries.ts";
import { NewToken } from "./settings/new-token.tsx";

const EXAMPLE = "Make an interactive page about the phases of the moon and save it in KeepStuff.";

type Props = { creating: boolean; setCreating: (open: boolean) => void };

export function FirstSteps({ creating, setCreating }: Props) {
  const session = useSession();
  const list = useTokens();
  const tokens = list.data?.tokens ?? [];
  const problem = !session.data && session.error ? session : !list.data && list.error ? list : null;
  const hasToken = tokens.length > 0;
  return (
    <div className="mx-auto max-w-xl px-5 pt-8 pb-16 two:pt-12">
      <h1 tabIndex={-1} data-heading className="title-page outline-none">
        Keep your first page
      </h1>
      <p className="mt-1.5 text-muted-foreground">
        Tell your AI agent to keep a page, and it lands here.{" "}
        {session.data?.guest ? "Only you can see it." : "It stays private until you share it."}
      </p>
      <ol className="mt-8 flex flex-col gap-7">
        <Step number={1} title="Install KeepStuff on your computer">
          <Command>npm install --global keepstuff</Command>
        </Step>
        <Step number={2} title="Create an access token" done={hasToken}>
          <div className="flex flex-wrap gap-2">
            <Button
              variant={hasToken ? "outline" : "default"}
              disabled={!list.data || !session.data}
              onClick={() => setCreating(true)}
            >
              New token
            </Button>
            {hasToken && (
              <ButtonLink variant="ghost" to="/settings">
                Manage tokens
              </ButtonLink>
            )}
          </div>
          {problem && (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              <span>{problem.error.message}</span>
              <RetryButton error={problem.error} retry={() => problem.refetch()} />
            </div>
          )}
          <p className="mt-1 text-muted-foreground">
            Then sign in on your computer, and paste the token when it asks:
          </p>
          <Command>{`keepstuff login --url ${location.origin}`}</Command>
        </Step>
        <Step number={3} title="Teach Claude Code or Codex to keep pages">
          <Command>keepstuff skill install</Command>
          <p className="mt-1 text-muted-foreground">Then try asking your agent:</p>
          <div className="flex flex-wrap items-center gap-3 rounded-lg bg-accent p-3">
            <p className="min-w-0 flex-1 basis-56">“{EXAMPLE}”</p>
            <CopyButton text={EXAMPLE} label="Copy prompt" />
          </div>
          <details className="mt-1">
            <summary className="cursor-pointer text-muted-foreground">
              Publish your own HTML file instead
            </summary>
            <p className="my-2">Replace lesson.html with the name of your file.</p>
            <Command>keepstuff publish ./lesson.html</Command>
          </details>
        </Step>
      </ol>
      <NewToken
        open={creating}
        close={() => setCreating(false)}
        names={tokens.map(({ name }) => name)}
      />
    </div>
  );
}

type StepProps = { number: number; title: string; done?: boolean; children: ReactNode };

function Step({ number, title, done, children }: StepProps) {
  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3">
      <span className="grid size-7 place-items-center rounded-full bg-muted text-[0.8125rem] font-medium tabular-nums">
        {done ? (
          <>
            <Check className="size-4 text-success" />
            <span className="sr-only">Done</span>
          </>
        ) : (
          number
        )}
      </span>
      <div className="flex flex-col items-start gap-3 *:max-w-full max-[14rem]:*:max-w-none">
        <h2 className="leading-7 font-medium">{title}</h2>
        <div className="flex w-full flex-col gap-2.5 *:max-w-full max-[14rem]:-ml-10 max-[14rem]:w-[calc(100%+2.5rem)]">
          {children}
        </div>
      </div>
    </li>
  );
}
