import { ChevronDown, Moon, Sun, TriangleAlert } from "lucide-react"
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"

import { Button } from "@/components/ui/button"
import { useHealth } from "./health"
import { Hint } from "./hint"
import { ButtonLink } from "./button-link"
import { cn } from "cn"
import logoDark from "../art/logo-dark.svg"
import logoLight from "../art/logo-light.svg"
import type { Work } from "../data"
import { linkTo, scenario, useRoute, type Route } from "../route"
import { setTheme, useTheme } from "../theme"

/** Narrow screens only have room for the symbol, which is the left end of the logo. */
export function Logo({ short = false }: { short?: boolean }) {
  const { shown } = useTheme()
  return (
    <span
      className={
        short
          ? "block w-6 shrink-0 overflow-hidden two:w-28"
          : "block w-28 shrink-0 overflow-hidden max-[18rem]:w-6"
      }
    >
      <picture>
        <source
          media="(forced-colors: active) and (prefers-color-scheme: light)"
          srcSet={logoLight}
        />
        <source
          media="(forced-colors: active) and (prefers-color-scheme: dark)"
          srcSet={logoDark}
        />
        <img
          src={shown === "dark" ? logoDark : logoLight}
          alt="KeepStuff"
          className="h-[1.625rem] w-28 max-w-none"
        />
      </picture>
    </span>
  )
}

/** Follows the system until it is used for the first time. */
export function ThemeButton() {
  const { shown } = useTheme()
  const next = shown === "dark" ? "light" : "dark"
  const label = `Switch to ${next} mode`
  return (
    <Hint label={label}>
      <Button variant="ghost" size="icon" aria-label={label} onClick={() => setTheme(next)}>
        {shown === "dark" ? <Moon /> : <Sun />}
      </Button>
    </Hint>
  )
}

export function Header() {
  const { page } = useRoute()
  const { has } = useHealth()
  const attention = PROBLEMS.some(({ name, everywhere }) => !everywhere && has(name))
  const link = (name: string, to: Partial<Route>) => (
    <ButtonLink
      variant="ghost"
      size="sm"
      to={to}
      current={page === to.page}
      className="text-muted-foreground hover:bg-hover aria-[current]:bg-accent aria-[current]:text-foreground max-two:px-2"
    >
      {name}
      {name === "Settings" && attention && (
        <span className="size-1.5 rounded-full bg-warning">
          <span className="sr-only">needs attention</span>
        </span>
      )}
    </ButtonLink>
  )
  return (
    <header
      data-part="header"
      className="flex min-h-14 shrink-0 items-center gap-2 border-b px-3 py-1.5 two:gap-5 two:px-5"
    >
      <span className="contents max-[14rem]:hidden">
        <Logo short />
      </span>
      <nav aria-label="Main" className="flex min-w-0 flex-1 flex-wrap gap-0.5">
        {link("Library", { page: "library" })}
        {link("Public list", { page: "public" })}
        {link("Settings", { page: "settings" })}
      </nav>
      <ThemeButton />
    </header>
  )
}

/** What there is right now, for links in the notices. */
export const Works = createContext<Work[]>([])

type Problem = { name: string; everywhere: boolean; title: string; text: ReactNode }

/** Everything the owner should know about. The urgent ones show on every page. */
export const PROBLEMS: Problem[] = [
  {
    name: "maintenance",
    everywhere: true,
    title: "Maintenance is on.",
    text: "Readers can’t open any page. You can still stop sharing and manage tokens.",
  },
  {
    name: "behind",
    everywhere: true,
    title: "The database is older than the backup records.",
    text: scenario("maintenance") ? (
      <>
        Rebuild it in <SettingsLink /> before you turn maintenance off, or pages you stopped sharing
        come back.
      </>
    ) : (
      "Pages you stopped sharing may be visible again. Rebuild it as described under “Restore” in the operations guide."
    ),
  },
  {
    name: "damaged",
    everywhere: true,
    title: "2 files are missing.",
    text: (
      <>
        <ItemLink /> See “Restore” in the operations guide.
      </>
    ),
  },
  {
    name: "pending",
    everywhere: true,
    title: "3 backup records are waiting.",
    text: "KeepStuff tries again every hour. Don’t restore the database until they are done.",
  },
  {
    name: "stopped",
    everywhere: false,
    title: "The hourly check has stopped.",
    text: "Look for the reason in Workers Logs at Cloudflare.",
  },
  {
    name: "cleanup",
    everywhere: false,
    title: "The last cleanup didn’t finish.",
    text: "It runs again tomorrow. The reason is in Workers Logs at Cloudflare.",
  },
  {
    name: "backup",
    everywhere: false,
    title: "No backup for 4 days.",
    text: scenario("maintenance")
      ? "Exporting works again once maintenance is off."
      : "Run this on a computer that is signed in:",
  },
]

function SettingsLink() {
  useRoute()
  return (
    <a {...linkTo({ page: "settings" })} className="underline underline-offset-3">
      Settings
    </a>
  )
}

function ItemLink() {
  useRoute()
  const work = useContext(Works).find(({ id }) => id === "t6p1vd5jke")
  if (!work) return "The page they belong to was deleted."
  return (
    <>
      <a
        {...linkTo({ page: "library", item: "t6p1vd5jke", detail: true })}
        className="underline underline-offset-3"
      >
        {work.title}
      </a>{" "}
      may not open.
    </>
  )
}

const SMALL = matchMedia("(height < 40rem), (width < 43.75rem)")

const onResize = (listener: () => void) => {
  addEventListener("resize", listener)
  return () => removeEventListener("resize", listener)
}

/** One problem never hides another. */
export function SystemNotice({
  along,
}: {
  /** Scrolls with the page in a small window. */ along?: boolean
}) {
  const { has } = useHealth()
  const small = useSyncExternalStore(
    (listener) => {
      SMALL.addEventListener("change", listener)
      return () => SMALL.removeEventListener("change", listener)
    },
    () => SMALL.matches,
  )
  const shown = PROBLEMS.filter(({ name, everywhere }) => everywhere && has(name))
  const several = shown.length > 1
  // One can be too long as well, with a long title in it or at a high zoom.
  const box = useRef<HTMLDivElement>(null)
  const size = useSyncExternalStore(onResize, () => `${innerWidth} ${innerHeight}`)
  const now = `${size} ${shown.map(({ name }) => name).join()}`
  const [found, setFound] = useState({ at: "", tall: false })
  const tall = found.at === now && found.tall
  useLayoutEffect(() => {
    if (found.at === now) return
    const height = box.current?.offsetHeight ?? 0
    setFound({ at: now, tall: height > Math.max(64, innerHeight / 5) })
  }, [found, now])
  const all = shown.map(({ name, title, text }) => (
    <div
      key={name}
      role="status"
      className="flex shrink-0 gap-2.5 border-b bg-warning-surface px-4 py-2.5 two:px-5"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
      <p>
        {!(tall && !several) && <strong className="font-medium">{title} </strong>}
        {text}
      </p>
    </div>
  ))
  // On a low screen several of them would leave no room for the page itself.
  if (shown.length === 0) return null
  return (several && small) || tall ? (
    <details
      className={cn(
        // Links in there have to stay clear of the line at the top.
        "group max-h-[45%] shrink-0 scroll-pt-14 overflow-auto bg-warning-surface",
        along && "small:max-h-none small:overflow-visible small:*:static",
      )}
      // The page that a link in here leads to needs the room.
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest("a")) return
        event.currentTarget.open = false
        setTimeout(() => {
          if (document.activeElement === document.body)
            document.querySelector<HTMLElement>("[data-heading]")?.focus()
        }, 50)
      }}
    >
      <summary className="sticky top-0 flex min-h-10 py-2 bg-warning-surface cursor-pointer list-none items-center gap-2.5 border-b px-4 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset two:px-5">
        <TriangleAlert className="size-4 shrink-0 text-warning" />
        <span className="group-open:hidden">
          {shown[0].title.replace(/\.$/, "")}
          {several && `, and ${shown.length - 1} more`}
        </span>
        <span className="hidden group-open:inline">
          {several ? `${shown.length} notices` : shown[0].title}
        </span>
        <ChevronDown className="ml-auto size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      {all}
    </details>
  ) : (
    <div ref={box} className="shrink-0">
      {all}
    </div>
  )
}
