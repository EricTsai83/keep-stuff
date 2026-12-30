import {
  ChevronDown,
  ChevronLeft,
  LayoutGrid,
  List,
  RotateCw,
  SearchX,
  WifiOff,
} from "lucide-react"
import { cn } from "cn"
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { Change, Look } from "../App"
import { day, draftIsNewer, matches, moment, touched, VISIBILITY, type Work } from "../data"
import { Hint } from "../parts/hint"
import { Header, SystemNotice } from "../parts/header"
import { Marked, Picture, Reason, SearchField, State } from "../parts/work"
import { land, scrollerOf, usePlace } from "../parts/place"
import { NARROW } from "../parts/screen"
import { closeItem, go, scenario, useRoute } from "../route"
import { FirstSteps } from "./first-steps"
import { ItemPanel } from "./item-panel"

const FILTERS: Record<string, (work: Work) => boolean> = {
  "All items": () => true,
  Drafts: (work) => !!work.draft,
  ...Object.fromEntries(
    Object.keys(VISIBILITY).map((name) => [name, (work: Work) => work.visibility === name]),
  ),
}
const ORDERS: Record<string, (a: Work, b: Work) => number> = {
  "Last updated": (a, b) => touched(b).localeCompare(touched(a)),
  Title: (a, b) => a.title.localeCompare(b.title),
}

/** From its top, where an item is higher than all the room there is. */
function focusItem(item: HTMLElement) {
  item.focus()
  if (item.offsetHeight > (scrollerOf(item)?.clientHeight ?? innerHeight))
    item.scrollIntoView({ block: "start" })
}

/** Which other page was shown since. */
let left: string | null = null
/** The reader was opened from the list, not with the button. */
let fromRow = false

type Props = {
  works: Work[]
  change: Change
  look: Look
  setLook: (look: Look) => void
  /** The first of the first steps is done. */
  hasToken: boolean
}

export function Library({ works, change, look, setLook, hasToken }: Props) {
  const { item, view, detail, version } = useRoute()
  const { query, filter, order } = look
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const focus = (event: globalThis.KeyboardEvent) => {
      const { target } = event
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      if (
        target instanceof HTMLInputElement ||
        document.querySelector(
          // Not one that is only fading out.
          "[role$=dialog]:not([data-closed]),[role=menu]:not([data-closed]),[role=listbox]:not([data-closed])",
        )
      )
        return
      event.preventDefault()
      search.current?.focus()
      search.current?.select()
    }
    addEventListener("keydown", focus)
    return () => removeEventListener("keydown", focus)
  }, [])

  // One of the three scrolls, depending on how much room there is.
  usePlace(list, "list")
  const side = useRef<HTMLElement>(null)
  usePlace(side, "side")
  const shell = useRef<HTMLDivElement>(null)
  usePlace(shell, "shell")
  const text = query.trim()
  const found = works
    .filter((work) => FILTERS[filter](work) && matches(work, text))
    .sort(ORDERS[order])
  // Stays open when it no longer fits the list, so nobody acts on another item by mistake.
  const selected = item ? works.find((work) => work.id === item) : found[0]
  const listed = selected && found.includes(selected)
  /** Which item was seen in the list as it is now. */
  const seenHere = useRef<string | null>(null)
  useEffect(() => {
    seenHere.current = null
  }, [filter, text])
  useEffect(() => {
    if (listed) seenHere.current = selected.id
  })
  // Somebody picked an item while there was room for both. It is what they look at when there is
  // not any more, as after turning a phone upright.
  const chosen = useRef(false)
  useEffect(() => {
    const turned = () => {
      if (NARROW.matches && chosen.current && !detail) go({ detail: true })
      chosen.current = false
    }
    NARROW.addEventListener("change", turned)
    return () => NARROW.removeEventListener("change", turned)
  }, [detail])
  const pin = () => {
    if (!NARROW.matches) chosen.current = true
    if (!item && selected) go({ item: selected.id, detail }, "replace")
  }
  /** Found by the words, but hidden by the filter. */
  const elsewhere = works.filter((work) => matches(work, text)).length - found.length
  const narrowed = text !== "" || filter !== "All items"
  const focusSelected = useCallback(
    () =>
      setTimeout(() =>
        (
          list.current?.querySelector<HTMLElement>("[aria-current]") ??
          search.current ??
          document.querySelector<HTMLElement>("[data-heading]")
        )?.focus(),
      ),
    [],
  )

  // Coming back from another page: go on where it was left.
  useEffect(() => {
    const row = fromRow
    fromRow = false
    if (left && left !== "read" && NARROW.matches && !detail) {
      // Nothing is marked there, so the list stays as it was, and the focus goes to the way there.
      document
        .querySelector<HTMLElement>(`[data-part=header] nav a[href*="page=${left}"]`)
        ?.focus({ preventScroll: true })
    } else if (left) {
      // Another item may be meant now, or the list has another order.
      land(list.current?.querySelector<HTMLElement>("[aria-current]"), false)
      if (document.activeElement === document.body)
        land(
          document.querySelector<HTMLElement>(
            left === "read" && !row
              ? "[data-open]"
              : detail && NARROW.matches
                ? "[data-heading]"
                : "[data-item][aria-current]",
          ),
        )
    }
    return () => {
      left = new URLSearchParams(location.hash.slice(1)).get("page")
    }
    // Only when this page appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // On a narrow screen one of the two covers the other, so the focus has to follow.
  const covered = useRef(detail)
  useEffect(() => {
    if (covered.current === detail) return
    covered.current = detail
    if (!NARROW.matches) return
    if (detail) return document.querySelector<HTMLElement>("[data-heading]")?.focus()
    if (!selected || listed) return void focusSelected()
    // It no longer fits the filter, which happened out of sight. The search would open a keyboard.
    setGone(
      `“${selected.title}” ${seenHere.current === selected.id ? "is no longer" : "isn’t"} in this list.`,
    )
    const near = found.find((work) => ORDERS[order](selected, work) <= 0) ?? found.at(-1)
    list.current?.querySelector<HTMLElement>(near ? `[data-item="${near.id}"]` : "button")?.focus()
    // The list as it is at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, focusSelected])
  /** Said until something else is looked for or opened. */
  const [gone, setGone] = useState("")
  useEffect(() => setGone(""), [filter, text, item])

  // Whatever rearranges the list, the open item stays in view.
  const arranged = [item, view, order, filter, text === ""].join()
  const seen = useRef(left ? arranged : "")
  useEffect(() => {
    if (seen.current === arranged) return
    seen.current = ""
    // Nothing is marked as open where the item covers the list, and the tools may scroll with it.
    if (!list.current || NARROW.matches) return
    if (getComputedStyle(list.current).overflowY === "visible") return
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" })
  }, [arranged])

  const read = (work: Work) => {
    if (scenario("maintenance")) return
    fromRow = true
    // The same as the button next to it, unless another item is meant.
    go({ page: "read", item: work.id, version: work === selected ? version : null })
  }

  const move = (event: KeyboardEvent) => {
    // Alt with an arrow is the browser's "back" on some systems.
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const items = [...list.current!.querySelectorAll<HTMLElement>("[data-item]")]
    const at = items.indexOf(event.target as HTMLElement)
    if (at < 0) return
    const columns = items.filter((other) => other.offsetTop === items[0].offsetTop).length
    const next = {
      ArrowDown: at + columns,
      ArrowUp: at - columns,
      ArrowRight: view === "grid" ? at + 1 : -1,
      ArrowLeft: view === "grid" ? at - 1 : -1,
      Home: 0,
      End: items.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    // Below may be a row that doesn't reach this far.
    const rowOf = (index: number) => Math.floor(index / columns)
    const short = event.key === "ArrowDown" && rowOf(at) < rowOf(items.length - 1)
    const to = items[next] ?? (short ? items.at(-1) : null)
    if (!to) return
    focusItem(to)
    chosen.current = !NARROW.matches
    go({ item: to.dataset.item, detail }, "replace")
  }

  if (works.length === 0)
    return (
      <Shell>
        <main
          data-scroll
          className="min-h-0 flex-1 overflow-auto small:flex-none small:overflow-visible"
        >
          <FirstSteps hasToken={hasToken} />
        </main>
      </Shell>
    )

  if (scenario("offline"))
    return (
      <Shell>
        <main className="grid min-h-0 flex-1 place-items-center overflow-auto pb-24 [@media(height<32rem)]:pb-4 small:flex-none small:overflow-visible">
          <Unreachable />
        </main>
      </Shell>
    )

  const loading = scenario("loading")
  return (
    <Shell hideHeader={detail} self={shell}>
      <main
        className={cn(
          "grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)]",
          !detail && "small:flex-none small:grid-rows-[auto]",
          view === "list"
            ? "two:grid-cols-[clamp(18rem,34%,27rem)_minmax(0,1fr)]"
            : "two:grid-cols-[minmax(0,1fr)_clamp(20rem,30%,25rem)]",
        )}
      >
        <h1 className="sr-only">Library</h1>
        <section
          ref={side}
          data-scroll
          aria-label="Items"
          data-part="side"
          className={cn(
            // With text twice as large, the tools would leave no room for the list if they stayed.
            "@container flex min-h-0 flex-col bg-side tight:overflow-auto small:overflow-visible",
            detail && "max-two:hidden",
          )}
        >
          <div className="flex shrink-0 flex-wrap items-center gap-x-2 px-4 pt-3 pb-1.5 @3xl:pb-3">
            <SearchField
              input={search}
              label="Search your library"
              value={query}
              onChange={(next) => setLook({ ...look, query: next })}
              onLeave={() => {
                const first = list.current?.querySelector<HTMLElement>("[data-item]")
                if (!first) return
                focusItem(first)
                go({ item: first.dataset.item }, "replace")
              }}
              className="w-0 flex-1 max-[18rem]:basis-full @3xl:max-w-72"
            />
            <ToggleGroup
              aria-label="Layout"
              variant="outline"
              spacing={0}
              className="bg-background max-[18rem]:mt-2"
              value={[view]}
              onValueChange={([next]) => next && go({ view: next as "list" | "grid" }, "replace")}
            >
              <Hint label="List">
                <ToggleGroupItem value="list" tabIndex={view === "list" ? 0 : -1} aria-label="List">
                  <List />
                </ToggleGroupItem>
              </Hint>
              <Hint label="Thumbnails">
                <ToggleGroupItem
                  value="grid"
                  tabIndex={view === "grid" ? 0 : -1}
                  aria-label="Thumbnails"
                >
                  <LayoutGrid />
                </ToggleGroupItem>
              </Hint>
            </ToggleGroup>
            <div className="-mx-2.5 mt-1.5 flex basis-[calc(100%+1.25rem)] flex-wrap items-center @3xl:mx-0 @3xl:mt-0 @3xl:flex-1 @3xl:basis-0">
              <Choice
                label="Show"
                value={filter}
                on={filter !== "All items"}
                onChange={(next) => setLook({ ...look, filter: next })}
                align="start"
              >
                {Object.entries(FILTERS).map(([name, fits]) => (
                  <DropdownMenuRadioItem key={name} value={name} closeOnClick>
                    {name}
                    <span className="ml-auto text-muted-foreground tabular-nums">
                      {works.filter((work) => fits(work) && matches(work, text)).length}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </Choice>
              <Choice
                label="Sort by"
                value={order}
                onChange={(next) => setLook({ ...look, order: next })}
                align="start"
              >
                {Object.keys(ORDERS).map((name) => (
                  <DropdownMenuRadioItem key={name} value={name} closeOnClick>
                    {name}
                  </DropdownMenuRadioItem>
                ))}
              </Choice>
              <span
                role="status"
                className="ml-auto shrink-0 px-2.5 text-[0.8125rem] whitespace-nowrap text-muted-foreground tabular-nums"
              >
                {!loading && (narrowed ? `${found.length} of ${works.length}` : works.length)}
                <span className="sr-only"> items</span>
              </span>
            </div>
          </div>
          <div
            ref={list}
            data-scroll
            onKeyDown={move}
            className="min-h-0 flex-1 scroll-py-1 overflow-auto px-2 pt-1 pb-3 tight:flex-none tight:overflow-visible [scrollbar-width:thin]"
          >
            {selected && !listed && !loading && (
              <p className="px-2 pb-2 text-[0.8125rem] text-muted-foreground max-two:hidden">
                The open item isn’t in this list.
              </p>
            )}
            {gone && (
              <p
                role="status"
                className="px-2 pb-2 text-[0.8125rem] text-muted-foreground two:hidden"
              >
                {gone}
              </p>
            )}
            {loading ? (
              <Placeholders view={view} />
            ) : found.length === 0 ? (
              <Message
                icon={<SearchX />}
                title={
                  !text
                    ? `Nothing in “${filter}”`
                    : filter === "All items"
                      ? `Nothing found for “${text}”`
                      : `Nothing found for “${text}” in “${filter}”`
                }
                text={
                  !text
                    ? "Other items are in your library."
                    : elsewhere === 0
                      ? "Titles, summaries, tags and IDs of all items were searched."
                      : elsewhere === 1
                        ? "One item outside this filter matches."
                        : `${elsewhere} items outside this filter match.`
                }
              >
                <Button
                  data-way-out
                  variant="outline"
                  onClick={() => {
                    setLook({ ...look, query: elsewhere ? query : "", filter: "All items" })
                    search.current?.focus()
                  }}
                >
                  {text && elsewhere ? "Search all items" : "Show all items"}
                </Button>
              </Message>
            ) : (
              <ul
                className={cn(
                  view === "grid"
                    ? "grid grid-cols-2 gap-1 max-[14rem]:grid-cols-1 @3xl:grid-cols-3 @6xl:grid-cols-4"
                    : "flex flex-col gap-0.5",
                )}
              >
                {found.map((work, i) => (
                  <li key={work.id} className="@container min-w-0">
                    <button
                      type="button"
                      data-item={work.id}
                      aria-current={work === selected || undefined}
                      tabIndex={work === selected || (!listed && i === 0) ? 0 : -1}
                      onClick={() => {
                        // On a narrow screen the item covers the list, so "back" has to return here.
                        const covers = NARROW.matches
                        chosen.current = !covers
                        // After turning a phone on its side, the item is still what was opened.
                        go({ item: work.id, detail: covers || detail }, covers ? "push" : "replace")
                      }}
                      onDoubleClick={() => read(work)}
                      onKeyDown={(event) => {
                        // On a wide screen it is shown already, so the next step is to open it.
                        if (event.key !== "Enter" || work !== selected || NARROW.matches) return
                        event.preventDefault()
                        read(work)
                      }}
                      className={cn(
                        "group w-full rounded-lg text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring two:aria-[current]:bg-accent",
                        view === "grid"
                          ? "flex h-full flex-col gap-2 p-2"
                          : "flex items-center gap-3 p-2",
                      )}
                    >
                      {view === "grid" ? (
                        <Picture
                          work={work}
                          className="aspect-[8/5] w-full rounded-md border flat:aspect-[3/1] two:group-aria-[current]:outline-2 two:group-aria-[current]:outline-foreground"
                        />
                      ) : (
                        <Picture
                          work={work}
                          className="h-10 w-16 shrink-0 rounded-sm border max-[14rem]:hidden"
                        />
                      )}
                      <span
                        className={cn(
                          "flex min-w-0 flex-1 flex-col self-start",
                          view === "grid" && "w-full gap-0.5 px-0.5",
                        )}
                      >
                        <span
                          title={work.title}
                          className={cn(
                            "leading-5 font-medium",
                            view === "grid" ? "line-clamp-2 break-words" : "truncate",
                          )}
                        >
                          <Marked text={work.title} query={text} />
                        </span>
                        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                          <State work={work} narrow={view === "list"} query={text} />
                          {/* "Draft" in front of a date says when it was saved, otherwise it follows. */}
                          <span
                            title={`${draftIsNewer(work) ? "Draft saved" : "Published"} ${moment(touched(work))}`}
                            className={cn(
                              "fact shrink-0 text-muted-foreground max-[14rem]:shrink",
                              view === "list" && "ml-auto",
                            )}
                          >
                            {draftIsNewer(work) && (
                              <>
                                <span className="font-sans text-[0.8125rem] leading-none font-medium tracking-normal text-brand">
                                  <Marked text="Draft" query={text} />
                                </span>{" "}
                              </>
                            )}
                            {day(touched(work))}
                            {work.draft && !draftIsNewer(work) && (
                              <>
                                {" · "}
                                <span className="font-sans text-[0.8125rem] leading-none font-medium tracking-normal text-brand">
                                  <Marked text="Draft" query={text} />
                                </span>
                              </>
                            )}
                          </span>
                        </span>
                        {text && <Reason work={work} query={text} />}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section
          aria-label="Selected item"
          data-part="panel"
          // From the first touch on, this page is meant, whatever the list shows next.
          onFocusCapture={pin}
          onClickCapture={pin}
          className={cn("min-h-0 min-w-0 two:border-l", !detail && "max-two:hidden")}
        >
          {loading ? (
            <PanelPlaceholder />
          ) : !selected ? (
            <div className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center text-muted-foreground">
              {item && <p>This item doesn’t exist. It may have been deleted.</p>}
              <Button variant="outline" className="two:hidden" onClick={() => closeItem()}>
                <ChevronLeft />
                Library
              </Button>
            </div>
          ) : (
            <ItemPanel
              key={selected.id}
              work={selected}
              change={(next) => change(selected.id, next)}
              remove={() => {
                const at = found.indexOf(selected)
                const next = found[at + 1] ?? found[at - 1]
                change(selected.id, null)
                closeItem(next?.id ?? null)
                focusSelected()
              }}
              back={
                <div className="min-w-10 flex-1 two:hidden">
                  <Button variant="ghost" className="-ml-2 max-w-full" onClick={() => closeItem()}>
                    {/* Where there is no room for the word, it goes to a second line, which is cut off. */}
                    <span className="flex h-5 min-w-4 flex-wrap items-center gap-x-1.5 overflow-hidden leading-5">
                      <ChevronLeft />
                      <span>Library</span>
                    </span>
                  </Button>
                </div>
              }
            />
          )}
        </section>
      </main>
    </Shell>
  )
}

type ShellProps = {
  children: ReactNode
  /** Something covers the page on a narrow screen, and scrolls on its own. */
  hideHeader?: boolean
  self?: RefObject<HTMLDivElement | null>
}

export function Shell({ children, hideHeader, self }: ShellProps) {
  return (
    <div
      ref={self}
      data-scroll
      className={cn(
        "fixed inset-0 flex flex-col bg-side",
        !hideHeader && "small:overflow-auto small:*:shrink-0",
      )}
    >
      <div className={hideHeader ? "contents max-two:hidden" : "contents"}>
        <Header />
      </div>
      <SystemNotice along={!hideHeader} />
      {children}
    </div>
  )
}

type ChoiceProps = {
  label: string
  value: string
  /** Something is left out because of it. */
  on?: boolean
  onChange: (value: string) => void
  align: "start" | "end"
  children: ReactNode
}

function Choice({ label, value, on, onChange, align, children }: ChoiceProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            aria-label={`${label}: ${value}`}
            className={cn(
              "text-[0.8125rem]",
              on ? "font-medium" : "font-normal text-muted-foreground",
            )}
          />
        }
      >
        {value}
        <ChevronDown />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-44">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {children}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type MessageProps = { icon: ReactNode; title: string; text: string; children?: ReactNode }

export function Message({ icon, title, text, children }: MessageProps) {
  return (
    <Empty className="py-14 [@media(height<32rem)]:gap-2 [@media(height<32rem)]:py-2">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="[@media(height<32rem)]:hidden">
          {icon}
        </EmptyMedia>
        <EmptyTitle className="break-anywhere">{title}</EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  )
}

/** No answer from the server, so nothing is claimed about what is there. */
export function Unreachable() {
  return (
    <Message
      icon={<WifiOff />}
      title="KeepStuff can’t be reached"
      text="Check your connection, then try again."
    >
      <Button variant="outline" onClick={() => location.reload()}>
        <RotateCw />
        Try again
      </Button>
    </Message>
  )
}

/** As high as a line of text, with a bar that is not. */
export function Line({ className, small }: { className: string; small?: boolean }) {
  return (
    <span className={cn("flex items-center", small ? "h-[1.1875rem]" : "h-5")}>
      <Skeleton className={cn(small ? "h-3" : "h-3.5", className)} />
    </span>
  )
}

/** Takes the same room as what comes, so that nothing jumps when it is there. */
function Placeholders({ view }: { view: "list" | "grid" }) {
  return (
    <div role="status" aria-label="Loading">
      <div
        className={
          view === "grid"
            ? "grid grid-cols-2 gap-1 max-[14rem]:grid-cols-1 @3xl:grid-cols-3 @6xl:grid-cols-4"
            : "flex flex-col gap-0.5"
        }
      >
        {Array.from({ length: 8 }, (_, i) =>
          view === "grid" ? (
            <div key={i} className="flex flex-col gap-2 p-2">
              <Skeleton className="aspect-[8/5] w-full rounded-md flat:aspect-[3/1]" />
              <div className="flex flex-col gap-0.5 px-0.5">
                <span>
                  <Line className="w-3/4" />
                  {/* In narrow columns most titles need a second line. */}
                  <span className="@lg:hidden">
                    <Line className="w-2/5" />
                  </span>
                </span>
                <span>
                  <Line small className="w-1/2" />
                  {/* The newest is often a draft, which has more to say. */}
                  {i === 0 && (
                    <span className="@lg:hidden">
                      <Line small className="w-2/5" />
                    </span>
                  )}
                </span>
              </div>
            </div>
          ) : (
            <div key={i} className="flex items-center gap-3 p-2">
              <Skeleton className="h-10 w-16 rounded-sm" />
              <div className="flex flex-1 flex-col">
                <Line className="w-3/5" />
                <Line small className="w-2/5" />
              </div>
            </div>
          ),
        )}
      </div>
    </div>
  )
}

function PanelPlaceholder() {
  return (
    <div className="@container h-full overflow-hidden">
      <div className="border-b px-4 two:px-6">
        <div className="mx-auto flex min-h-14 max-w-[46rem] flex-wrap items-center gap-x-4 gap-y-2 py-3 @6xl:max-w-[60rem]">
          <span className="flex h-7 basis-full items-center @min-[36rem]:flex-1">
            <Skeleton className="h-4 w-48 max-w-full" />
          </span>
          <Skeleton className="h-8 w-44 max-w-full max-two:h-10 pointer-coarse:h-10" />
        </div>
      </div>
      <div className="mx-auto flex max-w-[49rem] flex-col gap-6 p-4 two:p-6 @6xl:max-w-[63rem]">
        <div className="overflow-hidden rounded-lg border">
          <Skeleton className="aspect-[8/5] w-full rounded-none" />
          <div className="flex min-h-[calc(2.5rem+1px)] items-center border-t px-3 max-two:min-h-[calc(3.25rem+1px)] pointer-coarse:min-h-[calc(3.25rem+1px)]">
            <Skeleton className="h-3 w-40" />
          </div>
        </div>
        <Skeleton className="h-4 w-3/5" />
      </div>
    </div>
  )
}
