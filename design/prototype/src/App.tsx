import { useEffect, useRef, useState } from "react"
import { Check, Code, Copy, Ellipsis, Globe, LayoutGrid, Link2, List, Lock, Moon, Search, Sun, Trash2 } from "lucide-react"
import { cn } from "cn"

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Kbd } from "@/components/ui/kbd"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import data from "./items.json"
import logoDark from "./art/logo-dark.svg"
import logoLight from "./art/logo-light.svg"

const art = import.meta.glob<string>("./art/*.webp", { eager: true, import: "default" })
const picture = (name: string) => art[`./art/${name.replace("png", "webp")}`]

type Work = { title: string; summary: string; tags: string[]; visibility: string; version: number | null; publishedAt?: string; draft?: string; image: string }
type View = "list" | "grid"
type Question = { title: string; body: string; confirm: string; danger?: boolean; run: () => void }

const VISIBILITY = [
  { value: "Private", icon: Lock, note: "Only you, after signing in." },
  { value: "Link only", icon: Link2, note: "Anyone with the link. Not shown in the public list." },
  { value: "Public", icon: Globe, note: "Anyone. Shown in the public list." },
]
const options = new URLSearchParams(location.hash.slice(1))
/** Set before the first paint, and without transitions, so nothing fades between themes. */
export const startTheme = options.get("theme") ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
export function applyTheme(theme: string) {
  document.body.classList.add("still")
  // On <body>, so menus and dialogs that open outside the app get the same colours.
  document.body.dataset.ks = theme
  void document.body.offsetWidth
  document.body.classList.remove("still")
}
const touched = (work: Work) => (work.draft ?? work.publishedAt ?? "")
const when = (at: string) => new Date(at.replace(" ", "T"))
const day = (at: string) => when(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })
const full = (at: string) => when(at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
/** Made-up earlier versions, so the sample history has something in it. */
const history = (work: Work) =>
  Array.from({ length: Math.min(work.version ?? 0, 3) }, (_, i) => {
    const at = new Date(`${work.publishedAt!.replace(" ", "T")}:00Z`)
    at.setUTCHours(at.getUTCHours() - i * 53)
    return { number: work.version! - i, at: at.toISOString().slice(0, 16).replace("T", " ") }
  })

export default function App() {
  const [works, setWorks] = useState(data as Work[])
  const [title, setTitle] = useState(works[Number(options.get("item") ?? 1)].title)
  const [view, setView] = useState<View>((options.get("view") as View) ?? "list")
  const [query, setQuery] = useState("")
  const [theme, setTheme] = useState(startTheme)
  const [question, setQuestion] = useState<Question | null>(null)
  const [asking, setAsking] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)

  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.target instanceof HTMLInputElement) return
      event.preventDefault()
      search.current?.focus()
    }
    addEventListener("keydown", focus)
    return () => removeEventListener("keydown", focus)
  }, [])

  const found = works.filter((w) => [w.title, w.summary, ...w.tags].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
  const selected = found.find((w) => w.title === title) ?? found[0]
  const change = (next: Partial<Work>) => setWorks((all) => all.map((w) => (w === selected ? { ...w, ...next } : w)))
  const ask = (next: Question) => (setQuestion(next), setAsking(true))
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark"
    applyTheme(next)
    setTheme(next)
  }
  const open = (work: Work) => {
    setTitle(work.title)
    if (innerWidth < 620) panel.current?.scrollIntoView({ block: "start" })
  }

  return (
    <TooltipProvider>
      <div className={cn("flex flex-col overflow-hidden bg-background text-sm", options.has("full") ? "fixed inset-0" : "h-[720px] rounded-lg border")}>
        <header className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b px-5 py-3">
          <img src={theme === "dark" ? logoDark : logoLight} alt="KeepStuff" className="h-[26px] w-[112px]" />
          <nav className="flex gap-1 max-[619px]:order-last max-[619px]:w-full max-[619px]:-ml-2.5">
            {["Library", "Public list", "Settings"].map((label, i) => (
              <Button key={label} variant="ghost" size="sm" aria-current={i ? undefined : "page"} className={i ? "font-normal text-muted-foreground" : "text-foreground"}>
                {label}
              </Button>
            ))}
          </nav>
          <InputGroup className="ml-auto w-32 min-[620px]:w-52 min-[1000px]:w-64">
            <InputGroupInput ref={search} type="search" aria-label="Search your library" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
            <InputGroupAddon><Search /></InputGroupAddon>
            <InputGroupAddon align="inline-end" className="max-[619px]:hidden"><Kbd>/</Kbd></InputGroupAddon>
          </InputGroup>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={theme === "dark" ? "Switch to light" : "Switch to dark"} onClick={flip} />}>
              {theme === "dark" ? <Sun /> : <Moon />}
            </TooltipTrigger>
            <TooltipContent>{theme === "dark" ? "Switch to light" : "Switch to dark"}</TooltipContent>
          </Tooltip>
        </header>

        <main className={cn("grid min-h-0 flex-1 max-[619px]:block max-[619px]:overflow-auto", view === "list" ? "grid-cols-[minmax(0,1fr)_57%]" : "grid-cols-[minmax(0,1fr)_32%] min-[900px]:grid-cols-[minmax(0,1fr)_30%]")}>
          <section className="flex min-h-0 flex-col bg-side">
            <div className="flex h-14 shrink-0 items-center gap-2 px-5">
              <h1 className="font-semibold">Library</h1>
              <span className="text-muted-foreground tabular-nums">{found.length} {found.length === 1 ? "item" : "items"}</span>
              <ToggleGroup aria-label="Layout" variant="outline" size="sm" spacing={0} className="ml-auto" value={[view]} onValueChange={(v) => v[0] && setView(v[0] as View)}>
                <ToggleGroupItem value="list" aria-label="List"><List /><span className="max-[899px]:hidden">List</span></ToggleGroupItem>
                <ToggleGroupItem value="grid" aria-label="Grid"><LayoutGrid /><span className="max-[899px]:hidden">Grid</span></ToggleGroupItem>
              </ToggleGroup>
            </div>
            <div className="min-h-0 flex-1 overflow-auto px-2 pb-3 [scrollbar-width:thin]">
              {found.length === 0 ? (
                <Empty><EmptyHeader><EmptyTitle>Nothing found</EmptyTitle><EmptyDescription>Try a different search.</EmptyDescription></EmptyHeader></Empty>
              ) : view === "list" ? (
                <ItemGroup className="gap-0.5">
                  {found.map((w) => (
                    <div role="listitem" key={w.title}>
                      <Item render={<button type="button" />} onClick={() => open(w)} aria-current={w === selected || undefined} className="flex-nowrap gap-3 py-2 text-left hover:bg-muted aria-[current]:bg-accent">
                        <ItemMedia className="h-10 w-16 translate-y-0! self-center! overflow-hidden rounded-sm border"><img src={picture(w.image)} alt="" className="size-full object-cover" /></ItemMedia>
                        <ItemContent className="min-w-0 gap-0.5"><ItemTitle className="block w-full truncate">{w.title}</ItemTitle><Meta work={w} /></ItemContent>
                        <ItemActions className="text-[13px] text-muted-foreground tabular-nums max-[899px]:hidden">{day(touched(w))}</ItemActions>
                      </Item>
                    </div>
                  ))}
                </ItemGroup>
              ) : (
                <div role="list" className="grid grid-cols-2 gap-x-1 gap-y-2 min-[900px]:grid-cols-3">
                  {found.map((w) => (
                    <div role="listitem" key={w.title}>
                      <Item render={<button type="button" />} onClick={() => open(w)} aria-current={w === selected || undefined} className="h-full flex-col flex-nowrap items-stretch p-2.5 text-left hover:bg-muted aria-[current]:bg-accent">
                        <img src={picture(w.image)} alt="" className="aspect-[8/5] w-full rounded-md border object-cover" />
                        <ItemContent className="min-w-0 gap-0.5 px-0.5"><ItemTitle className="block w-full truncate">{w.title}</ItemTitle><Meta work={w} /></ItemContent>
                      </Item>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <aside ref={panel} aria-label="Selected item" className="min-w-0 overflow-auto border-l p-4 min-[900px]:p-5 [scrollbar-width:thin] max-[619px]:border-t max-[619px]:border-l-0 min-[1000px]:p-6">
            {selected && <Panel key={selected.title} work={selected} compact={view === "grid"} ask={ask} change={change} remove={() => setWorks((all) => all.filter((w) => w !== selected))} />}
          </aside>
        </main>
      </div>

      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{question?.title}</AlertDialogTitle>
            <AlertDialogDescription>{question?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant={question?.danger ? "destructive" : "default"} onClick={() => (question?.run(), setAsking(false))}>{question?.confirm}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  )
}

function Meta({ work }: { work: Work }) {
  return (
    <ItemDescription className="flex flex-wrap items-center gap-x-2 text-[13px]">
      <span>{work.visibility}</span>
      {work.version && <span className="tabular-nums">v{work.version}</span>}
      {work.draft && <span className="font-medium text-primary">{work.version ? "New draft" : "Draft"}</span>}
    </ItemDescription>
  )
}

type PanelProps = { work: Work; compact: boolean; ask: (q: Question) => void; change: (next: Partial<Work>) => void; remove: () => void }

function Panel({ work, compact, ask, change, remove }: PanelProps) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  const shared = work.visibility !== "Private"
  const setVisibility = (next: string | null) => {
    if (!next || next === work.visibility) return
    const stop = next === "Private"
    ask({
      title: stop ? "Stop sharing?" : `Change to “${next}”?`,
      body: stop ? "The shared link, every fixed version link and any embeds stop working right away." : `Readers will see v${work.version}. New versions you publish will appear at the same link right away.`,
      confirm: stop ? "Stop sharing" : "Share",
      danger: stop,
      run: () => change({ visibility: next }),
    })
  }
  return (
    <div className="flex flex-col gap-5">
      <img src={picture(work.image)} alt={`Preview of ${work.title}`} className="aspect-[8/5] w-full rounded-lg border object-cover" />
      <div className={cn("flex gap-4", compact ? "flex-col" : "flex-wrap items-start justify-between")}>
        <div className="min-w-0">
          <h2 className={cn("font-semibold tracking-tight", compact ? "text-base" : "text-xl")}>{work.title}</h2>
          <p className="mt-1 text-muted-foreground">{work.summary}</p>
          <div className="mt-2.5 flex flex-wrap gap-1.5">{work.tags.map((tag) => <Badge key={tag} variant="secondary" className="rounded-md font-normal">{tag}</Badge>)}</div>
        </div>
        <div className="flex gap-2">
          <Button className={compact ? "flex-1" : ""}>{work.version ? "Open" : "View draft"}</Button>
          {shared && <Button variant="outline" className={compact ? "flex-1" : ""} aria-live="polite" onClick={() => setCopied(true)}>{copied ? <Check /> : <Copy />}{copied ? "Copied" : "Copy link"}</Button>}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" size="icon" aria-label="More actions" />}><Ellipsis /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {shared && <><DropdownMenuItem onClick={() => setCopied(true)}><Code />Copy embed code for v{work.version}</DropdownMenuItem><DropdownMenuSeparator /></>}
              <DropdownMenuItem variant="destructive" onClick={() => ask({ title: `Delete “${work.title}”?`, body: "Shared links and embeds stop working right away. You can’t undo this yourself.", confirm: "Delete", danger: true, run: remove })}><Trash2 />Delete…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <Separator />
      <div className={cn("grid gap-5", !compact && "min-[1000px]:grid-cols-2 min-[1000px]:gap-8")}>
        <section className="min-w-0">
          <h3 className="mb-2 font-medium">Who can view</h3>
          <Select value={work.visibility} onValueChange={setVisibility} disabled={!work.version}>
            <SelectTrigger aria-label="Who can view" className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>{VISIBILITY.map(({ value, icon: Icon }) => <SelectItem key={value} value={value}><Icon />{value}</SelectItem>)}</SelectContent>
          </Select>
          <p className="mt-2 text-[13px] text-muted-foreground">{work.version ? VISIBILITY.find((v) => v.value === work.visibility)!.note : "Publish a first version before you share."}</p>
        </section>
        <section className="min-w-0">
          <h3 className="mb-2 font-medium">Version history</h3>
          <ol className="flex flex-col">
            {work.draft && <li className="flex h-8 items-center gap-2"><span className="font-medium text-primary">Draft</span><time className="ml-auto text-[13px] text-muted-foreground tabular-nums">{full(touched(work))}</time></li>}
            {history(work).map((v, i) => (
              <li key={v.number} className="flex min-h-8 flex-wrap items-center gap-x-2 tabular-nums">
                <span className="font-medium">v{v.number}</span>
                {i === 0 ? <Badge variant="secondary" className="rounded-md font-normal">Current</Badge> : (
                  <Button variant="link" size="xs" className="px-0" onClick={() => ask({ title: `Restore v${v.number}?`, body: `v${v.number} (${full(v.at)}) will be published again as v${work.version! + 1}. The current v${work.version} stays in the history.`, confirm: `Publish as v${work.version! + 1}`, run: () => change({ version: work.version! + 1, publishedAt: "2026-12-30 10:00" }) })}>Restore</Button>
                )}
                <time className={cn("text-[13px] text-muted-foreground", !compact && "ml-auto")}>{full(v.at)}</time>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  )
}
