import {
  type ItemSummary,
  type PreviewTarget,
  type ShareResult,
  type VersionSummary,
  type Visibility,
  WORK_SANDBOX,
} from "@keepstuff/core";
import { useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import {
  ArrowUpRight,
  Code,
  Ellipsis,
  FileX,
  Fingerprint,
  Link2,
  Maximize2,
  Minimize2,
  Pencil,
  Plus,
  Smartphone,
  Trash2,
  Wrench,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { isUnauthorized } from "../api.ts";
import { PageLink } from "../components/button-link.tsx";
import { Confirm, type Question } from "../components/confirm.tsx";
import { copy } from "../components/copy.tsx";
import { CopyButton } from "../components/copy-button.tsx";
import { RetryButton } from "../components/failure.tsx";
import { useFocused } from "../components/focused.ts";
import { Hint } from "../components/hint.tsx";
import { Swap } from "../components/news.tsx";
import { Page, RENEW_LIMIT_MS } from "../components/page-frame.tsx";
import { usePlace } from "../components/place.ts";
import { useNarrow } from "../components/screen.ts";
import { isFree, TagEditor } from "../components/tag-editor.tsx";
import { pagesOf, TAG, TagText } from "../components/tags.tsx";
import { Button } from "../components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.tsx";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select.tsx";
import { Skeleton } from "../components/ui/skeleton.tsx";
import { inAttribute } from "../html.ts";
import {
  draftAt,
  draftTagsOf,
  isShared,
  LATE,
  latestOf,
  nameOf,
  newsOf,
  RETAGGED,
  type Shown,
  searchFor,
  targetOf,
  titleOf,
  VISIBILITY,
} from "../library.ts";
import { refresh, useGuest, useMaintenance } from "../queries.ts";
import { day, exact, inline, moment } from "../time.ts";
import {
  deleteQuestion,
  restoreQuestion,
  shareQuestion,
  unshareQuestion,
} from "./item-questions.tsx";
import { VersionMenu } from "./version-menu.tsx";

type Props = {
  item: ItemSummary;
  /** Which one the address asks for. Without it, new versions are shown as they come. */
  picked: Shown | null;
  versions: readonly VersionSummary[] | undefined;
  /** All of them are there. If not, `failure` may say why. */
  isComplete: boolean;
  /** The answer may know of a later draft. */
  isAsking: boolean;
  failure: Error | null;
  retry: () => void;
  back: ReactNode;
  remove: () => void;
  /** What the page on screen is called, which may be an older one for a while. */
  onTitle: (title: string) => void;
  /** Somebody works with the page in the preview, so it has to stay the one that is open. */
  onUse: () => void;
  /** The one that the list is about. Undefined where the list cannot be seen. */
  tag: string | null | undefined;
  /** How many items have each tag, if that is to be told. */
  uses: ReadonlyMap<string, number> | null;
  /** The same for all items, whatever is looked for. The most used one comes first. */
  allTags: ReadonlyMap<string, number>;
  /** From which revision of its draft to which one only a tag was renamed here. */
  retagged: { readonly first: number; readonly last: number } | undefined;
  /** Shows what else has it. */
  onTag: (tag: string) => void;
  /** The preview has all the room there is, and nothing is shown below it. */
  isLarge: boolean;
  setLarge: (isLarge: boolean) => void;
};

/** Goes for the next page as well, so that one after the other can be looked at. */
let lastNarrow = false;
/**
 * The room for a page as on a phone, in the space that a wide page has. Not in a panel where that is
 * hardly any wider.
 */
const PHONE = {
  room: "@md:flex @md:justify-center @md:bg-muted",
  page: "@md:box-content @md:aspect-auto @md:w-[390px] @md:border-x",
  height: "@md:h-[clamp(20rem,100dvh-14rem,44rem)]",
};

/** Where there is no page to show. */
const INSTEAD =
  "grid place-content-center justify-items-center gap-2 bg-side p-4 text-center text-muted-foreground";

/** What the line about the version only says where it has a row of its own, with enough room. */
const LONG = "hidden @md:inline row:hidden";

/** Only its icon and what it says. The button to open the page is the one with a ground. */
const QUIET = "text-muted-foreground aria-pressed:bg-accent aria-pressed:text-brand";

const isSame = (one: PreviewTarget, other: PreviewTarget) =>
  one.type === other.type && one.number === other.number;

/** Embeds a fixed version, so an article keeps showing what it was written about. */
function embedCode(url: string, title: string): string {
  return `<iframe src="${url}" title="${inAttribute(title)}" loading="lazy" sandbox="${WORK_SANDBOX}" referrerpolicy="no-referrer" style="width:100%;height:640px;border:0"></iframe>`;
}

export function ItemPanel({
  item,
  picked,
  versions,
  isComplete,
  isAsking,
  failure,
  retry,
  back,
  remove,
  onTitle,
  onUse,
  tag,
  uses,
  allTags,
  retagged,
  onTag,
  isLarge,
  setLarge,
}: Props) {
  const navigate = useNavigate();
  const draft = draftAt(item);
  const draftTags = draftTagsOf(item);
  const { latestVersion, visibility } = item;
  const latest = latestOf(item);
  const shown = picked ?? latest;
  const known =
    shown === latest ||
    (shown === "draft" ? draft : versions?.some((one) => one.version === shown));
  /** Asked for by its address, but never there or not any more. */
  const gone = !known && (shown === "draft" || isComplete);
  const setPicked = (next: Shown | null) =>
    navigate({
      to: "/artifact/$id",
      params: { id: item.id },
      search: searchFor(next === latest ? null : next),
      replace: true,
      state: true, // Still knows that it was opened from the list.
    });
  /** Says under the title what is in the preview, and what else there is. */
  const bar = useRef<HTMLDivElement>(null);
  /** For the buttons in the bar, which are replaced by others when they are used. */
  const pickInBar = (next: Shown | null) => {
    setPicked(next);
    setTimeout(() => (bar.current?.querySelector<HTMLElement>("button") ?? bar.current)?.focus());
  };
  const frozen = useMaintenance();
  const isGuest = !!useGuest();
  const pane = useRef<HTMLElement>(null);
  const [focused, watching] = useFocused(pane);
  // What somebody else publishes or saves may take away the button that had the focus.
  useLayoutEffect(() => {
    if (focused()?.isConnected === false) bar.current?.focus({ preventScroll: true });
  });
  usePlace(pane, "item", item.id);
  // Keeps whatever has the focus clear of the header, whose height depends on the title.
  useEffect(() => {
    const box = pane.current;
    const head = box?.querySelector("header");
    if (!box || !head) return;
    const watch = new ResizeObserver(() => {
      const covers = getComputedStyle(head).position === "sticky";
      box.style.scrollPaddingBottom = "16px";
      box.style.scrollPaddingTop = `${covers ? head.offsetHeight + 16 : 16}px`;
    });
    watch.observe(head);
    return () => watch.disconnect();
  }, []);
  const content = useRef<HTMLDivElement>(null);
  // Never gets shorter again: below the preview there may soon be less than before, and with the end
  // in view everything would then move down.
  useEffect(() => {
    const box = content.current;
    if (!box) return;
    let size = "";
    const watch = new ResizeObserver(() => {
      // As narrow as on a phone, the preview is as high as the window allows.
      const now = `${box.offsetWidth} ${lastNarrow && pane.current?.offsetHeight}`;
      if (now !== size) box.style.minHeight = "";
      size = now;
      box.style.minHeight = `${box.offsetHeight}px`;
    });
    watch.observe(box);
    if (pane.current) watch.observe(pane.current);
    return () => watch.disconnect();
  }, []);
  /** After there was more in it for a while, which is over. */
  const shrink = () => {
    if (!content.current) return;
    content.current.style.minHeight = "";
    content.current.style.minHeight = `${content.current.offsetHeight}px`;
  };
  /** The preview comes first, right below the header. */
  const reveal = () => pane.current?.scrollTo(0, 0);
  const land = () => {
    reveal();
    bar.current?.focus({ preventScroll: true });
  };
  const rest = () => bar.current;
  const pickInMenu = (next: Shown) => {
    setPicked(next);
    setHeld(null);
    reveal();
  };
  const [question, setQuestion] = useState<(Question & { about?: ItemSummary }) | null>(null);
  /** Asked for by its number, also if that is the latest one: links then go on leading there. */
  const fixed = picked !== null && !(picked === "draft" && latest === "draft");
  const shared = isShared(item);
  /** Why nobody else can be chosen. Said in the list, where somebody looks for it. */
  const accessNote = isGuest
    ? "Sharing is for the owner of this site."
    : frozen
      ? "During maintenance you can only stop sharing."
      : latestVersion === 0 && "Ask your agent to publish this draft before you share it.";
  const showing = versions?.find((one) => one.version === shown);
  const at =
    shown === "draft" ? draft : (showing?.publishedAt ?? (fixed ? null : item.publishedAt));
  const title = titleOf(item, versions, shown);
  // What is published or saved meanwhile must not take away what somebody reads or does in there.
  const target = targetOf(item, shown);
  const now = { shown, target, at, title };
  /** What the preview has shown since it could be seen. */
  const [held, setHeld] = useState<typeof now | null>(null);
  /** Only when another page takes its place. */
  const leaveFor = (next: PreviewTarget) =>
    setHeld((held) => (held && isSame(held.target, next) ? held : null));
  // biome-ignore lint/correctness/useExhaustiveDependencies: another one was asked for.
  useEffect(() => leaveFor(target), [picked]);
  const isBehind = !!held && (gone || !isSame(held.target, target));
  const lost = gone && !isBehind;
  /** The preview that is to give way as soon as it is known what is there now. */
  const [leaving, setLeaving] = useState<typeof held>(null);
  const isUpdating = isBehind && leaving === held;
  const offered = gone ? latest : shown;
  // Of a draft there is only the latest, so one that is about to be replaced may not open any more.
  const isReady = !isAsking || offered !== "draft";
  const update = () => {
    setLeaving(null);
    if (gone) setPicked(null);
    setHeld(null);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: with what is known by then.
  useEffect(() => {
    if (!leaving) return;
    // Something else was opened meanwhile.
    if (!isUpdating) return setLeaving(null);
    if (isReady) return update();
    const late = setTimeout(() => {
      setLeaving(null);
      toast.error("The page couldn’t be loaded. Try again.");
      // Or the next try would wait for the same answer.
      refresh();
    }, RENEW_LIMIT_MS);
    return () => clearTimeout(late);
  }, [leaving, isUpdating, isReady]);
  const seen = isBehind ? held : now;
  const [again, setAgain] = useState<(() => void) | null>(null);
  /** Both take away the button that was pressed. */
  const inBar = (label: string, act: () => void, busy = false) => (
    <Button
      size="sm"
      variant="outline"
      className="dark:bg-background"
      aria-disabled={busy || undefined}
      onClick={() => {
        act();
        bar.current?.focus();
      }}
    >
      {label}
    </Button>
  );
  const isDraftOf = ({ type, number }: PreviewTarget) =>
    !!retagged && type === "draft" && number >= retagged.first && number <= retagged.last;
  /** What the bar says instead. */
  const news = frozen
    ? null
    : isBehind
      ? {
          text: isUpdating
            ? "Updating…"
            : !gone && isDraftOf(held.target) && isDraftOf(target)
              ? RETAGGED
              : newsOf(offered),
          button: inBar("Update", isReady ? update : () => setLeaving(held), isUpdating),
        }
      : again && !lost
        ? { text: LATE, button: inBar("Reload", again) }
        : null;
  useEffect(() => onTitle(seen.title), [onTitle, seen.title]);
  /** An older draft cannot be chosen any more. The one that is there would open the new one. */
  const marked = isBehind && seen.shown === "draft" ? null : seen.shown;
  /** The link that goes on showing the latest version, or the one that stays with this version. */
  const link = fixed ? showing?.versionUrl : item.shareUrl;

  /** What a deletion was refused for, which may be only the draft. */
  const about = question?.about;
  const isDraftNews =
    !!draft && about?.latestVersion === latestVersion && about.draftRevision !== item.draftRevision;
  const newer = isDraftNews ? "draft" : latest;
  const newest = targetOf(item, newer);
  /** Only on request, as the page in the preview starts over. */
  const showLatest = () => {
    flushSync(() => {
      setPicked(newer);
      leaveFor(newest);
    });
    land();
  };
  const isCostly = !!held && !isSame(held.target, newest);

  const restore = (number: number) => {
    const old = versions?.find((one) => one.version === number);
    if (!old) return;
    setQuestion({
      ...restoreQuestion(item, old),
      rest,
      refresh,
      // Before the question goes, so that the page behind it already shows the new version.
      done: () => {
        setPicked(null);
        setHeld(null);
        toast.success(`v${number} restored as v${latestVersion + 1}`);
      },
      after: land,
    });
  };

  /** Without a link, nothing has to stay with this version. As it is then, not when asked. */
  const unfix = useRef(() => {});
  useEffect(() => {
    unfix.current = () => picked === latest && setPicked(null);
  });

  const share = (next: Visibility) => {
    if (next === visibility) return;
    if (next === "private") {
      return setQuestion({
        ...unshareQuestion(item, () => {
          unfix.current();
          toast.success(`Private now: “${item.title}”`);
        }),
        rest,
        refresh,
      });
    }
    // Only the full list says what else would be open to others.
    if (!versions || !isComplete) return;
    const done = ({ shareUrl }: ShareResult) => {
      const copyLink = {
        // The button at the top may be copying an older version.
        label: !fixed ? "Copy link" : "Copy main link",
        onClick: () => {
          // The message goes, and its button with it.
          const place =
            pane.current?.querySelector<HTMLElement>("[data-slot=select-trigger]") ??
            document.querySelector<HTMLElement>("[data-item][aria-current], [data-heading], h1");
          place?.focus({ preventScroll: true });
          if (shareUrl) copy(shareUrl, "Link");
        },
      };
      const text = `${next === "public" ? "Public" : "Shared by link"} now: “${item.title}”`;
      toast.success(text, { action: copyLink });
    };
    setQuestion({
      ...shareQuestion(item, versions, next, done),
      rest,
      refresh,
    });
  };

  const [isNarrow, setNarrow] = useState(lastNarrow);
  /** The page in the preview goes on as it is, only in another size. */
  const resize = () => {
    lastNarrow = !isNarrow;
    flushSync(() => setNarrow(lastNarrow));
    shrink();
    // On a low screen the header goes along, and with it the button that was pressed.
    reveal();
  };
  const enlarge = () => {
    flushSync(() => setLarge(!isLarge));
    shrink();
    reveal();
  };
  /** Of the page, and of what is there instead of it. */
  const size = isLarge ? "h-full w-full" : "aspect-[8/5] w-full";
  const pageSize = cn(size, isNarrow && PHONE.page, isNarrow && !isLarge && PHONE.height);
  const [isTagging, setTagging] = useState(false);
  const tagRow = useRef<HTMLDivElement>(null);
  const tagButton = useRef<HTMLButtonElement>(null);
  const closeTags = (saved: boolean) => {
    // Somebody may have gone on elsewhere while it was being saved.
    const isElsewhere = !tagRow.current;
    const goesBack = isFree(tagRow.current);
    flushSync(() => {
      setTagging(false);
      // The draft was saved again, and nothing is left of the one before.
      if (saved && latestVersion === 0) setHeld(null);
    });
    // As with many tags.
    shrink();
    if (goesBack) {
      tagButton.current?.focus({ preventScroll: true });
      tagButton.current?.scrollIntoView({ block: "nearest" });
    }
    // Next to another page it has to say which one it is about.
    if (saved) toast.success("Tags saved", isElsewhere ? { description: item.title } : undefined);
  };

  const askDelete = () =>
    setQuestion({
      ...deleteQuestion(item, isGuest),
      about: item,
      rest,
      refresh,
      done: () => {
        remove();
        toast.success(`Deleted: “${item.title}”`);
      },
    });

  const chip = (name: string) => (
    <li key={name} className="max-w-full">
      <Button
        data-tag
        variant="outline"
        size="xs"
        aria-pressed={tag === undefined ? undefined : name === tag}
        aria-description={pagesOf(uses?.get(name))}
        title={`${name === tag ? "Stop showing only pages" : "Show all pages"} tagged “${name}”`}
        // The whole name, as two may only differ at their end.
        className={cn(
          "h-auto min-h-6 max-w-full text-left text-[0.8125rem] leading-5 whitespace-normal",
          TAG,
        )}
        onClick={() => onTag(name)}
      >
        <TagText tag={name} count={uses?.get(name)} isOn={name === tag} className="min-w-0" />
      </Button>
    </li>
  );

  /**
   * Next to the list, this one stays as it is, with what somebody does in the preview. On a phone,
   * "back" is the easier way to return.
   */
  const opensTab = !useNarrow();
  /** The line about the version says which one it is, so the buttons never change. */
  const openName = picked === null ? undefined : `Open ${nameOf(shown).toLowerCase()}`;

  return (
    <article
      ref={pane}
      {...watching}
      data-scroll
      // No scroll bar, and no fade either, which would lie on the page in the preview.
      className={cn(
        "@container h-full overflow-auto [scrollbar-width:none] forced-colors:[scrollbar-width:thin]",
        isLarge && "flex flex-col",
      )}
    >
      <header className="sticky [@media(height<32rem)_or_(width<18rem)]:static top-0 z-10 shrink-0 border-b bg-background px-4">
        <div className="relative flex min-h-14 flex-wrap items-center gap-x-2 gap-y-2 py-3 two:gap-x-3 [reading-flow:flex-visual]">
          {back}
          {/*
           * On a phone the two share the row below the buttons, where there is no room for more. In a
           * narrow panel it has a row of its own, so that longer labels never wrap the buttons anew.
           */}
          <div className="max-two:order-1 flex basis-full flex-wrap items-center gap-2 two:@min-[23.75rem]:basis-auto">
            <h2
              tabIndex={-1}
              data-heading
              title={seen.title}
              // Next to the list, which has the name already, as nearly every page does itself.
              className="min-w-0 flex-1 basis-36 outline-none title break-words line-clamp-3 two:sr-only"
            >
              {seen.title}
            </h2>
            <Select value={visibility} onValueChange={(next) => next && share(next as Visibility)}>
              <SelectTrigger
                aria-label="Who can view"
                className="shrink-0 border-transparent hover:bg-foreground/8 aria-expanded:bg-foreground/8 max-two:-mr-2 two:-ml-2.5 dark:bg-transparent dark:hover:bg-foreground/8"
              >
                <SelectValue>
                  {(value: Visibility) => {
                    const { icon: Icon, name } = VISIBILITY[value];
                    return (
                      <>
                        <Icon className="text-muted-foreground" />
                        {name}
                      </>
                    );
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                align="start"
                alignItemWithTrigger={false}
                className="w-[min(18rem,var(--available-width))]"
              >
                <SelectGroup>
                  <SelectLabel>
                    Who can view
                    {accessNote && <span className="block font-normal">{accessNote}</span>}
                  </SelectLabel>
                  {Object.entries(VISIBILITY).map(([value, { icon: Icon, name, note }]) => (
                    <SelectItem
                      key={value}
                      value={value}
                      disabled={value !== "private" && (!!accessNote || !isComplete)}
                      className="py-1.5"
                    >
                      <span className="flex gap-2">
                        <Icon className="mt-0.5 text-muted-foreground" />
                        <span className="flex flex-col">
                          {name}
                          <span className="text-[0.8125rem] text-muted-foreground">{note}</span>
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <div
            ref={bar}
            tabIndex={-1}
            data-part="version"
            className={cn(
              // As high as with buttons, so nothing below moves when they come and go.
              "relative -mx-2 -mt-1 -mb-1.5 flex min-h-8 min-w-0 grow basis-full items-center rounded-md text-[0.8125rem] outline-none focus-visible:ring-2 focus-visible:ring-ring order-2 max-two:min-h-11 pointer-coarse:min-h-11",
              // With enough room for the longest labels it is between the others, in the same row.
              "row:order-none row:m-0 row:basis-0",
              shown === latest && !news ? "text-muted-foreground" : "bg-accent",
            )}
          >
            {/* With hardly any room, the news takes the whole bar. */}
            <span className={cn("flex shrink-0", news && "max-[18rem]:invisible")}>
              <VersionMenu
                item={item}
                versions={versions}
                seen={seen.shown}
                marked={marked}
                failed={!!failure}
                pick={pickInMenu}
              />
            </span>
            <Swap news={news} className="flex-1 pr-0.5 pl-1.5">
              <div className="flex flex-wrap items-center gap-x-2 row:flex-nowrap">
                <span role="status" className="row:truncate">
                  <span className="sr-only">{nameOf(seen.shown)} </span>
                  {lost && "Not available"}
                  {seen.at && !lost && (
                    <time
                      dateTime={seen.at}
                      title={exact(seen.at)}
                      className={cn("fact", seen.shown === "draft" && LONG)}
                    >
                      <span className={LONG}>
                        {seen.shown === "draft" ? "Saved" : "Published"} {inline(seen.at)}
                      </span>
                      {/* The menu has the exact time, so a narrow bar can stay on one line. */}
                      <span
                        className={cn(
                          "hidden @md:hidden",
                          shown === latest ? "@min-[22.5rem]:inline" : "@min-[26rem]:inline",
                          // Next to buttons only what fits for sure.
                          fixed ? "row:hidden" : "row:inline",
                        )}
                      >
                        {moment(seen.at)}
                      </span>
                      <span
                        className={cn(
                          shown === latest ? "@min-[22.5rem]:hidden" : "@min-[26rem]:hidden",
                          fixed && "row:inline",
                        )}
                      >
                        {day(seen.at)}
                      </span>
                    </time>
                  )}
                  {seen.shown === "draft" && !lost && (
                    <>
                      <span className={cn("fact", LONG)}>{" · "}</span>Only you
                      <span className="hidden @min-[32rem]:inline"> can see this</span>
                    </>
                  )}
                </span>
                <span
                  className={cn(
                    "ml-auto flex max-[14rem]:flex-wrap max-[14rem]:justify-end row:shrink-0 *:px-2",
                    // About what is said right before it.
                    shown === latest && "text-foreground row:ml-0",
                  )}
                >
                  {shown !== latest ? (
                    <>
                      {shown !== "draft" && !lost && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={frozen || !versions}
                          onClick={() => restore(shown)}
                        >
                          Restore…
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" onClick={() => pickInBar(null)}>
                        Back to {nameOf(latest)}
                      </Button>
                    </>
                  ) : fixed && shared ? (
                    // Asked for by its number, so the buttons above lead to this version for good.
                    <Button variant="ghost" size="sm" onClick={() => pickInBar(null)}>
                      Use main link
                    </Button>
                  ) : (
                    latestVersion > 0 &&
                    draft && (
                      <Button variant="ghost" size="sm" onClick={() => pickInBar("draft")}>
                        View draft
                      </Button>
                    )
                  )}
                </span>
              </div>
            </Swap>
          </div>
          <div className="flex max-w-full flex-wrap items-center gap-1 max-two:shrink-0 two:ml-auto">
            {/* Not where the preview is as narrow as that already, as on a phone. */}
            <Hint label="Phone view">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Phone view"
                aria-pressed={isNarrow}
                disabled={frozen || lost}
                className={cn(QUIET, "hidden @md:inline-flex")}
                onClick={resize}
              >
                <Smartphone />
              </Button>
            </Hint>
            {/* On a phone the page itself is the only thing that is larger. */}
            <Hint label="Large preview">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Large preview"
                aria-pressed={isLarge}
                className={cn(QUIET, "max-two:hidden")}
                onClick={enlarge}
              >
                {isLarge ? <Minimize2 /> : <Maximize2 />}
              </Button>
            </Hint>
            <DropdownMenu>
              <Hint label="More actions">
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="More actions"
                      className={QUIET}
                    />
                  }
                >
                  <Ellipsis />
                </DropdownMenuTrigger>
              </Hint>
              <DropdownMenuContent align="end" className="w-56">
                {isComplete && versions?.[0]?.versionUrl && (
                  <DropdownMenuItem
                    onClick={() => copy(versions[0]?.versionUrl ?? "", `Link to v${latestVersion}`)}
                  >
                    <Link2 />
                    Copy link to v{latestVersion}
                  </DropdownMenuItem>
                )}
                {isComplete && versions?.[0]?.versionUrl && (
                  <DropdownMenuItem
                    onClick={() =>
                      copy(embedCode(versions[0]?.versionUrl ?? "", item.title), "Embed code")
                    }
                  >
                    <Code />
                    Copy embed code for v{latestVersion}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => copy(item.id, "ID")}>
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
            {link && !gone && (
              <CopyButton
                key={link}
                text={link}
                label="Copy link"
                name={fixed ? `Copy link to v${shown}` : "Copy link"}
                quiet
                labelClass="two:@max-[31rem]:sr-only"
                className="two:@max-[31rem]:px-[7px]"
              />
            )}
            {frozen || gone ? (
              <Button disabled aria-label={openName} className="ml-1">
                Open
                {opensTab && <ArrowUpRight />}
              </Button>
            ) : (
              <PageLink
                item={item}
                version={picked}
                data-open
                aria-label={openName}
                className="ml-1"
                {...(opensTab && {
                  target: "_blank",
                  rel: "noopener",
                  title: "Opens in a new tab",
                })}
              >
                Open
                {opensTab && <ArrowUpRight />}
              </PageLink>
            )}
          </div>
        </div>
      </header>

      <div
        ref={content}
        className={cn(
          "flex flex-col",
          isLarge
            ? // Whatever height it had before.
              "min-h-64! flex-1"
            : "mx-auto max-w-[49rem] @6xl:max-w-[63rem] gap-5 p-4 two:px-6 two:pb-6",
        )}
      >
        <figure
          data-part="stage"
          className={isLarge ? "flex min-h-0 flex-1 flex-col" : "overflow-hidden rounded-lg border"}
        >
          {lost ? (
            <div className={cn(INSTEAD, size)}>
              <FileX className="size-6" strokeWidth={1.5} />
              <p>
                {shown === "draft"
                  ? "There is no draft of this page."
                  : `This page has no v${shown}.`}
              </p>
            </div>
          ) : frozen ? (
            <div className={cn(INSTEAD, size)}>
              <Wrench className="size-6" strokeWidth={1.5} />
              <p>Previews work again after the maintenance.</p>
            </div>
          ) : (
            <div
              data-part="preview"
              // Nobody should type in a page that is about to go.
              inert={isUpdating}
              className={cn("relative", isLarge && "min-h-0 flex-1", isNarrow && PHONE.room)}
            >
              <Page
                calm
                id={item.id}
                target={seen.target}
                onShow={() => !isBehind && setHeld(now)}
                onPress={onUse}
                onLate={(renew) => setAgain(() => renew)}
                title={`Preview of ${seen.title}`}
                className={cn("block bg-background", pageSize)}
                wait={<Skeleton className={cn("rounded-none", pageSize)} />}
                failed={(error, again) => (
                  <div
                    className={cn(
                      "grid place-content-center justify-items-center gap-3 bg-side p-4 text-center",
                      size,
                    )}
                  >
                    <p className="text-muted-foreground">
                      {isUnauthorized(error)
                        ? "Your sign-in has expired."
                        : "The preview couldn’t be loaded."}
                    </p>
                    <RetryButton
                      error={error}
                      retry={() => {
                        again();
                        bar.current?.focus();
                      }}
                    />
                  </div>
                )}
              />
            </div>
          )}
        </figure>

        <div ref={tagRow} className={cn("flex flex-col gap-3", isLarge && "hidden")}>
          {item.summary && <p className="max-w-prose leading-6">{item.summary}</p>}
          {isTagging ? (
            <TagEditor item={item} known={allTags} close={closeTags} />
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              {item.tags.length > 0 && (
                <ul aria-label="Tags" className="contents">
                  {item.tags.map(chip)}
                </ul>
              )}
              <Button
                ref={tagButton}
                variant="ghost"
                size="xs"
                disabled={frozen}
                aria-label={item.tags.length > 0 ? "Edit tags" : undefined}
                className={cn(
                  "text-[0.8125rem] text-muted-foreground",
                  // In line with the text above.
                  item.tags.length === 0 && "-ml-1.5",
                )}
                onClick={() => setTagging(true)}
              >
                {item.tags.length > 0 ? <Pencil /> : <Plus />}
                {item.tags.length > 0 ? "Edit" : "Add tags"}
              </Button>
            </div>
          )}
          {draftTags.length > 0 && (
            <ul aria-label="Tags in the draft" className="flex flex-wrap items-center gap-1.5">
              <li aria-hidden className="text-[0.8125rem] text-muted-foreground">
                In the draft:
              </li>
              {draftTags.map(chip)}
            </ul>
          )}
        </div>

        {!isComplete && failure && (
          <p
            role="alert"
            className={cn("flex flex-wrap items-center gap-x-3 gap-y-1", isLarge && "hidden")}
          >
            <span className="text-muted-foreground">
              {isUnauthorized(failure)
                ? "Your sign-in has expired."
                : "The versions couldn’t be loaded."}
            </span>
            <RetryButton error={failure} retry={retry} size="sm" />
          </p>
        )}
      </div>
      <Confirm
        question={question}
        close={() => setQuestion(null)}
        showLatest={showLatest}
        latestNote={isCostly && "The page in the preview starts over then."}
      />
    </article>
  );
}
