import type { RebuildPhase, RebuildStep } from "@keepstuff/core";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError, api, isConflict } from "../../api.ts";
import { Busy } from "../../components/busy.tsx";
import { ItemLink } from "../../components/health.tsx";
import { Button } from "../../components/ui/button.tsx";
import { queryClient, useSystem } from "../../queries.ts";
import { Section } from "./section.tsx";

const PHASES: Record<RebuildPhase, string> = {
  revocations: "Turning off revoked tokens",
  deletions: "Applying deletions",
  versions: "Rebuilding versions",
  sharing: "Rebuilding sharing",
  files: "Checking files",
};
const ORDER = Object.keys(PHASES);

type Progress = { phase: RebuildPhase; processed: number };
type Result = { processed: number; missing: number; conflicts: string[] };

/** Replays the journal, one small step at a time, until nothing is left. */
async function replay(onStep: (progress: Progress) => void): Promise<Result> {
  const result: Result = { processed: 0, missing: 0, conflicts: [] };
  let cursor: string | null = null;
  do {
    const step: RebuildStep = await api.rebuild(cursor);
    result.processed += step.processed;
    result.missing += step.missingFiles.length;
    result.conflicts.push(...step.conflicts);
    onStep({ phase: step.phase, processed: result.processed });
    cursor = step.nextCursor;
  } while (cursor);
  return result;
}

export function Rebuild() {
  const [progress, setProgress] = useState<Progress>({ phase: "revocations", processed: 0 });
  const { mutate, data, error, isPending, isIdle } = useMutation({
    mutationFn: () => {
      setProgress({ phase: "revocations", processed: 0 });
      return replay(setProgress);
    },
    onSettled: () => queryClient.invalidateQueries(),
  });
  // It runs in this page, step by step, so closing the page would leave it half done.
  useEffect(() => {
    if (!isPending) return;
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", stay);
    return () => removeEventListener("beforeunload", stay);
  }, [isPending]);

  const { phase, processed } = progress;
  return (
    <Section
      title="Rebuild from the backup records"
      text="Run this after you restore the database. Deleted pages won’t come back."
      action={
        <Button
          variant={data ? "outline" : "default"}
          aria-disabled={isPending || undefined}
          onClick={() => !isPending && mutate()}
        >
          <Busy busy={isPending} meanwhile="Rebuilding…">
            {isIdle ? "Start rebuild" : "Rebuild again"}
          </Busy>
        </Button>
      }
    >
      <div className="rounded-lg border px-4 py-3">
        {error && <Stopped error={error} />}
        <div role="status" className="flex flex-col gap-2.5 text-muted-foreground">
          {isIdle && <p>Not run since you opened this page.</p>}
          {isPending && (
            <p>
              {PHASES[phase]}… Step {ORDER.indexOf(phase) + 1} of {ORDER.length}, {processed}{" "}
              records so far.
            </p>
          )}
          {data && <Finished {...data} />}
        </div>
      </div>
    </Section>
  );
}

const code = "font-mono text-[0.8125rem]";

function Finished({ processed, missing, conflicts }: Result) {
  const isWaiting = (useSystem().data?.pendingRecords ?? 0) > 0;
  const files = missing === 1 ? "1 file is missing" : `${missing} files are missing`;
  return (
    <>
      <p className="text-foreground">
        {missing > 0 ? (
          `Finished, but ${files}. Import ${missing === 1 ? "it" : "them"} from your backup before you turn maintenance off.`
        ) : (
          <>
            Finished: {processed} records, and no files are missing.{" "}
            {isWaiting
              ? "Wait until no backup records are waiting. Then look over your library, and turn maintenance off with "
              : "Look over your library, then turn maintenance off with "}
            <code className={code}>pnpm release</code>.
          </>
        )}
      </p>
      {conflicts.length > 0 && (
        <div className="flex flex-col gap-1.5 text-foreground">
          <p>
            These versions were not restored, because their numbers are now used for other content.
            The pages keep what they have, and nobody new can see them. See “Restore” in the
            operations guide.
          </p>
          <ul className="flex flex-col gap-0.5">
            {conflicts.map((conflict) => {
              const [id = "", version] = conflict.split(" ");
              return (
                <li key={conflict}>
                  <ItemLink id={id} /> <code className={code}>{version}</code>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

function Stopped({ error }: { error: Error }) {
  const detail = error instanceof ApiError && error.code === "INTERNAL" ? error.detail : null;
  return (
    <p role="alert" className="text-destructive">
      {isConflict(error)
        ? "This rebuild was replaced by another one. If nobody else started it, run it again."
        : detail
          ? "The rebuild stopped. See “Restore” in the operations guide. The reason: "
          : `The rebuild stopped. ${error.message} It is safe to start again.`}
      {detail && <code className={code}>{detail}</code>}
    </p>
  );
}
