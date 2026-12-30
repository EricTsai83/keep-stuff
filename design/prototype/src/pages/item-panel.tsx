import {
  Code,
  Ellipsis,
  Eye,
  FileText,
  FileX,
  Fingerprint,
  Link2,
  RotateCcw,
  RotateCw,
  Trash2,
} from "lucide-react"
import { cn } from "cn"
import { flushSync } from "react-dom"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  embedCode,
  day,
  exact,
  inline,
  moment,
  NOW,
  shareUrl,
  titleOf,
  VISIBILITY,
  versionUrl,
  publishedElsewhere,
  type Shown,
  type Visibility,
  type Work,
} from "../data"
import { ButtonLink } from "../parts/button-link"
import { Confirm, type Question } from "../parts/confirm"
import { usePlace } from "../parts/place"
import { copy, CopyButton } from "../parts/copy"
import { Hint } from "../parts/hint"
import { Picture } from "../parts/work"
import { go, scenario, useRoute } from "../route"

const FEW = 5

type Props = {
  work: Work
  back: ReactNode
  change: (next: Partial<Work>) => void
  remove: () => void
}

export function ItemPanel({ work, back, change, remove }: Props) {
  // Follows new versions until the owner picks one.
  const { version, detail } = useRoute()
  const known = version === "draft" ? work.draft : work.history.some((v) => v.number === version)
  const picked = version
  /** Asked for by its address, but never there or not any more. */
  const lost = version !== null && !known
  const setPicked = (next: Shown | null) =>
    go({ item: work.id, version: next === latest ? null : next, detail }, "replace")
  const bar = useRef<HTMLElement>(null)
  /** For the buttons in the bar, which are replaced by others when they are used. */
  const pickInBar = (next: Shown | null) => {
    setPicked(next)
    setTimeout(() => (bar.current?.querySelector<HTMLElement>("button") ?? bar.current)?.focus())
  }
  const frozen = scenario("maintenance")
  const pane = useRef<HTMLElement>(null)
  const restored = usePlace(pane, "item", work.id)
  // Keeps whatever has the focus clear of the header, whose height depends on the title.
  useEffect(() => {
    const box = pane.current!
    const head = box.querySelector("header")!
    const watch = new ResizeObserver(() => {
      const covers = getComputedStyle(head).position === "sticky"
      box.style.scrollPaddingBottom = "16px"
      box.style.scrollPaddingTop = `${covers ? head.offsetHeight + 16 : 16}px`
    })
    watch.observe(head)
    return () => watch.disconnect()
  }, [])
  /** Brings the preview into view, and says whether that was needed. */
  const reveal = () => {
    const box = pane.current!.getBoundingClientRect()
    const line = bar.current!.getBoundingClientRect()
    const head = pane.current!.querySelector("header")!.getBoundingClientRect()
    const covered = Math.max(box.top, head.bottom)
    if (line.top >= covered + 80 && line.bottom <= box.bottom) return false
    bar.current!.parentElement!.scrollIntoView({ block: "start" })
    // On a low screen the bar matters more than the top of the picture.
    const below = bar.current!.getBoundingClientRect().bottom - box.bottom
    if (below > 0) pane.current!.scrollTop += below + 8
    return true
  }
  const land = () => {
    reveal()
    bar.current?.focus({ preventScroll: true })
  }
  const rest = () => bar.current
  // The address may ask for a version, which should then be in view from the start.
  useEffect(() => {
    if (version !== null && !restored.current) reveal()
    // Only when the item appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /** From the history, which may be far below the preview. The focus goes along then. */
  const pickInHistory = (next: Shown | null) => {
    // The bar has to have its new words before it can be measured.
    flushSync(() => setPicked(next))
    if (!reveal()) return null
    bar.current!.focus({ preventScroll: true })
    return bar.current
  }
  const [broken, setBroken] = useState(scenario("broken"))
  const [question, setQuestion] = useState<Question | null>(null)
  const latest: Shown = work.version ?? "draft"
  const shown = picked ?? latest
  const { history } = work
  /** Asked for by its number, also if that is the latest one: links then go on leading there. */
  const fixed = picked !== null && !(picked === "draft" && latest === "draft")
  const shared = work.visibility !== "Private"
  const name = (which: Shown) => (which === "draft" ? "Draft" : `v${which}`)
  const showing = history.find((v) => v.number === shown)
  const at = showing?.at ?? work.draft ?? NOW
  const title = titleOf(work, shown)

  /** What the server would answer after someone else published. */
  const refresh = () => {
    change(publishedElsewhere(work))
    setPicked(null)
  }

  const restore = (number: number) => {
    const old = history.find((v) => v.number === number)!
    setQuestion({
      title: `Restore v${number} of “${work.title}”?`,
      rest,
      refresh,
      then: land,
      thenLatest: land,
      body: (
        <>
          <p>
            v{number} ({inline(old.at)}) is published again as v{work.version! + 1}. The current v
            {work.version} stays in the history.
          </p>
          <p>
            Its summary and tags come back too
            {old.title === work.title ? "." : `, and the title goes back to “${old.title}”.`}
          </p>
          {shared && <p>This page is shared, so readers see the restored version right away.</p>}
        </>
      ),
      confirm: `Publish as v${work.version! + 1}`,
      busy: "Publishing…",
      done: () => {
        const next = work.version! + 1
        change({
          title: old.title,
          version: next,
          publishedAt: NOW,
          history: [{ ...old, number: next, at: NOW }, ...history],
        })
        setPicked(null)
        toast.success(`v${number} restored as v${work.version! + 1}`)
      },
    })
  }

  const share = (next: Visibility) => {
    if (next === work.visibility) return
    const older = history.slice(1)
    const wasPublic = work.visibility === "Public"
    setQuestion(
      next === "Private"
        ? {
            title: `Stop sharing “${work.title}”?`,
            rest,
            // Waits for nothing: a version nobody has seen is one more reason to stop.
            body: (
              <>
                <Facts work={work} />
                <p>The link, links to fixed versions and all embeds stop working right away.</p>
                <p>
                  {work.visibility === "Public"
                    ? "If you make it public again later, the same address works again."
                    : "If you share it by link again later, it gets a new link."}
                </p>
              </>
            ),
            confirm: "Stop sharing",
            busy: "Stopping…",
            danger: true,
            done: () => {
              // Sharing it by link again makes a new link.
              change({ visibility: next, key: (work.key ?? 0) + 1, linked: false })
              // There is no link any more that could stay with this version.
              if (picked === latest) setPicked(null)
              toast.success(`Private now: “${work.title}”`)
            },
          }
        : {
            title:
              next === "Public" ? `Make “${work.title}” public?` : `Share “${work.title}” by link?`,
            rest,
            refresh,
            thenLatest: land,
            body: (
              <>
                <p>
                  {next === "Public"
                    ? "Anyone can open it, and it appears in the public list."
                    : "Anyone with the link can open it. It isn’t in the public list."}{" "}
                  Readers see v{work.version} ({inline(work.publishedAt!)}), and every version you
                  publish later.
                </p>
                {work.visibility === "Link only" && (
                  <p>The link you already shared keeps working.</p>
                )}
                {wasPublic && (
                  <p>
                    The public address and its embeds stop working.
                    {work.linked &&
                      " The link you shared before you made it public keeps working. To end that too, stop sharing first."}
                  </p>
                )}
                {/* By link they were open already, but only to those who have it. */}
                {older.length > 0 && !wasPublic && (
                  <>
                    <p>
                      {next === "Public" ? "Anyone" : "They"} can also open{" "}
                      {older.length === 1
                        ? "this older version, by its own link."
                        : `these ${older.length} older versions, by their own links.`}{" "}
                      Check that nothing in there should stay private.
                    </p>
                    <ul
                      tabIndex={older.length > 4 ? 0 : undefined}
                      aria-label="Older versions"
                      className={cn(
                        "rounded-lg border px-3 py-1.5 text-[0.8125rem]",
                        // A few are shown in full, and scroll with the rest of the question.
                        older.length > 4 &&
                          "max-h-28 overflow-auto max-[26rem]:max-h-40 tight:max-h-none",
                      )}
                    >
                      {older.map((v) => (
                        <li
                          key={v.number}
                          className="flex gap-3 py-0.5 max-[26rem]:flex-wrap max-[26rem]:gap-x-2 max-[26rem]:gap-y-0"
                        >
                          <span className="fact w-6 shrink-0 text-foreground">v{v.number}</span>
                          {/* As in the history: only a title that is another one. */}
                          {v.title !== work.title && (
                            <span
                              className="min-w-0 flex-1 truncate max-[26rem]:order-first max-[26rem]:basis-full max-[26rem]:pt-1 max-[26rem]:whitespace-normal"
                              title={v.title}
                            >
                              {v.title}
                            </span>
                          )}
                          <span className="fact ml-auto shrink-0 max-[18rem]:shrink">
                            {moment(v.at)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            ),
            confirm: next === "Public" ? "Make public" : "Share by link",
            busy: "Sharing…",
            done: () => {
              change({
                visibility: next,
                linked: work.linked || next === "Link only" || work.visibility === "Link only",
              })
              toast.success(
                `${next === "Public" ? "Public" : "Shared by link"} now: “${work.title}”`,
                {
                  action: {
                    // The button at the top may be copying an older version.
                    label: !fixed ? "Copy link" : "Copy latest link",
                    onClick: () => {
                      // The message goes, and its button with it.
                      const place =
                        pane.current?.querySelector("[data-slot=select-trigger]") ??
                        document.querySelector("[data-item][aria-current], [data-heading], h1")
                      ;(place as HTMLElement | null)?.focus({ preventScroll: true })
                      copy(shareUrl({ ...work, visibility: next }), "Link")
                    },
                  },
                },
              )
            },
          },
    )
  }

  const askDelete = () =>
    setQuestion({
      title: `Delete “${work.title}”?`,
      rest,
      refresh,
      thenLatest: land,
      body: (
        <>
          <Facts work={work} />
          <p>
            {work.version
              ? `${
                  work.version === 1
                    ? "Its only version"
                    : work.version === 2
                      ? "Both versions"
                      : `All ${work.version} versions`
                }${work.draft ? " and the draft" : ""} will be deleted.`
              : "The draft will be deleted."}
            {shared && " Its link and embeds stop working right away."}
          </p>
          <p>
            You can’t undo this here. KeepStuff keeps the files for 30 days before it removes them.
            Backups may keep copies longer.
          </p>
        </>
      ),
      confirm: "Delete",
      busy: "Deleting…",
      danger: true,
      done: () => {
        remove()
        toast.success(`Deleted: “${work.title}”`)
      },
    })

  return (
    <article
      ref={pane}
      data-scroll
      className="@container h-full overflow-auto [scrollbar-width:thin]"
    >
      <header className="sticky [@media(height<32rem)]:static top-0 z-10 border-b bg-background px-4 two:px-6">
        <div className="mx-auto flex min-h-14 max-w-[46rem] @6xl:max-w-[60rem] flex-wrap items-center gap-x-2 gap-y-2 py-3 two:gap-x-4">
          {back}
          <h2
            tabIndex={-1}
            data-heading
            title={title}
            className="min-w-0 basis-full outline-none two:@min-[36rem]:flex-1 title break-words line-clamp-3 max-two:order-1 max-two:basis-full"
          >
            {title}
          </h2>
          {/* The width is that of the longest labels, so another version never wraps the title anew. */}
          <div
            className={cn(
              "flex max-w-full flex-wrap gap-2 max-two:shrink-0 two:@min-[36rem]:justify-end",
              shared ? "two:@min-[36rem]:min-w-[16.5rem]" : "two:@min-[36rem]:min-w-32",
            )}
          >
            {frozen || lost ? (
              <Button disabled>Open</Button>
            ) : (
              <ButtonLink mark to={{ page: "read", item: work.id, version: picked }}>
                <span>
                  Open
                  {fixed && <> {name(shown).toLowerCase()}</>}
                </span>
              </ButtonLink>
            )}
            {shared && shown !== "draft" && !lost && (
              <CopyButton
                key={shown}
                text={fixed ? versionUrl(work, shown) : shareUrl(work)}
                label={fixed ? `Copy v${shown} link` : "Copy link"}
                className={fixed ? "max-two:[&_svg]:hidden" : ""}
              />
            )}
            <DropdownMenu>
              <Hint label="More actions">
                <DropdownMenuTrigger
                  render={<Button variant="outline" size="icon" aria-label="More actions" />}
                >
                  <Ellipsis />
                </DropdownMenuTrigger>
              </Hint>
              <DropdownMenuContent align="end" className="w-56">
                {shared && (
                  <DropdownMenuItem onClick={() => copy(embedCode(work), "Embed code")}>
                    <Code />
                    Copy embed code for v{work.version}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => copy(work.id, "ID")}>
                  <Fingerprint />
                  Copy ID
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={frozen} onClick={askDelete}>
                  <Trash2 />
                  Delete…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[49rem] @6xl:max-w-[63rem] flex-col gap-6 p-4 two:p-6">
        <figure data-part="stage" className="overflow-hidden rounded-lg border">
          {lost ? (
            <div className="grid aspect-[8/5] w-full place-content-center justify-items-center gap-2 bg-side p-4 text-center text-muted-foreground">
              <FileX className="size-6" strokeWidth={1.5} />
              <p>
                {shown === "draft"
                  ? "There is no draft of this page."
                  : `This page has no v${shown}.`}
              </p>
            </div>
          ) : !work.image ? (
            <div className="grid aspect-[8/5] w-full place-content-center justify-items-center gap-2 bg-side p-4 text-center text-muted-foreground">
              <FileText className="size-6" strokeWidth={1.5} />
              <p>No preview yet</p>
            </div>
          ) : broken ? (
            <div className="grid aspect-[8/5] w-full place-content-center justify-items-center gap-3 bg-side p-4 text-center">
              <p className="text-muted-foreground">The preview couldn’t be loaded.</p>
              <Button
                variant="outline"
                onClick={() => {
                  setBroken(false)
                  bar.current?.focus()
                }}
              >
                <RotateCw />
                Try again
              </Button>
            </div>
          ) : (
            <Picture
              work={work}
              alt={`Preview of ${title}`}
              className="aspect-[8/5] w-full"
              onFail={() => setBroken(true)}
            />
          )}
          <figcaption
            ref={bar}
            tabIndex={-1}
            className={cn(
              // As high as with buttons, so nothing below moves when they come and go.
              "flex min-h-[calc(2.5rem+1px)] flex-wrap items-center gap-x-2 border-t max-two:min-h-[calc(3.25rem+1px)] pointer-coarse:min-h-[calc(3.25rem+1px)] px-3 py-1.5 text-[0.8125rem] outline-none focus-visible:rounded-b-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              shown === latest ? "bg-side text-muted-foreground" : "bg-accent",
            )}
          >
            <span role="status">
              <span className={cn("font-medium text-foreground", shown !== "draft" && "fact")}>
                {name(shown)}
              </span>
              <span className="fact">{" · "}</span>
              {/* The history below has the exact time, so a narrow bar can stay on one line. */}
              {lost && "Not available"}
              {shown === "draft" && !lost && <span className="@md:hidden">Only you</span>}
              <time
                hidden={lost}
                dateTime={at}
                title={exact(at)}
                className={cn("fact", shown === "draft" && "hidden @md:inline")}
              >
                <span className="hidden @md:inline">
                  {shown === "draft" ? "Saved" : "Published"} {inline(at)}
                </span>
                <span className="hidden @min-[22.5rem]:inline @md:hidden">{moment(at)}</span>
                <span className="@min-[22.5rem]:hidden">{day(at)}</span>
              </time>
              {shown === "draft" && !lost && (
                <span className="hidden @md:inline">
                  <span className="fact">{" · "}</span>Only you
                  <span className="hidden @min-[32rem]:inline"> can see this</span>
                </span>
              )}
            </span>
            <span className="-mr-2 ml-auto flex @md:gap-1 max-[14rem]:flex-wrap max-[14rem]:justify-end">
              {shown !== latest ? (
                <>
                  {shown !== "draft" && !lost && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={frozen}
                      onClick={() => restore(shown)}
                    >
                      Restore…
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" onClick={() => pickInBar(null)}>
                    Back to {name(latest)}
                  </Button>
                </>
              ) : fixed && shared ? (
                // Asked for by its number, so the buttons above lead to this version for good.
                <Button variant="ghost" size="sm" onClick={() => pickInBar(null)}>
                  Use main link
                </Button>
              ) : (
                work.version &&
                work.draft && (
                  <Button variant="ghost" size="sm" onClick={() => pickInBar("draft")}>
                    View draft
                  </Button>
                )
              )}
            </span>
          </figcaption>
        </figure>

        {(work.summary || work.tags.length > 0) && (
          <div className="flex flex-col gap-3">
            {work.summary && <p className="max-w-prose leading-6">{work.summary}</p>}
            {work.tags.length > 0 && (
              <ul aria-label="Tags" className="flex flex-wrap gap-1.5">
                {work.tags.map((tag) => (
                  <li key={tag} className="max-w-full">
                    <Badge
                      variant="secondary"
                      className="block max-w-full truncate rounded-md font-normal"
                    >
                      {tag}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="grid gap-x-10 gap-y-7 border-t pt-6 @2xl:grid-cols-2">
          <section className="min-w-0">
            <h3 className="mb-2.5 font-medium">Who can view</h3>
            <Select
              value={work.visibility}
              onValueChange={(next) => next && share(next as Visibility)}
              disabled={!work.version}
            >
              <SelectTrigger aria-label="Who can view" className="w-full">
                <SelectValue>
                  {(value: Visibility) => {
                    const { icon: Icon } = VISIBILITY[value]
                    return (
                      <>
                        <Icon className="text-muted-foreground" />
                        {value}
                      </>
                    )
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} className="min-w-72">
                {Object.entries(VISIBILITY).map(([value, { icon: Icon, note }]) => (
                  <SelectItem
                    key={value}
                    value={value}
                    disabled={frozen && value !== "Private"}
                    className="py-1.5"
                  >
                    <span className="flex gap-2">
                      <Icon className="mt-0.5 text-muted-foreground" />
                      <span className="flex flex-col">
                        {value}
                        <span className="text-[0.8125rem] text-muted-foreground">{note}</span>
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="mt-2 text-[0.8125rem] text-muted-foreground">
              {frozen
                ? "During maintenance you can only stop sharing. Opening, restoring and deleting wait too."
                : work.version
                  ? `${VISIBILITY[work.visibility].note}${shared ? " The main link always shows the latest version." : ""}`
                  : "You can share it once it is published. Ask your agent to publish this draft."}
            </p>
          </section>
          <History work={work} shown={shown} pick={pickInHistory} restore={restore} />
        </div>
      </div>
      <Confirm question={question} close={() => setQuestion(null)} />
    </article>
  )
}

/** What the question is about, to compare with what was meant. */
function Facts({ work }: { work: Work }) {
  return (
    <div className="flex flex-col rounded-lg border px-3 py-2 text-[0.8125rem] text-foreground">
      <span>
        {work.visibility}
        {work.version && (
          <>
            <span className="fact">
              {" · "}v{work.version} · Published {inline(work.publishedAt!)}
            </span>
          </>
        )}
      </span>
      {work.draft && (
        <span>
          Draft<span className="fact"> · Saved {inline(work.draft)}</span>
        </span>
      )}
      <span className="fact text-muted-foreground">{work.id}</span>
    </div>
  )
}

/** Whose history was opened up, to find it that way after a visit to another page. */
let opened = ""

type HistoryProps = {
  work: Work
  shown: Shown
  /** Gives back where the focus went, if not where it was. */
  pick: (which: Shown) => HTMLElement | null
  restore: (number: number) => void
}

function History({ work, shown, pick, restore }: HistoryProps) {
  const [all, setAll] = useState(opened === work.id)
  const target = useRef<HTMLElement>(null)
  const asking = useRef(false)
  const list = useRef<HTMLOListElement>(null)
  const { history } = work
  const hidden = history.length > FEW + 1 && !all
  const picked = history.findIndex((v) => v.number === shown)
  const rows = hidden && picked < FEW ? history.slice(0, FEW) : history
  const shared = work.visibility !== "Private"
  return (
    <section className="min-w-0">
      <h3 className="mb-1.5 font-medium">Versions</h3>
      <ol ref={list} className="-mx-2 flex flex-col">
        {work.draft && (
          <Row active={shown === "draft"} pick={() => pick("draft")} at={work.draft}>
            <span className="font-medium text-brand">Draft</span>
          </Row>
        )}
        {rows.map(({ number, at, title }) => (
          <Row
            key={number}
            active={shown === number}
            pick={() => pick(number)}
            at={at}
            menu={
              (shared || number !== work.version) && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground"
                        aria-label={`Actions for v${number}`}
                      />
                    }
                  >
                    <Ellipsis />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-48"
                    finalFocus={() => {
                      const away = asking.current || !!target.current
                      asking.current = false
                      target.current = null
                      return !away
                    }}
                  >
                    <DropdownMenuItem
                      onClick={() => {
                        target.current = pick(number)
                        const to = target.current
                        setTimeout(() => to?.focus({ preventScroll: true }))
                      }}
                    >
                      <Eye />
                      Preview
                    </DropdownMenuItem>
                    {shared && (
                      <DropdownMenuItem
                        onClick={() => copy(versionUrl(work, number), `Link to v${number}`)}
                      >
                        <Link2 />
                        Copy v{number} link
                      </DropdownMenuItem>
                    )}
                    {number !== work.version && (
                      <DropdownMenuItem
                        disabled={scenario("maintenance")}
                        onClick={() => {
                          asking.current = true
                          restore(number)
                        }}
                      >
                        <RotateCcw />
                        Restore…
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )
            }
          >
            <span className="fact shrink-0 font-medium whitespace-nowrap">v{number}</span>
            {title !== work.title && (
              <span
                className="min-w-0 truncate text-[0.8125rem] text-muted-foreground"
                title={title}
              >
                {title}
              </span>
            )}
            {number === work.version && (
              <Badge
                variant="outline"
                className="shrink-0 rounded-md border-foreground/15 font-normal text-muted-foreground"
              >
                Current
              </Badge>
            )}
          </Row>
        ))}
      </ol>
      {rows.length < history.length && (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-[calc(0.625rem+1px)] text-muted-foreground"
          onClick={() => {
            const next = list.current!.children.length
            setAll(true)
            opened = work.id
            setTimeout(() => list.current?.children[next]?.querySelector("button")?.focus())
          }}
        >
          Show {history.length - rows.length} older versions
        </Button>
      )}
    </section>
  )
}

type RowProps = {
  active: boolean
  pick: () => void
  at: string
  menu?: ReactNode
  children: ReactNode
}

function Row({ active, pick, at, menu, children }: RowProps) {
  return (
    <li
      className={cn(
        "flex items-center rounded-md pr-1 hover:bg-hover",
        active && "bg-accent hover:bg-accent",
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        onClick={pick}
        className="flex min-h-9 min-w-0 flex-1 max-two:min-h-10 pointer-coarse:min-h-10 items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 flex-1 items-baseline gap-2 max-[14rem]:flex-wrap">
          {children}
          <time
            dateTime={at}
            title={exact(at)}
            className="fact ml-auto shrink-0 text-muted-foreground"
          >
            {moment(at)}
          </time>
        </span>
      </button>
      <span className="grid w-8 place-items-center max-two:w-10">{menu}</span>
    </li>
  )
}
