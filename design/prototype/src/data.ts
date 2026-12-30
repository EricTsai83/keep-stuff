import { Globe, Link2, Lock, type LucideIcon } from "lucide-react"
import samples from "./items.json"
import { scenario } from "./route"

export type Visibility = "Private" | "Link only" | "Public"
export type Work = {
  id: string
  title: string
  summary: string
  tags: string[]
  visibility: Visibility
  version: number | null
  publishedAt?: string
  draft?: string
  image: string | null
  /** Counts the links that sharing by link has made so far. */
  key?: number
  /** One of them works, also while the page is public. Making the page private ends it. */
  linked?: boolean
  /** Newest first. */
  history: Version[]
}
export type Version = {
  number: number
  at: string
  title: string
}
export type Shown = number | "draft"

const art = import.meta.glob<string>("./art/*.webp", { eager: true, import: "default" })
export const picture = (work: Work) => (work.image ? art[`./art/${work.image}.webp`] : null)

export const VISIBILITY: Record<Visibility, { icon: LucideIcon; note: string }> = {
  Private: { icon: Lock, note: "Only you, after signing in." },
  "Link only": { icon: Link2, note: "Anyone with the link. Not in the public list." },
  Public: { icon: Globe, note: "Anyone. Shown in the public list." },
}

/** The sample data ends here, so dates read the same whenever the prototype is opened. */
export const NOW = "2026-12-30 10:00"

const parse = (at: string) => new Date(at.replace(" ", "T"))
export const touched = (work: Work) => [work.draft ?? "", work.publishedAt ?? ""].sort().at(-1)!
export const draftIsNewer = (work: Work) => !!work.draft && work.draft === touched(work)
/** "Today", "Yesterday", "Dec 26", or "Dec 26, 2025" for another year. */
export const day = (at: string) => {
  const midnight = (value: string) => parse(`${value.slice(0, 10)} 00:00`).getTime()
  const days = Math.round((midnight(NOW) - midnight(at)) / 86_400_000)
  if (days === 0) return "Today"
  if (days === 1) return "Yesterday"
  return parse(at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: at.slice(0, 4) === NOW.slice(0, 4) ? undefined : "numeric",
  })
}
export const moment = (at: string) => `${day(at)}, ${at.slice(11, 16)}`
/** For the middle of a sentence: "published today, 09:30". */
export const inline = (at: string) =>
  moment(at).replace(/^(Today|Yesterday)/, (word) => word.toLowerCase())
export const exact = (at: string) =>
  parse(at).toLocaleString("en-US", {
    dateStyle: "long",
    timeStyle: "short",
    hourCycle: "h23",
  })

/** Makes up dates for the earlier versions. */
function history(work: Omit<Work, "history"> & { firstTitle?: string }): Version[] {
  return Array.from({ length: work.version ?? 0 }, (_, i) => {
    const at = new Date(`${work.publishedAt!.replace(" ", "T")}:00Z`)
    at.setUTCMinutes(at.getUTCMinutes() - i * 53 * 60 - i * i * 17)
    const number = work.version! - i
    return {
      number,
      title: (number <= 3 && work.firstTitle) || work.title,
      at: at.toISOString().slice(0, 16).replace("T", " "),
    }
  })
}

/** One long word everywhere, as happens with paths, hashes and languages without spaces. */
const long = scenario("long") && "https://example.com/" + "averyveryverylongpath".repeat(8)

export const works: Work[] = (samples as Omit<Work, "history">[])
  .map((work) =>
    long && work.visibility === "Public"
      ? { ...work, title: long, summary: `${long} ${work.summary}`, tags: [long, ...work.tags] }
      : work,
  )
  .map((work) => ({ ...work, history: history(work) }))

export const ORIGIN = "https://keep.example.com"
export const shareUrl = (work: Work) =>
  `${ORIGIN}/a/${work.id}${work.visibility === "Public" ? "" : `?sk=8Tq2mVx${4 + (work.key ?? 0)}`}`
export const versionUrl = (work: Work, version: number) =>
  `${ORIGIN}/a/${work.id}/v${version}${work.visibility === "Public" ? "" : `?sk=8Tq2mVx${4 + (work.key ?? 0)}`}`
export const embedCode = (work: Work) =>
  `<iframe src="${versionUrl(work, work.version ?? 1)}" title="${work.title}" loading="lazy" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" style="width:100%;height:640px;border:0"></iframe>`

/** Whether a reader finds something there. */
export const available = (work: Work, version: Shown | null) =>
  !scenario("withdrawn") &&
  (version === "draft"
    ? !!work.draft
    : version === null
      ? !!(work.version ?? work.draft)
      : work.history.some((v) => v.number === version))

/** Every word has to appear somewhere, in any order, as on the server. */
export function matches(work: Work, query: string, reader = false) {
  // Readers must not learn from the search that there is a draft.
  const state = reader ? [] : [work.id, work.visibility, work.draft ? "draft" : ""]
  const text = [work.title, work.summary, ...work.tags, ...state].join(" ").toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word))
}

export type Scope = "read" | "write" | "publish" | "share" | "restore"
export type Token = { id: string; name: string; scopes: Scope[]; used: string | null }

export const SCOPES: Record<Scope, { name: string; note: string }> = {
  read: { name: "Read", note: "Find and download pages, and export a backup." },
  write: { name: "Save drafts", note: "Add and update private drafts." },
  publish: { name: "Publish", note: "Add versions. Shared pages update right away." },
  share: { name: "Change sharing", note: "Let others see a page. Safer to do that here yourself." },
  restore: {
    name: "Import a backup",
    note: "Only works during maintenance. Also needs Read and Save drafts. Revoke it afterwards.",
  },
}

export const tokens: Token[] = [
  {
    id: "1",
    name: "Claude Code on MacBook",
    scopes: ["read", "write", "publish"],
    used: "2026-12-30 08:51",
  },
  {
    id: "2",
    name: "Codex on Mac mini",
    scopes: ["read", "write", "publish"],
    used: "2026-12-26 18:30",
  },
  { id: "3", name: "Nightly backup", scopes: ["read"], used: "2026-12-30 03:12" },
]

/** Someone else was faster. Trying again would decide about something nobody has seen. */
export class Conflict extends Error {}

let conflicted = false

/** Every version keeps the title it was published with. */
export const titleOf = (work: Work, shown: Shown | null) =>
  work.history.find(({ number }) => number === shown)?.title ?? work.title

/** What the server would say after an agent published in the meantime. */
export const publishedElsewhere = (work: Work): Partial<Work> => ({
  version: work.version! + 1,
  publishedAt: NOW,
  history: [{ number: work.version! + 1, at: NOW, title: work.title }, ...work.history],
})

/** Stands in for the server: short enough not to annoy, long enough to see the busy state. */
export function send(mayConflict = false): Promise<void> {
  return new Promise((resolve, reject) =>
    setTimeout(() => {
      if (scenario("fail"))
        reject(new Error("KeepStuff can’t be reached. Nothing was changed. Try again."))
      else if (mayConflict && scenario("conflict") && !conflicted) {
        conflicted = true
        reject(
          new Conflict(
            "A new version was published while you were here. Look at it first, then decide.",
          ),
        )
      } else resolve()
    }, 500),
  )
}
