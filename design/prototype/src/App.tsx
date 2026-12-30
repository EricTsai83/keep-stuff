import { useEffect, useRef, useState } from "react"

import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { available, titleOf, tokens as sampleTokens, works as samples, type Work } from "./data"
import { useClearFocus } from "./parts/clear"
import { usePageKeys } from "./parts/page-keys"
import { CopyByHand } from "./parts/copy"
import { landWhereLeft } from "./parts/place"
import { NARROW } from "./parts/screen"
import { Works } from "./parts/header"
import { Library } from "./pages/library"
import { PublicList } from "./pages/public-list"
import { Closed, Reader } from "./pages/reader"
import { Settings } from "./pages/settings"
import { scenario, useRoute } from "./route"

export type Change = (id: string, next: Partial<Work> | null) => void

/** What the list shows, and in which order. */
export type Look = { query: string; filter: string; order: string; public: string }

export default function App() {
  const route = useRoute()
  const [works, setWorks] = useState(scenario("empty") ? [] : samples)
  const [tokens, setTokens] = useState(scenario("empty") ? [] : sampleTokens)
  /** Pass null to delete. */
  const change: Change = (id, next) =>
    setWorks((all) =>
      next
        ? all.map((work) => (work.id === id ? { ...work, ...next } : work))
        : all.filter((work) => work.id !== id),
    )
  // Lives here so that it is still there after a visit to another page.
  const [look, setLook] = useState<Look>({
    query: "",
    filter: "All items",
    order: "Last updated",
    public: "",
  })
  const work = works.find(({ id }) => id === route.item)
  // The tab tells no more than the page does.
  const title = scenario("maintenance")
    ? "Closed for maintenance"
    : scenario("offline")
      ? "Can’t be reached"
      : work && available(work, route.version)
        ? titleOf(work, route.version)
        : "Page not available"

  useEffect(() => {
    const names = {
      library: "Library",
      settings: "Settings",
      public: scenario("maintenance") ? "Closed for maintenance" : "Public list",
      read: title,
    }
    document.title = `${names[route.page] ?? "Page not found"} · KeepStuff`
  }, [route.page, title])

  useClearFocus()
  usePageKeys()

  // Whatever had the focus may be gone with the page it was on. A page that remembers its place has
  // taken the focus by now.
  const { page, version } = route
  const reading = page === "read" ? `${route.item} ${version}` : ""
  const first = useRef(true)
  useEffect(() => {
    if (first.current) first.current = false
    else if (document.activeElement === document.body) {
      const covered = route.detail && NARROW.matches
      const place =
        document.querySelector<HTMLElement>(covered ? "[data-heading]" : "h1") ??
        document.querySelector<HTMLElement>("main")
      if (!place) return
      place.tabIndex = -1
      landWhereLeft(place)
    }
    // Only when another page is shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, reading])

  return (
    <Works value={works}>
      <TooltipProvider>
        {route.page === "library" && (
          <Library
            works={works}
            change={change}
            look={look}
            setLook={setLook}
            hasToken={tokens.length > 0}
          />
        )}
        {route.page === "settings" && (
          <Settings works={works} tokens={tokens} setTokens={setTokens} />
        )}
        {route.page === "public" && scenario("maintenance") && <Closed />}
        {route.page === "public" && !scenario("maintenance") && (
          <PublicList
            works={works}
            query={look.public}
            setQuery={(query) => setLook({ ...look, public: query })}
          />
        )}
        {route.page === "read" && (
          <Reader key={route.item} work={work} change={(next) => change(route.item!, next)} />
        )}
        <CopyByHand />
        <Toaster position="bottom-left" />
      </TooltipProvider>
    </Works>
  )
}
