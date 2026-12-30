import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Conflict, send } from "../data"
import { Busy } from "./busy"
import { opener } from "./opener"
import { Scroller } from "./scroller"
import { TIGHT } from "./screen"

export type Question = {
  title: string
  body: ReactNode
  confirm: string
  busy: string
  danger?: boolean
  done: () => void
  /** Fetches what someone else changed in the meantime. Without it, there is no conflict. */
  refresh?: () => void
  /** Once the question is gone and the focus is free to go elsewhere. */
  then?: () => void
  /** Where to go when the button that asked is gone. */
  rest?: () => HTMLElement | null | undefined
  /** The same as `then`, after `refresh`, when there is something new to look at. */
  thenLatest?: () => void
}

/** Asks before anything that others see or that cannot be undone. Closing it changes nothing. */
export function Confirm({ question, close }: { question: Question | null; close: () => void }) {
  // Keeps the words in place while the dialog fades out.
  const [last, setLast] = useState(question)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  if (question && question !== last) {
    setLast(question)
    setError(null)
  }
  // In view together with the button that was pressed, which is below it.
  const failed = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (!failed.current) return
    failed.current.scrollIntoView({ block: "nearest" })
    document.activeElement?.scrollIntoView({ block: "nearest" })
  }, [error])
  const then = useRef<(() => void) | undefined>(undefined)
  // An earlier message must not cover the buttons.
  useEffect(() => {
    if (question) toast.dismiss()
  }, [question])
  /** What comes next takes the focus itself. */
  const moves = useRef(false)
  const goOn = (next?: () => void) => {
    then.current = next
    moves.current = !!next
  }
  // Taken before the menu that asked is gone.
  const from = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!question) return
    from.current = opener()
    moves.current = false
  }, [question])
  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      await send(!!question?.refresh)
      close()
      goOn(question?.then)
      question?.done()
      // What was focused may be gone by now. Then the page's own heading is the next best place.
      setTimeout(() => {
        const { activeElement, body } = document
        if (!activeElement || activeElement === body)
          document.querySelector<HTMLElement>("[data-heading]")?.focus()
      }, 200)
    } catch (failure) {
      setError(failure as Error)
      // At once, so that even after "Cancel" nobody decides about what is out of date.
      if (failure instanceof Conflict) question?.refresh?.()
    } finally {
      setBusy(false)
    }
  }
  return (
    <AlertDialog
      open={!!question}
      onOpenChange={(open) => !open && !busy && close()}
      onOpenChangeComplete={(open) => {
        if (open) return
        then.current?.()
        then.current = undefined
        setTimeout(() => {
          if (document.activeElement === document.body) last?.rest?.()?.focus()
        }, 50)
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
            {error instanceof Conflict ? "Nothing was changed" : last?.title}
          </AlertDialogTitle>
          <AlertDialogDescription render={<div />} className="flex flex-col gap-2.5 text-pretty">
            {error instanceof Conflict ? <p>{error.message}</p> : last?.body}
          </AlertDialogDescription>
        </Scroller>
        {error && !(error instanceof Conflict) && (
          <p ref={failed} role="alert" className="shrink-0 text-destructive">
            {error.message}
          </p>
        )}
        <AlertDialogFooter>
          {error instanceof Conflict ? (
            <>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  close()
                  goOn(last?.thenLatest)
                }}
              >
                Show the latest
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
  )
}
