import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { isConflict, isGone } from "../api.ts";
import { Busy } from "./busy.tsx";
import { opener } from "./opener.ts";
import { TIGHT } from "./screen.ts";
import { Scroller } from "./scroller.tsx";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "./ui/alert-dialog.tsx";

export type Question = {
  title: string;
  body: ReactNode;
  confirm: string;
  busy: string;
  danger?: boolean;
  /** Sends the change, and writes down what it has brought. */
  act: () => Promise<unknown>;
  done?: () => void;
  /**
   * Fetches what someone else changed in the meantime, and returns whether that worked. What is
   * being worked on has to stay.
   */
  refresh?: () => Promise<boolean>;
  /** Once the question is gone and the focus is free to go elsewhere. */
  after?: () => void;
  /** Where to go when the button that asked is gone. */
  rest?: () => HTMLElement | null | undefined;
};

type ConfirmProps = {
  question: Question | null;
  close: () => void;
  /** For whoever wants to see what is new after `refresh`, as it is known then. */
  showLatest?: () => void;
  /** What that would cost. */
  latestNote?: string | false;
};

/** Asks before anything that others see or that cannot be undone. Closing it changes nothing. */
export function Confirm({ question, close, showLatest, latestNote }: ConfirmProps) {
  // Keeps the words in place while the dialog fades out.
  const [last, setLast] = useState(question);
  const [note, setNote] = useState(latestNote);
  if (question && note !== latestNote) setNote(latestNote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  /** What someone else changed. Until it is there, nobody can go to it or say what that costs. */
  const [latest, setLatest] = useState<"loading" | "ready" | "failed">("loading");
  if (question && question !== last) {
    setLast(question);
    setError(null);
  }
  // In view together with the button that was pressed, which is below it.
  const failed = useRef<HTMLParagraphElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: for every error, also the same one again.
  useEffect(() => {
    if (!failed.current) return;
    failed.current.scrollIntoView({ block: "nearest" });
    document.activeElement?.scrollIntoView({ block: "nearest" });
  }, [error, latest]);
  const next = useRef<(() => void) | undefined>(undefined);
  // An earlier message must not cover the buttons.
  useEffect(() => {
    if (question) toast.dismiss();
  }, [question]);
  /** What comes next takes the focus itself. */
  const moves = useRef(false);
  const goOn = (step?: () => void) => {
    next.current = step;
    moves.current = !!step;
  };
  // Taken before the menu that asked is gone.
  const from = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!question) return;
    from.current = opener();
    moves.current = false;
  }, [question]);
  const asked = useRef(0);
  const load = async () => {
    const at = ++asked.current;
    setLatest("loading");
    const isFresh = (await question?.refresh?.()) ?? true;
    if (at === asked.current) setLatest(isFresh ? "ready" : "failed");
  };
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await question?.act();
      close();
      goOn(question?.after);
      question?.done?.();
      // What was focused may be gone by now. Then the page's own heading is the next best place.
      setTimeout(() => {
        const { activeElement, body } = document;
        if (!activeElement || activeElement === body)
          document.querySelector<HTMLElement>("[data-heading]")?.focus();
      }, 200);
    } catch (failure) {
      setError(failure as Error);
      if (isConflict(failure)) load();
    } finally {
      setBusy(false);
    }
  };
  const conflict = isConflict(error) ? error : null;
  /** What was asked about is gone. The page behind should not go on showing it. */
  const leave = () => {
    if (isGone(error)) next.current = question?.refresh;
    close();
  };
  return (
    <AlertDialog
      open={!!question}
      onOpenChange={(open) => !open && !busy && leave()}
      onOpenChangeComplete={(open) => {
        if (open) return;
        next.current?.();
        next.current = undefined;
        setTimeout(() => {
          if (document.activeElement === document.body) last?.rest?.()?.focus();
        }, 50);
      }}
    >
      <AlertDialogContent
        className="tight:scroll-py-2 tight:overflow-y-auto"
        // Not the list of versions, which would scroll the question away. In a tight window "Cancel"
        // would do so too, so it starts with the question there.
        initialFocus={() =>
          document.querySelector<HTMLElement>(
            `[data-slot=alert-dialog-${TIGHT.matches ? "title" : "cancel"}]`,
          )
        }
        finalFocus={() => !moves.current && (from.current?.isConnected ? from.current : true)}
      >
        <Scroller
          whole
          label="Question"
          className="flex flex-col gap-1.5 text-left *:min-w-0 *:shrink-0"
        >
          <AlertDialogTitle tabIndex={-1} className="outline-none">
            {conflict ? "Nothing was changed" : last?.title}
          </AlertDialogTitle>
          <AlertDialogDescription render={<div />} className="flex flex-col gap-2.5 text-pretty">
            {conflict ? <p role="alert">{conflict.message}</p> : last?.body}
            {conflict && latest === "ready" && note && <p>{note}</p>}
          </AlertDialogDescription>
        </Scroller>
        {error && (!conflict || latest === "failed") && (
          <p ref={failed} role="alert" className="shrink-0 text-destructive">
            {conflict ? "The latest couldn’t be loaded." : error.message}
          </p>
        )}
        <AlertDialogFooter>
          {conflict ? (
            <>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                aria-disabled={latest === "loading" || undefined}
                onClick={() => {
                  if (latest === "loading") return;
                  if (latest === "failed") return void load();
                  close();
                  goOn(showLatest);
                }}
              >
                <Busy busy={latest === "loading"} meanwhile="Loading…">
                  {latest === "failed" ? "Try again" : "Show the latest"}
                </Busy>
              </AlertDialogAction>
            </>
          ) : (
            <>
              <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                aria-disabled={busy || undefined}
                className={
                  last?.danger
                    ? "bg-clip-border bg-destructive text-destructive-foreground hover:bg-destructive-hover"
                    : ""
                }
                onClick={() => !busy && run()}
              >
                <Busy busy={busy} meanwhile={last?.busy}>
                  {last?.confirm}
                </Busy>
              </AlertDialogAction>
            </>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
