import type { ItemSummary } from "@keepstuff/core";
import { useMatch, useNavigate, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import {
  ArrowDownUp,
  ChevronDown,
  ChevronLeft,
  FileX,
  LayoutGrid,
  List,
  PanelLeftClose,
  PanelLeftOpen,
  SearchX,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { LIBRARY } from "../addresses.ts";
import { isGone } from "../api.ts";
import { stepBackToList } from "../back.ts";
import { Failure } from "../components/failure.tsx";
import { useFocused } from "../components/focused.ts";
import { Hint } from "../components/hint.tsx";
import { Message } from "../components/message.tsx";
import { Picture } from "../components/picture.tsx";
import { focusInPlace, land, scrollerOf, usePlace } from "../components/place.ts";
import { ListPlaceholder, PanelPlaceholder } from "../components/placeholder.tsx";
import { Reason, State } from "../components/reason.tsx";
import { RenameTag } from "../components/rename-tag.tsx";
import { NARROW, useNarrow } from "../components/screen.ts";
import { Marked, SearchField } from "../components/search.tsx";
import { Shell } from "../components/shell.tsx";
import { Splitter } from "../components/splitter.tsx";
import { TagMenu } from "../components/tag-menu.tsx";
import { TagRow, TagRowPlaceholder } from "../components/tags.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.tsx";
import { ToggleGroup, ToggleGroupItem } from "../components/ui/toggle-group.tsx";
import {
  draftAt,
  draftIsNewer,
  matches,
  searchFor,
  tagsIn,
  tagsOf,
  titleOf,
  touched,
  VISIBILITY,
} from "../library.ts";
import {
  forget,
  together,
  useAgreement,
  useCatchUp,
  useGuest,
  useItem,
  useItems,
  useLibraryAhead,
  useMaintenance,
  useRow,
} from "../queries.ts";
import { select, useSelected } from "../selection.ts";
import { ALL, EVERYTHING, goBack, pick, type Search, seek } from "../sought.ts";
import { clock, day } from "../time.ts";
import { FirstSteps } from "./first-steps.tsx";
import { ItemPanel } from "./item-panel.tsx";

const FILTERS: Record<string, (item: ItemSummary) => boolean> = {
  [ALL]: () => true,
  Drafts: (item) => !!draftAt(item),
  ...Object.fromEntries(
    Object.entries(VISIBILITY).map(([visibility, { name }]) => [
      name,
      (item: ItemSummary) => item.visibility === visibility,
    ]),
  ),
};
const ORDERS: Record<string, (a: ItemSummary, b: ItemSummary) => number> = {
  "Last updated": (a, b) => touched(b).localeCompare(touched(a)),
  Title: (a, b) => a.title.localeCompare(b.title),
};
const LAST = "Last updated";

type View = "list" | "grid";
const VIEW_KEY = "keepstuff-view";
const savedView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list"; // Storage is blocked.
  }
};

const LARGE_KEY = "keepstuff-large-preview";
const savedLarge = () => {
  try {
    return localStorage.getItem(LARGE_KEY) === "on";
  } catch {
    return false; // Storage is blocked.
  }
};
/** Still the same after a visit to another page. */
let lastLarge = savedLarge();

const LIST_KEY = "keepstuff-list";
const savedFolded = () => {
  try {
    return localStorage.getItem(LIST_KEY) === "hidden";
  } catch {
    return false; // Storage is blocked.
  }
};
/** Still the same after a visit to another page. */
let lastFolded = savedFolded();

/** In rem: of the list, or of the panel next to the thumbnails. None is as wide as the styles say. */
type Widths = Partial<Record<View, number>>;
const WIDTHS_KEY = "keepstuff-widths";
const savedWidths = (): Widths => {
  try {
    const { list, grid } = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? "{}");
    const known = (width: unknown) => (Number.isFinite(width) ? (width as number) : undefined);
    return { list: known(list), grid: known(grid) };
  } catch {
    return {}; // Storage is blocked, or has something else in it.
  }
};
/** Still the same after a visit to another page. */
let lastWidths = savedWidths();

const TAGS_KEY = "keepstuff-tags";
/** Whether to leave room for them while the items load, so that the list stays in place. */
const hadTags = () => {
  try {
    return localStorage.getItem(TAGS_KEY) !== "none";
  } catch {
    return true; // Storage is blocked.
  }
};

/** What the list shows, and in which order. */
type Look = Search & { order: string; view: View };
/** Still the same after a visit to another page. */
let lastLook: Look = { ...EVERYTHING, order: LAST, view: savedView() };

/** Of the library that is on the screen. */
let showLook: ((look: Look) => void) | null = null;
/** The tag has another name now, which may be long after somebody went on elsewhere. */
function followTag(from: string, to: string) {
  const follow = <S extends { tag: string | null }>(sought: S): S =>
    sought.tag === from ? { ...sought, tag: to } : sought;
  lastLook = { ...follow(lastLook), before: lastLook.before && follow(lastLook.before) };
  showLook?.(lastLook);
}

/** Revisions of drafts that only differ in a tag which was renamed here. */
type Retagged = ReadonlyMap<string, { readonly first: number; readonly last: number }>;
let retagged: Retagged = new Map();
function noteRetagged(drafts: ReadonlyMap<string, number>) {
  const next = new Map(retagged);
  for (const [id, before] of drafts) {
    const known = retagged.get(id);
    next.set(id, { first: known?.last === before ? known.first : before, last: before + 1 });
  }
  retagged = next;
}

/** The step in the history of this tab that is shown. */
const stepOf = () => String(history.state?.__TSR_key);

/** From its top, where an item is higher than all the room there is. */
function focusItem(item: HTMLElement) {
  item.focus();
  if (item.offsetHeight > (scrollerOf(item)?.clientHeight ?? innerHeight))
    item.scrollIntoView({ block: "start" });
}

/** Which other page was shown since. */
let left: string | null = null;
/** The page was opened from the list, not with the button. */
let fromRow = false;

export function Library() {
  useLibraryAhead();
  const navigate = useNavigate();
  const router = useRouter();
  const address = useMatch({ from: "/_owner/_library/library/$id", shouldThrow: false });
  /** The address names the item. On a narrow screen it then covers the list. */
  const detail = !!address;
  const version = address?.search.version ?? null;
  const last = useSelected();
  const id = address?.params.id ?? last;
  const open = (item: string, how: { replace: boolean }) =>
    navigate({
      to: "/library/$id",
      params: { id: item },
      // Another one starts at its latest version.
      search: searchFor(item === id ? version : null),
      state: how.replace ? true : { fromList: true },
      ...how,
    });
  /** Shows it next to the list. On a narrow screen it would cover the list. */
  const show = (item: string) => (NARROW.matches ? select(item) : open(item, { replace: true }));
  /** Without leaving a second copy of the list behind. */
  const close = () => stepBackToList(() => navigate({ to: LIBRARY, replace: true }));
  const items = useItems();
  const all = items.data ?? [];
  const closed = useMaintenance();
  const isGuest = !!useGuest();
  const narrow = useNarrow();
  const [look, setLook] = useState(lastLook);
  const { query, filter, tag, order, view } = look;
  useEffect(() => {
    showLook = setLook;
    return () => {
      showLook = null;
    };
  }, []);
  const change = (next: Partial<Look>) => {
    lastLook = { ...look, ...next };
    setLook(lastLook);
  };
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  // What somebody works with in the preview happens in a frame, which only takes the focus away.
  useEffect(() => {
    const away = () =>
      // Only then does the browser say where the focus went.
      setTimeout(() => {
        if (document.activeElement?.closest("[data-part=panel]")) pinned.current();
      });
    addEventListener("blur", away);
    return () => removeEventListener("blur", away);
  }, []);

  // One of the three scrolls, depending on how much room there is.
  usePlace(list, "list");
  const side = useRef<HTMLElement>(null);
  usePlace(side, "side");
  const shell = useRef<HTMLDivElement>(null);
  usePlace(shell, "shell");
  const text = query.trim();
  const compare = ORDERS[order];
  // Opening a page leaves the search alone. The filter counts use the same matches as the list.
  const { found, tags, counts, elsewhere } = useMemo(() => {
    const matching = new Set(text ? all.filter((item) => matches(item, text)) : all);
    const tagged = [...matching].filter((item) => tag === null || tagsIn(item).includes(tag));
    const fits = (item: ItemSummary) => FILTERS[filter]?.(item) && matching.has(item);
    const found = tagged.filter(fits).sort(compare);
    return {
      found,
      tags: tagsOf(all, fits, tag),
      counts: Object.entries(FILTERS).map(
        ([name, keep]) => [name, tagged.filter(keep).length] as const,
      ),
      elsewhere: matching.size - found.length,
    };
  }, [all, text, filter, tag, compare]);
  /** Whatever is looked for, as an item says it. */
  const uses = useMemo(() => new Map(tagsOf(all, () => true, null)), [all]);
  const hasTags = uses.size > 0;
  // The first one, and still that one when something newer comes in above it, or when a new version
  // does not fit the search any more.
  const asked = [filter, tag, order, text].join();
  const [first, setFirst] = useState({ asked, id: "" });
  if (!all.some((item) => item.id === first.id) || first.asked !== asked) {
    // On a phone the panel is hidden. Only prepare a page if it is the sole match.
    // A page that was already open stays open, also when the window gets narrower.
    const next = narrow && found.length > 1 ? "" : (found[0]?.id ?? "");
    if (first.id !== next || first.asked !== asked) setFirst({ asked, id: next });
  }
  // Stays open when it no longer fits the list, so nobody acts on another item by mistake.
  const openId = id ?? (first.id || null);
  const summary = all.find((item) => item.id === openId);
  const detailed = useItem(openId);
  const known = together(summary, detailed.data);
  const { versions, isComplete } = known;
  const selected = isGone(detailed.error) ? undefined : known.item;
  useCatchUp(selected && known.itemBehind, detailed);
  useRow(selected && known.listBehind);
  useAgreement(!!selected && known.differs, items.isFetching || detailed.isFetching);
  const listed = found.some((item) => item.id === openId);
  /** Which item was seen in the list as it is now. */
  const seenHere = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another list, so nothing was seen in it.
  useEffect(() => {
    seenHere.current = null;
  }, [filter, tag, text]);
  useEffect(() => {
    if (listed) seenHere.current = openId;
  });
  const pin = () => {
    // If it was deleted, the page moves the focus to where it says so. Nobody works with it then.
    if (isGone(detailed.error)) return;
    if (openId && !detail && !NARROW.matches) open(openId, { replace: true });
  };
  const pinned = useRef(pin);
  useEffect(() => {
    pinned.current = pin;
  });
  useEffect(() => {
    if (!items.isSuccess) return;
    try {
      localStorage.setItem(TAGS_KEY, hasTags ? "some" : "none");
    } catch {
      // Storage is blocked. The list may then move once it is there.
    }
  }, [items.isSuccess, hasTags]);
  const setView = (next: View) => {
    change({ view: next });
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Storage is blocked. The choice then lasts until the page is closed.
    }
  };
  const [wantsLarge, setWantsLarge] = useState(lastLarge);
  /** On a narrow screen the item has all the room anyway. */
  const isLarge = wantsLarge && !narrow;
  const setLarge = (next: boolean) => {
    lastLarge = next;
    setWantsLarge(next);
    try {
      localStorage.setItem(LARGE_KEY, next ? "on" : "off");
    } catch {
      // Storage is blocked. The choice then lasts until the page is closed.
    }
  };
  const [wantsFolded, setWantsFolded] = useState(lastFolded);
  /** Without a page to read, or the button above it, the list is all there is. */
  const canFold = !!selected || items.isPending || detailed.isFetching;
  const isFolded = wantsFolded && !narrow && canFold;
  // Once it had to come back it stays, or it would go again under the hands of who uses it.
  useEffect(() => {
    if (!wantsFolded || narrow || canFold) return;
    lastFolded = false;
    setWantsFolded(false);
  }, [wantsFolded, narrow, canFold]);
  const setFolded = (next: boolean) => {
    lastFolded = next;
    flushSync(() => setWantsFolded(next));
    try {
      localStorage.setItem(LIST_KEY, next ? "hidden" : "shown");
    } catch {
      // Storage is blocked. The choice then lasts until the page is closed.
    }
  };
  /** The button goes with what it is about, and the other one takes its place. */
  const foldWith = (next: boolean) => {
    setFolded(next);
    const other = main.current?.querySelector<HTMLElement>(`[data-fold=${next ? "show" : "hide"}]`);
    if (other) focusInPlace(other);
  };
  const [widths, setWidths] = useState(lastWidths);
  const setWidth = (next: number | null) => {
    lastWidths = { ...widths, [view]: next ?? undefined };
    setWidths(lastWidths);
    try {
      localStorage.setItem(WIDTHS_KEY, JSON.stringify(lastWidths));
    } catch {
      // Storage is blocked. The choice then lasts until the page is closed.
    }
  };
  const main = useRef<HTMLElement>(null);
  const [focused, watching] = useFocused(main);
  // Once its page is there, or another one, the button that shows the list is a new one.
  useLayoutEffect(() => {
    const before = focused();
    if (before?.isConnected !== false || before.dataset.fold !== "show") return;
    const now = main.current?.querySelector<HTMLElement>("[data-fold=show]");
    if (now) focusInPlace(now);
  });
  const narrowed = text !== "" || filter !== ALL || tag !== null;
  const focusSelected = useCallback(
    () =>
      setTimeout(() =>
        (
          (side.current?.offsetWidth
            ? (list.current?.querySelector<HTMLElement>("[aria-current]") ?? search.current)
            : null) ?? document.querySelector<HTMLElement>("[data-heading]")
        )?.focus(),
      ),
    [],
  );

  // Coming back from another page: go on where it was left.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when this page appears.
  useEffect(() => {
    const row = fromRow;
    fromRow = false;
    if (left && left !== "read" && NARROW.matches && !detail) {
      // Nothing is marked there, so the list stays as it was, and the focus goes to the way there.
      const way = document.querySelector<HTMLElement>(`[data-part=header] nav a[href="/${left}"]`);
      if (way) focusInPlace(way);
    } else if (left) {
      // Another item may be meant now, or the list has another order.
      land(list.current?.querySelector<HTMLElement>("[aria-current]"), false);
      if (document.activeElement === document.body)
        land(
          document.querySelector<HTMLElement>(
            left === "read" && !row
              ? "[data-open]"
              : isFolded || (detail && NARROW.matches)
                ? "[data-heading]"
                : "[data-item][aria-current]",
          ),
        );
    }
    return () => {
      left = location.pathname.endsWith("/read") ? "read" : location.pathname.slice(1);
    };
  }, []);

  // On a narrow screen one of the two covers the other, so the focus has to follow.
  const covered = useRef(detail);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list as it is at that moment.
  useEffect(() => {
    if (covered.current === detail) return;
    covered.current = detail;
    if (!NARROW.matches) return;
    if (detail) {
      // Back from what one of its tags led to, so what the list showed then is back too.
      if (look.before?.place === stepOf()) change(goBack(look, stepOf()));
      return document.querySelector<HTMLElement>("[data-heading]")?.focus();
    }
    if (!selected || listed) return void focusSelected();
    // It no longer fits the filter, which happened out of sight. The search would open a keyboard.
    setGone(
      `“${selected.title}” ${seenHere.current === selected.id ? "is no longer" : "isn’t"} in this list.`,
    );
    const near = found.find((item) => (compare?.(selected, item) ?? 0) <= 0) ?? found.at(-1);
    list.current?.querySelector<HTMLElement>(near ? `[data-item="${near.id}"]` : "button")?.focus();
  }, [detail, focusSelected]);
  /** Said until something else is looked for or opened. */
  const [gone, setGone] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are what it was said about.
  useEffect(() => setGone(""), [filter, tag, text, id]);

  // Whatever rearranges the list, the open item stays in view.
  const arranged = [id, view, order, filter, tag, text === "", items.isSuccess, isFolded].join();
  const seen = useRef(left ? arranged : "");
  useEffect(() => {
    if (seen.current === arranged) return;
    seen.current = "";
    // Nothing is marked as open where the item covers the list, and the tools may scroll with it.
    if (!list.current || NARROW.matches) return;
    if (getComputedStyle(list.current).overflowY === "visible") return;
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [arranged]);

  /** The page itself, the same as with the button next to it. */
  const read = (item: ItemSummary) => {
    if (closed) return;
    const asked = item.id === openId ? version : null;
    const own = {
      to: "/library/$id/read",
      params: { id: item.id },
      search: searchFor(asked),
    } as const;
    // Shared pages open at the address that readers use, ready to be passed on.
    const shared = asked === null && item.shareUrl;
    if (!NARROW.matches)
      return void window.open(shared || router.buildLocation(own).href, "_blank", "noopener");
    fromRow = true;
    if (shared) location.assign(shared);
    else navigate(own);
  };

  const move = (event: KeyboardEvent) => {
    // Alt with an arrow is the browser's "back" on some systems.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])];
    const at = rows.indexOf(event.target as HTMLElement);
    if (at < 0) return;
    const columns = rows.filter((other) => other.offsetTop === rows[0]?.offsetTop).length;
    const next = {
      ArrowDown: at + columns,
      ArrowUp: at - columns,
      ArrowRight: view === "grid" ? at + 1 : -1,
      ArrowLeft: view === "grid" ? at - 1 : -1,
      Home: 0,
      End: rows.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    // Below may be a row that doesn't reach this far.
    const rowOf = (index: number) => Math.floor(index / columns);
    const short = event.key === "ArrowDown" && rowOf(at) < rowOf(rows.length - 1);
    const to = rows[next] ?? (short ? rows.at(-1) : null);
    if (!to) return;
    focusItem(to);
    show(to.dataset.item ?? "");
  };

  // Deleted elsewhere, so the button that had the focus is gone.
  const isLost = isGone(detailed.error);
  useEffect(() => {
    if (isLost && document.activeElement === document.body)
      document.querySelector<HTMLElement>("[data-heading]")?.focus();
  }, [isLost]);

  const [heading, setHeading] = useState("");
  const title = selected && detail ? heading || titleOf(selected, versions, version) : "Library";
  useEffect(() => {
    document.title = `${title} · KeepStuff`;
  }, [title]);

  const none = items.isSuccess && all.length === 0 && !selected && !detailed.isFetching;
  // An agent may save the first page while the one-time token is still on screen.
  const [creating, setCreating] = useState(false);
  if (creating || (none && (!id || !isGone(detailed.error))))
    return (
      <Shell>
        <main
          data-scroll
          data-fades=""
          className="min-h-0 flex-1 overflow-auto small:flex-none small:overflow-visible"
        >
          <FirstSteps creating={creating} setCreating={setCreating} />
        </main>
      </Shell>
    );

  if (items.error && !items.data && !selected)
    return (
      <Shell>
        <main
          data-fades=""
          className="grid min-h-0 flex-1 place-items-center overflow-auto pb-24 [@media(height<32rem)]:pb-4 small:flex-none small:overflow-visible"
        >
          <h1 className="sr-only">Library</h1>
          <Failure error={items.error} retry={() => items.refetch()} />
        </main>
      </Shell>
    );

  /** In the open item. */
  const pickTag = (next: string) => {
    if (isFolded) {
      // It was not to be seen which tag the list is about, so none is let go.
      change(next === tag ? {} : pick(look, next, id ?? ""));
      return setFolded(false);
    }
    if (!narrow) return change(next === tag ? goBack(look, id ?? "") : pick(look, next, id ?? ""));
    // A step forward from there, which "back" leads to again.
    change(pick(look, next, stepOf()));
    navigate({ to: LIBRARY });
  };
  /** Above the list. */
  const chooseTag = (next: string | null) => {
    const used = document.activeElement;
    // Another list starts at its top, or where the open item is.
    list.current?.scrollTo({ top: 0 });
    flushSync(() => change(seek(look, { tag: next })));
    // The one that was let go is gone if nothing that is looked for has it, and the focus with it.
    if (used?.isConnected) return;
    // The search would open a keyboard on a phone.
    const first = narrow && list.current?.querySelector<HTMLElement>("[data-item], [data-way-out]");
    (first || search.current)?.focus();
  };
  /** Where nothing was found, in the words of the tools above. */
  const place = [filter !== ALL && ` in “${filter}”`, tag !== null && ` tagged “${tag}”`]
    .filter(Boolean)
    .join("");

  const loading = items.isPending;
  /** Nothing is known about the others, so the list is not empty. */
  const failed = !items.data && items.error;
  const unfold = isFolded && (
    <Hint label="Show the list">
      <Button
        data-fold="show"
        variant="ghost"
        size="icon"
        aria-label="Show the list"
        className="-ml-2 text-muted-foreground"
        onClick={() => foldWith(false)}
      >
        <PanelLeftOpen />
      </Button>
    </Hint>
  );
  return (
    <Shell hideHeader={detail} self={shell}>
      <main
        ref={main}
        {...watching}
        // While the line between the two is dragged, these are changed without React.
        data-folded={isFolded ? "" : undefined}
        style={{ "--split": widths[view] && `${widths[view]}rem` } as CSSProperties}
        className={cn(
          "relative data-splitting:select-none data-splitting:[&_iframe]:pointer-events-none grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)]",
          !detail && "small:flex-none small:grid-rows-[auto]",
          view === "list"
            ? "two:grid-cols-[clamp(16rem,var(--split,clamp(18rem,34%,27rem)),100%_-_24rem)_minmax(0,1fr)]"
            : "two:grid-cols-[minmax(0,1fr)_clamp(20rem,var(--split,clamp(20rem,30%,25rem)),100%_-_18rem)]",
          "two:data-folded:grid-cols-[0_minmax(0,1fr)]",
        )}
      >
        <h1 className="sr-only">Library</h1>
        <section
          ref={side}
          data-scroll
          data-fades=""
          aria-label="Pages"
          data-part="side"
          className={cn(
            // With text twice as large, the tools would leave no room for the list if they stayed.
            "@container flex min-h-0 flex-col bg-side tight:overflow-auto small:overflow-visible two:in-data-folded:hidden",
            detail && "max-two:hidden",
          )}
        >
          <div className="flex shrink-0 flex-wrap items-center gap-x-2 px-4 pt-3 pb-1.5 @3xl:pb-3">
            <SearchField
              input={search}
              label="Search your library"
              onReach={() => isFolded && setFolded(false)}
              value={query}
              onChange={(next) => change(seek(look, { query: next }))}
              onLeave={() => {
                const first = list.current?.querySelector<HTMLElement>("[data-item]");
                if (!first) return;
                focusItem(first);
                show(first.dataset.item ?? "");
              }}
              className="w-0 flex-1 max-[18rem]:basis-full @3xl:max-w-72"
            />
            <ToggleGroup
              aria-label="Layout"
              variant="outline"
              spacing={0}
              className="bg-background max-[18rem]:mt-2"
              value={[view]}
              onValueChange={([next]) => next && setView(next as View)}
            >
              <ToggleGroupItem value="list" tabIndex={view === "list" ? 0 : -1} aria-label="List">
                <List />
              </ToggleGroupItem>
              <ToggleGroupItem
                value="grid"
                tabIndex={view === "grid" ? 0 : -1}
                aria-label="Thumbnails"
              >
                <LayoutGrid />
              </ToggleGroupItem>
            </ToggleGroup>
            <div className="-mx-2.5 mt-1.5 flex basis-[calc(100%+1.25rem)] flex-wrap items-center @3xl:mx-0 @3xl:mt-0 @3xl:flex-1 @3xl:basis-0">
              <Choice
                label="Show"
                value={filter}
                on={filter !== ALL}
                onChange={(next) => change(seek(look, { filter: next }))}
                align="start"
              >
                {counts.map(([name, count]) => (
                  <DropdownMenuRadioItem key={name} value={name} closeOnClick>
                    {name}
                    <span className="ml-auto text-muted-foreground tabular-nums">{count}</span>
                  </DropdownMenuRadioItem>
                ))}
              </Choice>
              {/* Who sees the list sees what a search did to it. */}
              <span role="status" className="sr-only">
                {items.data && `${narrowed ? `${found.length} of ` : ""}${all.length} pages`}
              </span>
              <Choice
                label="Sort by"
                value={order}
                icon={<ArrowDownUp />}
                on={order !== LAST}
                onChange={(next) => change({ order: next })}
                align="end"
              >
                {Object.keys(ORDERS).map((name) => (
                  <DropdownMenuRadioItem key={name} value={name} closeOnClick>
                    {name}
                  </DropdownMenuRadioItem>
                ))}
              </Choice>
              <Hint label="Hide the list">
                <Button
                  data-fold="hide"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Hide the list"
                  className="mr-1 text-muted-foreground max-two:hidden"
                  disabled={!canFold}
                  onClick={() => foldWith(true)}
                >
                  <PanelLeftClose />
                </Button>
              </Hint>
            </div>
          </div>
          {loading
            ? hadTags() && <TagRowPlaceholder />
            : // Also when nothing with a tag was found, so that the list stays in place.
              (tag !== null || hasTags) && (
                <TagRow
                  tags={tags}
                  value={tag}
                  asked={asked}
                  onChange={chooseTag}
                  menu={TagMenu}
                  action={
                    // For guests the server refuses it, as they have few pages.
                    tag !== null &&
                    !isGuest && (
                      <RenameTag
                        {...{ tag, items: all, known: uses }}
                        follow={followTag}
                        onSavedAgain={noteRetagged}
                      />
                    )
                  }
                />
              )}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys come from the items inside. */}
          <div
            ref={list}
            data-scroll
            data-fades=""
            onKeyDown={move}
            className="min-h-0 flex-1 overflow-auto px-2 pt-1 pb-3 tight:flex-none tight:overflow-visible"
          >
            {selected && !listed && items.data && (
              // The only place that says which one is open.
              <p className="px-2 pb-2 text-[0.8125rem] break-words text-muted-foreground max-two:hidden">
                “{selected.title}” is open, but isn’t in this list.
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
              <ListPlaceholder view={view} />
            ) : failed ? (
              <Failure error={failed} retry={() => items.refetch()} />
            ) : all.length === 0 ? (
              <Message
                icon={<FileX />}
                title="Your library is empty"
                text="The next page your agent saves appears here."
              />
            ) : found.length === 0 ? (
              <Message
                icon={<SearchX />}
                title={text ? `Nothing found for “${text}”${place}` : `Nothing${place}`}
                text={
                  !text
                    ? "Your other pages are still here."
                    : elsewhere === 0
                      ? "No page has it in its title, summary, tags or ID."
                      : elsewhere === 1
                        ? "One other page matches."
                        : `${elsewhere} other pages match.`
                }
              >
                <Button
                  data-way-out
                  variant="outline"
                  onClick={() => {
                    change({ ...EVERYTHING, query: elsewhere ? query : "" });
                    search.current?.focus();
                  }}
                >
                  {text && elsewhere ? "Search all pages" : "Show all pages"}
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
                {found.map((item, i) => (
                  <li key={item.id} className="@container min-w-0">
                    <button
                      type="button"
                      data-item={item.id}
                      aria-current={item.id === openId || undefined}
                      tabIndex={item.id === openId || (!listed && i === 0) ? 0 : -1}
                      onClick={() => {
                        // On a narrow screen the item covers the list, so "back" has to return here.
                        open(item.id, { replace: !NARROW.matches });
                      }}
                      onDoubleClick={() => read(item)}
                      onKeyDown={(event) => {
                        // On a wide screen it is shown already, so the next step is to open it.
                        if (event.key !== "Enter" || item.id !== openId || NARROW.matches) return;
                        event.preventDefault();
                        read(item);
                      }}
                      className={cn(
                        "group w-full rounded-lg text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring two:aria-[current]:bg-accent",
                        view === "grid"
                          ? "flex h-full flex-col gap-2 p-2"
                          : "flex items-center gap-3 p-2",
                      )}
                    >
                      <Row {...{ item, view, text, tag }} date={day(touched(item))} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Takes no room of its own, and begins where the second column does. */}
        <div className="absolute inset-y-0 left-0 col-start-2 max-two:hidden">
          <Splitter
            box={main}
            start={side}
            keeps={view === "list" ? "start" : "end"}
            onChange={setWidth}
            isFolded={isFolded}
            onFold={canFold ? setFolded : undefined}
            label="Width of the list"
          />
        </div>

        <section
          aria-label="Selected page"
          data-part="panel"
          // From the first touch on, this page is meant, whatever the list shows next.
          onFocusCapture={pin}
          onClickCapture={pin}
          className={cn(
            "min-h-0 min-w-0 two:col-start-2 two:border-l two:in-data-folded:border-l-0",
            !detail && "max-two:hidden",
          )}
        >
          {selected ? (
            <ItemPanel
              key={selected.id}
              item={selected}
              picked={version}
              versions={versions}
              isComplete={isComplete}
              isAsking={detailed.isFetching}
              failure={detailed.error}
              retry={() => detailed.refetch()}
              onTitle={setHeading}
              onUse={() => pinned.current()}
              // On a phone it leads back to the list, whichever tag that is about.
              tag={narrow || isFolded ? undefined : tag}
              // Of all items, so not next to the numbers of what is looked for.
              uses={text || filter !== ALL ? null : uses}
              allTags={uses}
              retagged={retagged.get(selected.id)}
              onTag={pickTag}
              isLarge={isLarge}
              setLarge={setLarge}
              unfold={unfold}
              remove={() => {
                const at = found.findIndex((item) => item.id === selected.id);
                const next = found[at + 1] ?? found[at - 1];
                select(next?.id ?? null);
                close();
                forget(selected.id);
                focusSelected();
              }}
              back={
                <div className="min-w-10 flex-1 two:hidden">
                  <Button variant="ghost" className="-ml-2 max-w-full" onClick={close}>
                    {/* Where there is no room for the word, it goes to a second line, which is cut off. */}
                    <span className="flex h-5 min-w-4 flex-wrap items-center gap-x-1.5 overflow-hidden leading-5">
                      <ChevronLeft />
                      <span>Library</span>
                    </span>
                  </Button>
                </div>
              }
            />
          ) : loading || detailed.isFetching ? (
            <PanelPlaceholder {...{ isLarge, unfold }} />
          ) : (
            <div className="grid h-full place-content-center justify-items-center gap-4 p-6 text-center text-muted-foreground">
              {isGone(detailed.error) ? (
                <p tabIndex={-1} data-heading className="outline-none">
                  This page doesn’t exist. It may have been deleted.
                </p>
              ) : (
                detailed.error && (
                  <Failure error={detailed.error} retry={() => detailed.refetch()} />
                )
              )}
              <Button variant="outline" className="two:hidden" onClick={close}>
                <ChevronLeft />
                Library
              </Button>
            </div>
          )}
        </section>
      </main>
    </Shell>
  );
}

type RowProps = {
  item: ItemSummary;
  view: View;
  text: string;
  tag: string | null;
  date: string;
};

/** Only the button around it changes when the selection moves. The date can change at midnight. */
const Row = memo(function Row({ item, view, text, tag, date }: RowProps) {
  return (
    <>
      {view === "grid" ? (
        <Picture
          url={item.thumbnailUrl}
          hasTray
          className="aspect-[8/5] w-full rounded-md flat:aspect-[3/1] transition-colors group-hover:group-not-aria-[current]:bg-accent two:group-aria-[current]:outline-2 two:group-aria-[current]:outline-foreground"
        />
      ) : (
        <Picture
          url={item.thumbnailUrl}
          className="h-10 w-16 shrink-0 rounded-sm max-[14rem]:hidden"
        />
      )}
      <span
        className={cn(
          "flex min-w-0 flex-1 flex-col self-start",
          view === "grid" && "w-full gap-0.5 px-0.5",
        )}
      >
        <span
          title={item.title}
          className={cn(
            "leading-5 font-medium",
            view === "grid" ? "line-clamp-2 break-words" : "truncate",
          )}
        >
          <Marked text={item.title} query={text} />
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          <State item={item} narrow={view === "list"} query={text} />
          {/* "Draft" in front of a date says when it was saved, otherwise it follows. */}
          <span
            title={`${draftIsNewer(item) ? "Draft saved" : "Published"} ${date}, ${clock(touched(item))}`}
            className={cn(
              "fact shrink-0 text-muted-foreground max-[14rem]:shrink",
              view === "list" && "ml-auto",
            )}
          >
            {draftIsNewer(item) && (
              <>
                <span className="font-sans text-[0.8125rem] leading-none font-medium tracking-normal text-brand">
                  <Marked text="Draft" query={text} />
                </span>{" "}
              </>
            )}
            {date}
            {draftAt(item) && !draftIsNewer(item) && (
              <>
                {" · "}
                <span className="font-sans text-[0.8125rem] leading-none font-medium tracking-normal text-brand">
                  <Marked text="Draft" query={text} />
                </span>
              </>
            )}
          </span>
        </span>
        {(text || tag !== null) && <Reason item={item} query={text} tag={tag} />}
      </span>
    </>
  );
});

type ChoiceProps = {
  label: string;
  value: string;
  /** Stands for the value, which then only the menu shows. */
  icon?: ReactNode;
  /** It is not what the list starts with. */
  on?: boolean;
  onChange: (value: string) => void;
  align: "start" | "end";
  children: ReactNode;
};

function Choice({ label, value, icon, on, onChange, align, children }: ChoiceProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={icon ? "icon-sm" : "sm"}
            aria-label={`${label}: ${value}`}
            className={cn(
              // In line with the buttons above it.
              icon ? "ml-auto max-two:mr-1" : "text-[0.8125rem]",
              on ? "font-medium" : "font-normal text-muted-foreground",
            )}
          />
        }
      >
        {icon ?? (
          <>
            {value}
            <ChevronDown />
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-44">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {children}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
