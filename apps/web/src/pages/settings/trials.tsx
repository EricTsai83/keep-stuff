import { TRIAL, type TrialSummary, type TrialsStatus } from "@keepstuff/core";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../api.ts";
import { Busy } from "../../components/busy.tsx";
import { Confirm, type Question } from "../../components/confirm.tsx";
import { Failure } from "../../components/failure.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select.tsx";
import { trialsChanged, useMaintenance, useTrials } from "../../queries.ts";
import { inline } from "../../time.ts";
import { Section } from "./section.tsx";
import { size } from "./size.ts";

const SEATS = [10, 25, 50, 100, TRIAL.seats, TRIAL.mostSeats];
const TITLE = "Trials";

/** Who tries KeepStuff here. Without the sign-in with Google nobody can, and this is not there. */
export function Trials() {
  const { data, error, refetch } = useTrials();
  if (error && !data) {
    return (
      <Section title={TITLE}>
        <div className="rounded-lg border">
          <Failure error={error} retry={() => refetch()} />
        </div>
      </Section>
    );
  }
  return data?.isAvailable ? <Manage {...data} /> : null;
}

function Manage({ isOpen, seats, trials }: TrialsStatus) {
  const frozen = useMaintenance();
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const set = async (change: Parameters<typeof api.setTrials>[0]) => {
    if (busy) return;
    setBusy(true);
    try {
      await trialsChanged(await api.setTrials(change));
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const end = (some: readonly TrialSummary[]) => {
    const [one] = some;
    const isOne = some.length === 1;
    setQuestion({
      title: isOne ? `End the trial of ${one?.email}?` : `End all ${some.length} trials?`,
      body: `${isOne ? "Their" : "All"} pages are deleted right away, and can’t be brought back. ${
        isOne ? "This person" : "These people"
      } can’t start another trial for ${TRIAL.memoryDays} days.`,
      confirm: isOne ? "End trial" : "End all",
      busy: "Ending…",
      danger: true,
      rest: () => document.getElementById("open-trials"),
      act: async () => trialsChanged(await api.endTrials(some.map(({ id }) => id))),
      done: () => toast.success(isOne ? "The trial has ended" : "All trials have ended"),
    });
  };
  const choices = [...new Set([...SEATS, seats])].sort((a, b) => a - b);
  return (
    <Section
      title={TITLE}
      text={`Anyone with a Google account can try KeepStuff here for ${TRIAL.hours} hours. They can’t see your pages or share theirs, and everything they made is deleted afterwards.`}
      action={
        <Button
          id="open-trials"
          variant="outline"
          disabled={frozen}
          aria-disabled={busy || undefined}
          onClick={() => set({ isOpen: !isOpen })}
        >
          <Busy busy={busy} meanwhile="Saving…">
            {isOpen ? "Close trials" : "Open trials"}
          </Busy>
        </Button>
      }
    >
      <div className="rounded-lg border">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
          <p role="status">
            <strong className="font-medium">{isOpen ? "Open." : "Closed."}</strong>{" "}
            {isOpen
              ? trials.length < seats
                ? "New people can start."
                : "All places are taken, so nobody new can start."
              : trials.length > 0
                ? "Nobody new can start. Those below go on until their time is over."
                : "Nobody can start one."}
          </p>
          <div className="flex items-center gap-2">
            <span id="trial-seats" className="text-muted-foreground">
              People at once
            </span>
            <Select
              value={seats}
              disabled={frozen || busy}
              onValueChange={(next) => next && set({ seats: next })}
            >
              <SelectTrigger aria-labelledby="trial-seats">
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="end">
                {choices.map((choice) => (
                  <SelectItem key={choice} value={choice}>
                    {choice}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {trials.length > 0 && (
          <>
            <div className="flex min-h-11 items-center justify-between gap-4 border-y bg-side py-1.5 pr-2 pl-4">
              <h3 className="fact">
                {trials.length} of {seats} places taken
              </h3>
              {trials.length > 1 && (
                <Button
                  variant="ghost"
                  className="text-muted-foreground"
                  onClick={() => end(trials)}
                >
                  End all…
                </Button>
              )}
            </div>
            <ul data-fades="" className="max-h-96 divide-y overflow-auto">
              {trials.map((trial) => (
                <li key={trial.id} className="flex items-center gap-4 py-3 pr-2 pl-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium break-words">{trial.name || trial.email}</p>
                    {trial.name && (
                      <p className="break-words text-muted-foreground">{trial.email}</p>
                    )}
                    <p className="mt-0.5 text-[0.8125rem] leading-[1.1875rem] text-muted-foreground">
                      {factsOf(trial)}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    aria-label={`End the trial of ${trial.email}`}
                    className="text-muted-foreground"
                    onClick={() => end([trial])}
                  >
                    End…
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <Confirm question={question} close={() => setQuestion(null)} />
    </Section>
  );
}

function factsOf({ pages, uploadedBytes, endsAt }: TrialSummary) {
  const isOver = Date.parse(endsAt) <= Date.now();
  return [
    pages === 1 ? "1 page" : `${pages} pages`,
    `${size(uploadedBytes)} uploaded`,
    isOver ? "Over, and deleted within the hour" : `Ends ${inline(endsAt)}`,
  ].join(" · ");
}
