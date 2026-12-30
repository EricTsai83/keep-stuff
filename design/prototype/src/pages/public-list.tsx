import { Globe, SearchX } from "lucide-react"
import { cn } from "cn"
import { useLayoutEffect, useRef } from "react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ButtonLink } from "../parts/button-link"
import { matches, moment, type Work } from "../data"
import { Logo, ThemeButton } from "../parts/header"
import { Excerpt, Marked, Picture, SearchField, useCut, within } from "../parts/work"
import { land, usePlace } from "../parts/place"
import { linkTo, scenario } from "../route"
import { Line, Message, Unreachable } from "./library"

/** What visitors see. Only the owner's own browser shows the way back to the library. */
type Props = { works: Work[]; query: string; setQuery: (query: string) => void }

/** A few lines of a text, and one more with the words that were looked for if those are further on. */
function Clamped({ text, query }: { text: string; query: string }) {
  const self = useRef<HTMLSpanElement>(null)
  const cut = useCut(() => self.current, text, query)
  return (
    <>
      <span ref={self} className={cn("break-words", cut.length ? "line-clamp-2" : "line-clamp-3")}>
        <Marked text={text} query={query} />
      </span>
      {cut.length > 0 && (
        <span className="flex">
          <Excerpt text={text} words={cut} query={query} />
        </span>
      )}
    </>
  )
}

/** The tags that were looked for come first. */
function Tags({ tags, query }: { tags: string[]; query: string }) {
  const hits = tags.filter((tag) => within(tag, query).length > 0)
  if (hits.length === 0) return <span className="truncate">{tags.join(", ")}</span>
  const text = [...hits, ...tags.filter((tag) => !hits.includes(tag))].join(", ")
  return <Excerpt text={text} words={within(text, query)} query={query} />
}

/** The page the reader opened, to go on from there. */
let opened: string | null = null

export function PublicList({ works, query, setQuery }: Props) {
  const pane = useRef<HTMLDivElement>(null)
  usePlace(pane, "public")
  useLayoutEffect(() => {
    if (!opened) return
    land(pane.current!.querySelector<HTMLElement>(`[data-id="${opened}"]`))
    opened = null
  }, [])
  const text = query.trim()
  const shared = works
    .filter((work) => work.visibility === "Public")
    .sort((a, b) => b.publishedAt!.localeCompare(a.publishedAt!))
  const found = shared.filter((work) => matches(work, text, true))
  const loading = scenario("loading")
  const offline = scenario("offline")
  return (
    <div ref={pane} data-scroll className="fixed inset-0 scroll-p-4 overflow-auto bg-background">
      <header className="mx-auto flex min-h-16 max-w-6xl flex-wrap items-center gap-2 px-5 two:px-8">
        <Logo />
        <div className="ml-auto flex items-center gap-2">
          <ButtonLink
            variant="ghost"

            to={{ page: "library" }}
            className="text-muted-foreground"
          >
            Manage
          </ButtonLink>
          <ThemeButton />
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 pt-8 pb-20 two:px-8 two:pt-12">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
          <div>
            <h1 className="title-page">Public list</h1>
            {!offline && shared.length > 0 && (
              <p className="mt-1.5 text-muted-foreground">Pages worth keeping, made with AI.</p>
            )}
          </div>
          {!offline && shared.length > 0 && (
            <SearchField
              label="Search the public list"
              value={query}
              onChange={setQuery}
              className="two:w-72"
            />
          )}
        </div>
        <p role="status" className="sr-only">
          {loading || offline ? "" : `${found.length} ${found.length === 1 ? "page" : "pages"}`}
        </p>
        {offline ? (
          <Unreachable />
        ) : loading ? (
          <div
            role="status"
            aria-label="Loading"
            className="mt-8 grid gap-x-6 gap-y-9 two:grid-cols-2 lg:grid-cols-3"
          >
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i}>
                <Skeleton className="aspect-[8/5] w-full rounded-lg" />
                <span className="mt-3 block py-0.5">
                  <Line className="w-3/5" />
                </span>
                <span className="mt-0.5 block">
                  <Line className="w-4/5" />
                  {/* The first summary is long enough for a second line. */}
                  {i === 0 && (
                    <span className="min-[26rem]:max-two:hidden">
                      <Line className="w-2/5" />
                    </span>
                  )}
                </span>
                <span className="mt-2 block">
                  <Line small className="w-1/2" />
                </span>
              </div>
            ))}
          </div>
        ) : found.length > 0 ? (
          <ul className="mt-8 grid gap-x-6 gap-y-9 two:grid-cols-2 lg:grid-cols-3">
            {found.map((work) => (
              <li key={work.id} className="min-w-0" onClickCapture={() => (opened = work.id)}>
                <a
                  {...linkTo({ page: "read", item: work.id })}
                  data-id={work.id}
                  className="group flex w-full flex-col rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background"
                >
                  <Picture
                    work={work}
                    className="aspect-[8/5] w-full rounded-lg border transition-colors group-hover:border-ring"
                  />
                  <h2 className="mt-3 leading-6 font-medium group-hover:text-brand">
                    <Clamped text={work.title} query={text} />
                  </h2>
                  <p className="mt-0.5 text-muted-foreground">
                    <Clamped text={work.summary} query={text} />
                  </p>
                  <p className="mt-2 flex text-[0.8125rem] text-muted-foreground max-[18rem]:flex-wrap min-[18rem]:whitespace-pre">
                    <span className="fact shrink-0 max-[18rem]:shrink">
                      v{work.version} · {moment(work.publishedAt!)}
                      {work.tags.length > 0 && " · "}
                    </span>
                    <Tags tags={work.tags} query={text} />
                  </p>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <Message
            icon={text ? <SearchX /> : <Globe />}
            title={text ? `Nothing found for “${text}”` : "Nothing here yet"}
            text={text ? "Try other words." : "Pages appear here once they are made public."}
          >
            {text && (
              <Button
                variant="outline"
                onClick={() => {
                  setQuery("")
                  pane.current?.querySelector<HTMLElement>("[type=search]")?.focus()
                }}
              >
                Show all pages
              </Button>
            )}
          </Message>
        )}
      </main>
    </div>
  )
}
