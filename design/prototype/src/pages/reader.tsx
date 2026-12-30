import { FileX, Wrench } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ButtonLink } from "../parts/button-link"
import {
  available,
  exact,
  inline,
  moment,
  NOW,
  picture,
  publishedElsewhere,
  shareUrl,
  titleOf,
  versionUrl,
  type Work,
} from "../data"
import { CopyButton } from "../parts/copy"
import { Logo, ThemeButton } from "../parts/header"
import { Picture } from "../parts/work"
import { linkTo, scenario, useRoute } from "../route"
import { Message, Unreachable } from "./library"

/** The page behind a share link: a thin bar, and the kept page itself below it. */
type Props = { work?: Work; change: (next: Partial<Work>) => void }

export function Reader({ work, change }: Props) {
  const { version } = useRoute()
  const main = useRef<HTMLElement>(null)
  // Published while the page was open: known everywhere at once, but the reader decides when to go on.
  const waiting = !!work?.version && scenario("update") && work.publishedAt !== NOW
  const [held, setHeld] = useState(waiting ? work.version : null)
  useEffect(() => {
    if (work && waiting) change(publishedElsewhere(work))
  }, [work, waiting, change])
  const newest = work?.version ?? 0
  // Reached with Tab where it scrolls, as nothing inside can take the focus.
  const [long, setLong] = useState(false)
  const top = useRef<HTMLDivElement>(null)
  const scroller = () =>
    main.current && main.current.scrollHeight > main.current.clientHeight + 1
      ? main.current
      : top.current
  useEffect(() => {
    const look = () => {
      const box = scroller()
      setLong(!!box && box.scrollHeight > box.clientHeight + 1)
    }
    const watch = new ResizeObserver(look)
    for (const part of [main.current, ...(main.current?.children ?? [])])
      if (part) watch.observe(part)
    look()
    return () => watch.disconnect()
  })
  // The page is all there is to scroll, wherever the focus is.
  useEffect(() => {
    const scroll = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return
      const box = scroller()
      if (!box || box.contains(event.target as Node)) return
      if (document.querySelector("[role=dialog]")) return
      const page = box.clientHeight * 0.9
      const by = { PageDown: page, PageUp: -page, End: box.scrollHeight, Home: -box.scrollHeight }
      const step = by[event.key as keyof typeof by]
      if (!step) return
      event.preventDefault()
      box.scrollBy({ top: step })
    }
    addEventListener("keydown", scroll)
    return () => removeEventListener("keydown", scroll)
  }, [])
  const update = () => setHeld(null)

  const shown = version ?? held ?? work?.version ?? "draft"
  const old = work?.history.find((v) => v.number === shown)
  // Another version starts from its top.
  const before = useRef(shown)
  useEffect(() => {
    if (before.current === shown) return
    before.current = shown
    main.current?.scrollTo(0, 0)
    top.current?.scrollTo(0, 0)
  }, [shown])
  const known = shown === "draft" ? work?.draft : old
  if (scenario("maintenance")) return <Closed />
  if (scenario("offline"))
    return (
      <div className="fixed inset-0 flex flex-col bg-background">
        <header className="flex h-16 items-center justify-between px-5 two:px-8">
          <Logo />
          <ThemeButton />
        </header>
        <main className="grid flex-1 place-items-center pb-24">
          <h1 className="sr-only">Page</h1>
          <Unreachable />
        </main>
      </div>
    )
  if (!work || !known || !available(work, shown))
    return (
      <div className="fixed inset-0 flex flex-col bg-background">
        <header className="flex h-16 items-center justify-between px-5 two:px-8">
          <Logo />
          <ThemeButton />
        </header>
        <main className="grid flex-1 place-items-center pb-24">
          <Message
            icon={<FileX />}
            title="This page isn’t available"
            text="The link may be incomplete, or the author stopped sharing it. Ask them for the full link."
          />
        </main>
      </div>
    )

  const title = titleOf(work, shown)
  const number = shown === "draft" ? null : shown
  const at = number === null ? work.draft! : (old?.at ?? NOW)
  const alone = number === null || work.visibility === "Private"
  const when = (
    <>
      {" · "}
      <time dateTime={at} title={exact(at)}>
        <span className="max-two:hidden">
          {number === null ? "Saved" : "Published"} {inline(at)}
        </span>
        <span className="two:hidden">{moment(at)}</span>
      </time>
    </>
  )
  // The link they came by: it goes on showing the latest version, or stays with this one.
  const link =
    version === null || shown === "draft"
      ? { text: shareUrl(work), label: held === null ? "Copy link" : "Copy latest link" }
      : { text: versionUrl(work, shown), label: `Copy v${shown} link` }
  return (
    <div ref={top} className="fixed inset-0 flex flex-col bg-background tight:overflow-auto">
      <header className="flex min-h-12 shrink-0 items-center gap-3 border-b px-4 py-2 max-[30rem]:flex-wrap max-[30rem]:gap-y-1">
        <span className="block w-6 overflow-hidden">
          <Logo />
        </span>
        <div className="flex min-w-0 flex-1 gap-x-3 max-[30rem]:order-1 max-[30rem]:basis-full max-two:flex-col max-two:pt-1.5 two:items-baseline">
          <h1 className="font-medium break-words max-two:line-clamp-2 two:truncate" title={title}>
            {title}
          </h1>
          {/* Where that is too long, "Only you" goes to a line of its own. */}
          <p className="text-[0.8125rem] text-muted-foreground max-two:pt-2 max-two:pb-1.5 max-[18rem]:shrink min-[18rem]:*:whitespace-nowrap two:shrink-0 two:whitespace-nowrap">
            <span className="fact">
              {number !== null && version === null && !alone ? (
                // The way to what is on the screen now, whatever is published later.
                <a
                  {...linkTo({ page: "read", item: work.id, version: number })}
                  title={`Link to v${number} only`}
                  // The room for a finger is beside and below it, as the title is above.
                  className="group relative outline-none after:absolute after:-inset-x-1 after:-top-1 after:-bottom-5 two:after:-inset-y-2 two:pointer-coarse:after:-inset-y-3"
                >
                  <span className="sr-only">Open </span>
                  <span className="text-foreground rounded-[2px] underline decoration-foreground/30 underline-offset-3 outline-offset-2 outline-ring group-hover:decoration-current group-focus-visible:outline-2">
                    v{number}
                  </span>
                  {when}
                </a>
              ) : (
                <>
                  {number === null ? <span className="font-sans">Draft</span> : `v${number}`}
                  {when}
                </>
              )}
              {alone && " ·"}
            </span>
            {alone && (
              <>
                {" "}
                <span>
                  Only you<span className="max-two:hidden"> can see this</span>
                </span>
              </>
            )}
          </p>
        </div>
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
          {number !== null && work.visibility !== "Private" && (
            // In words on phones too, as there are two links while a newer version waits.
            <CopyButton {...link} className="max-[24rem]:[&_svg]:hidden" />
          )}
          <ButtonLink
            variant="ghost"

            to={{ page: "library", item: work.id, detail: true, version }}
            className="text-muted-foreground"
          >
            Manage
          </ButtonLink>
          <ThemeButton />
        </div>
      </header>
      {held !== null && version === null && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center gap-x-3 border-b bg-accent px-4 py-1.5"
        >
          <p className="flex-1 basis-36">
            <span className="font-medium">v{newest} is out</span>, published {inline(NOW)}. Updating
            starts the page over.
          </p>
          <Button
            size="sm"
            className="ml-auto"
            onClick={() => {
              update()
              main.current?.focus({ preventScroll: true })
            }}
          >
            Update
          </Button>
        </div>
      )}
      {version !== null && number !== null && number < newest && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 border-b bg-accent px-4 py-1.5">
          <p className="flex-1 basis-36">This is an older version.</p>
          <span className="ml-auto" onClickCapture={update}>
            <ButtonLink
              variant="ghost"
              size="sm"
              to={{ page: "read", item: work.id, version: null }}
            >
              See the latest, v{newest}
            </ButtonLink>
          </span>
        </div>
      )}
      <main
        ref={main}
        tabIndex={long ? 0 : -1}
        aria-label={title}
        className="min-h-0 flex-1 overflow-auto bg-side outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid tight:min-h-full tight:flex-none tight:overflow-visible"
      >
        {scenario("loading") ? (
          <div role="status" aria-label="Loading" className="mx-auto max-w-[1200px]">
            <Skeleton className="aspect-[8/5] w-full rounded-none" />
          </div>
        ) : picture(work) ? (
          <Picture work={work} alt={title} className="mx-auto block w-full max-w-[1200px]" />
        ) : (
          <Message icon={<FileX />} title="No preview yet" text="This sample has no picture." />
        )}
      </main>
    </div>
  )
}

/** For visitors during maintenance. The owner still has the library. */
export function Closed() {
  return (
    <div className="fixed inset-0 flex flex-col bg-background">
      <header className="flex h-16 items-center gap-2 px-5 two:px-8">
        <Logo />
        <ButtonLink
          variant="ghost"
          to={{ page: "library" }}
          className="ml-auto text-muted-foreground"
        >
          Manage
        </ButtonLink>
        <ThemeButton />
      </header>
      <main className="grid flex-1 place-items-center pb-24">
        <Message
          icon={<Wrench />}
          title="Closed for maintenance"
          text="Links will work again afterwards."
        />
      </main>
    </div>
  )
}
