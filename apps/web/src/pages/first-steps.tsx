import { Check } from "lucide-react";
import type { ReactNode } from "react";

import { ButtonLink } from "../components/button-link.tsx";
import { Command } from "../components/copy.tsx";
import { useGuest, useTokens } from "../queries.ts";

export function FirstSteps() {
  const isGuest = !!useGuest();
  const hasToken = (useTokens().data?.tokens.length ?? 0) > 0;
  return (
    <div className="mx-auto max-w-lg px-5 py-16">
      <h1 tabIndex={-1} data-heading className="outline-none text-xl font-semibold tracking-tight">
        Keep your first page
      </h1>
      <p className="mt-1.5 text-muted-foreground">
        Pages your AI agent makes are kept here.{" "}
        {isGuest ? "Only you can see them." : "They stay private until you share them."}
      </p>
      <ol className="mt-8 flex flex-col gap-7">
        <Step number={1} title="Create an access token" done={hasToken}>
          <ButtonLink variant={hasToken ? "outline" : "default"} to="/settings">
            Open Settings
          </ButtonLink>
        </Step>
        <Step number={2} title="Install KeepStuff on your computer, and sign in">
          <Command>npm install --global keepstuff</Command>
          <Command>{`keepstuff login --url ${location.origin}`}</Command>
          <p className="text-muted-foreground">
            Claude Code and Codex can learn how to use it. Run this for them:
          </p>
          <Command>keepstuff skill install</Command>
        </Step>
        <Step number={3} title="Ask your agent to keep a page, or do it yourself">
          <Command>keepstuff publish ./lesson.html</Command>
        </Step>
      </ol>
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
