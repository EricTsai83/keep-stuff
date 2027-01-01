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
  Code,
  Ellipsis,
  FileX,
  Fingerprint,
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
import { Line } from "../components/placeholder.tsx";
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
  SelectItem,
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
import { History } from "./item-history.tsx";
import {
  deleteQuestion,
  restoreQuestion,
  shareQuestion,
  unshareQuestion,
} from "./item-questions.tsx";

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
};

/** Goes for the next page as well, so that one after the other can be looked at. */
let lastNarrow = false;
/**
 * The room for a page as on a phone, in the space that a wide page has. Not in a narrow panel, whose
 * header has no room for the button.
 */
const PHONE = {
  room: "@min-[40rem]:flex @min-[40rem]:justify-center @min-[40rem]:bg-muted",
  page: "@min-[40rem]:box-content @min-[40rem]:aspect-auto @min-[40rem]:h-[clamp(20rem,100dvh-14rem,44rem)] @min-[40rem]:w-[390px] @min-[40rem]:border-x",
};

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
  const bar = useRef<HTMLElement>(null);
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
  const restored = usePlace(pane, "item", item.id);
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
  /** Brings the preview into view, and says whether that was needed. */
  const reveal = () => {
    const box = pane.current;
    const line = bar.current;
    if (!box || !line) return false;
    const { top, bottom } = box.getBoundingClientRect();
    const own = line.getBoundingClientRect();
    const head = box.querySelector("header")?.getBoundingClientRect().bottom ?? top;
    if (own.top >= Math.max(top, head) + 80 && own.bottom <= bottom) return false;
    line.parentElement?.scrollIntoView({ block: "start" });
    // On a low screen the bar matters more than the top of the page.
    const below = line.getBoundingClientRect().bottom - bottom;
    if (below > 0) box.scrollTop += below + 8;
    return true;
  };
  const land = () => {
    reveal();
    bar.current?.focus({ preventScroll: true });
  };
  const rest = () => bar.current;
  // The address may ask for a version, which should then be in view from the start.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the item appears.
  useEffect(() => {
    if (picked !== null && !restored.current) reveal();
  }, []);
  /** From the history, which may be far below the preview. The focus goes along then. */
  const pickInHistory = (next: Shown | null) => {
    // The bar has to have its new words before it can be measured.
    flushSync(() => {
      setPicked(next);
      // The latest one is picked already when the page in the preview is behind it.
      if (next !== marked) setHeld(null);
    });
    if (!reveal()) return null;
    bar.current?.focus({ preventScroll: true });
    return bar.current;
  };
  const [question, setQuestion] = useState<(Question & { about?: ItemSummary }) | null>(null);
  /** Asked for by its number, also if that is the latest one: links then go on leading there. */
  const fixed = picked !== null && !(picked === "draft" && latest === "draft");
  const shared = isShared(item);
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
  /** An older draft is not in the history any more. The one that is there would open the new one. */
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
    reveal();
    // On a low screen the header goes along, and with it the button that was pressed.
    const box = pane.current;
    const head = box?.querySelector("header");
    if (!box || !head) return;
    if (head.getBoundingClientRect().top < box.getBoundingClientRect().top - 1) box.scrollTop = 0;
  };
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

  // Also as long as it cannot be pressed, so that the header keeps its height.
  const open = `Open${picked === null ? "" : ` ${nameOf(shown).toLowerCase()}`}`;

  return (
    <article
      ref={pane}
      {...watching}
      data-scroll
      className="@container h-full overflow-auto [scrollbar-gutter:stable] [scrollbar-width:thin]"
    >
      <header className="sticky [@media(height<32rem)]:static top-0 z-10 border-b bg-background px-4 two:px-6">
        <div className="mx-auto flex min-h-14 max-w-[46rem] @6xl:max-w-[60rem] flex-wrap items-center gap-x-2 gap-y-2 py-3 two:gap-x-4">
          {back}
          <h2
            tabIndex={-1}
            data-heading
            title={seen.title}
            className="min-w-0 basis-full outline-none two:@min-[36rem]:flex-1 title break-words line-clamp-3 max-two:order-1 max-two:basis-full"
          >
            {seen.title}
          </h2>
          {/* The width is that of the longest labels, so another version never wraps the title anew. */}
          <div
            className={cn(
              "flex max-w-full flex-wrap gap-2 max-two:shrink-0 two:@min-[36rem]:justify-end",
              shared
                ? "two:@min-[36rem]:min-w-[16.5rem] two:@min-[40rem]:min-w-[19rem]"
                : "two:@min-[36rem]:min-w-32 two:@min-[40rem]:min-w-42",
            )}
          >
            {frozen || gone ? (
              <Button disabled>{open}</Button>
            ) : (
              <PageLink item={item} version={picked} data-open>
                {open}
              </PageLink>
            )}
            {link && !gone && (
              <CopyButton
                key={link}
                text={link}
                label={fixed ? `Copy v${shown} link` : "Copy link"}
                className={fixed ? "max-two:[&_svg]:hidden" : ""}
              />
            )}
            {/* Not in a narrow panel. On a phone the preview is as narrow as that already. */}
            <Hint label="Phone view">
              <Button
                variant="outline"
                size="icon"
                aria-label="Phone view"
                aria-pressed={isNarrow}
                disabled={frozen || lost}
                className="hidden aria-pressed:bg-accent aria-pressed:text-brand dark:aria-pressed:bg-accent @min-[40rem]:inline-flex"
                onClick={resize}
              >
                <Smartphone />
              </Button>
            </Hint>
            <DropdownMenu>
              <Hint label="More actions">
                <DropdownMenuTrigger
                  render={<Button variant="outline" size="icon" aria-label="More actions" />}
                >
                  <Ellipsis />
                </DropdownMenuTrigger>
              </Hint>
              <DropdownMenuContent align="end" className="w-56">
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
          </div>
        </div>
      </header>

      <div
        ref={content}
        className="mx-auto flex max-w-[49rem] @6xl:max-w-[63rem] flex-col gap-5 p-4 two:px-6 two:pb-6"
      >
        <section className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-36">
            <h3 className="font-medium">Who can view</h3>
            <p id="access-note" className="text-[0.8125rem] text-muted-foreground">
              {isGuest
                ? "Only you. Sharing is for the owner of this site."
                : frozen
                  ? "During maintenance you can only stop sharing. Opening, restoring and deleting wait too."
                  : latestVersion === 0
                    ? "Only you. Ask your agent to publish this draft before you share it."
                    : seen.shown === "draft"
                      ? "This setting is for published versions. Only you can see the draft."
                      : `${VISIBILITY[visibility].note}${shared ? " The main link always shows the latest version." : ""}`}
            </p>
          </div>
          {!isGuest && (
            <Select
              value={visibility}
              onValueChange={(next) => next && share(next as Visibility)}
              disabled={latestVersion === 0}
            >
              <SelectTrigger
                aria-label="Who can view"
                aria-describedby="access-note"
                className="shrink-0 max-[16rem]:w-full"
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
                align="end"
                alignItemWithTrigger={false}
                className="min-w-[min(18rem,var(--available-width))]"
              >
                {Object.entries(VISIBILITY).map(([value, { icon: Icon, name, note }]) => (
                  <SelectItem
                    key={value}
                    value={value}
                    disabled={value !== "private" && (frozen || !isComplete)}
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
              </SelectContent>
            </Select>
          )}
        </section>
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
          ) : frozen ? (
            <div className="grid aspect-[8/5] w-full place-content-center justify-items-center gap-2 bg-side p-4 text-center text-muted-foreground">
              <Wrench className="size-6" strokeWidth={1.5} />
              <p>Previews work again after the maintenance.</p>
            </div>
          ) : (
            <div
              data-part="preview"
              // Nobody should type in a page that is about to go.
              inert={isUpdating}
              className={cn("relative", isNarrow && PHONE.room)}
            >
              <Page
                calm
                id={item.id}
                target={seen.target}
                onShow={() => !isBehind && setHeld(now)}
                onPress={onUse}
                onLate={(renew) => setAgain(() => renew)}
                title={`Preview of ${seen.title}`}
                className={cn("block aspect-[8/5] w-full bg-background", isNarrow && PHONE.page)}
                wait={
                  <Skeleton
                    className={cn("aspect-[8/5] w-full rounded-none", isNarrow && PHONE.page)}
                  />
                }
                failed={(error, again) => (
                  <div className="grid aspect-[8/5] w-full place-content-center justify-items-center gap-3 bg-side p-4 text-center">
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
          <figcaption
            ref={bar}
            tabIndex={-1}
            className={cn(
              // As high as with buttons, so nothing below moves when they come and go.
              "flex min-h-[calc(2.5rem+1px)] items-center border-t max-two:min-h-[calc(3.25rem+1px)] pointer-coarse:min-h-[calc(3.25rem+1px)] py-1.5 pr-1 pl-3 text-[0.8125rem] outline-none focus-visible:rounded-b-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              shown === latest && !news ? "bg-side text-muted-foreground" : "bg-accent",
            )}
          >
            <Swap news={news} className="flex-1">
              <div className="flex flex-wrap items-center gap-x-2">
                <span role="status">
                  <span
                    className={cn("font-medium text-foreground", seen.shown !== "draft" && "fact")}
                  >
                    {nameOf(seen.shown)}
                  </span>
                  <span className="fact">{" · "}</span>
                  {/* The history below has the exact time, so a narrow bar can stay on one line. */}
                  {lost && "Not available"}
                  {seen.shown === "draft" && !lost && <span className="@md:hidden">Only you</span>}
                  {seen.at && !lost && (
                    <time
                      dateTime={seen.at}
                      title={exact(seen.at)}
                      className={cn("fact", seen.shown === "draft" && "hidden @md:inline")}
                    >
                      <span className="hidden @md:inline">
                        {seen.shown === "draft" ? "Saved" : "Published"} {inline(seen.at)}
                      </span>
                      <span className="hidden @min-[22.5rem]:inline @md:hidden">
                        {moment(seen.at)}
                      </span>
                      <span className="@min-[22.5rem]:hidden">{day(seen.at)}</span>
                    </time>
                  )}
                  {seen.shown === "draft" && !lost && (
                    <span className="hidden @md:inline">
                      <span className="fact">{" · "}</span>Only you
                      <span className="hidden @min-[32rem]:inline"> can see this</span>
                    </span>
                  )}
                </span>
                <span className="ml-auto flex @md:gap-1 max-[14rem]:flex-wrap max-[14rem]:justify-end">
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
          </figcaption>
        </figure>

        <div ref={tagRow} className="flex flex-col gap-3">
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

        {/* Also while newer ones are on their way, so that nothing moves. */}
        <section className="min-w-0 border-t pt-5">
          <h3 className="mb-1.5 font-medium">Versions</h3>
          {versions && (
            <History
              item={item}
              versions={versions}
              shown={marked}
              pick={pickInHistory}
              restore={restore}
            />
          )}
          {!isComplete &&
            (failure ? (
              <p role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-muted-foreground">
                  {isUnauthorized(failure)
                    ? "Your sign-in has expired."
                    : "They couldn’t be loaded."}
                </span>
                <RetryButton error={failure} retry={retry} size="sm" />
              </p>
            ) : (
              !versions && (
                <div role="status" aria-label="Loading" className="flex h-9 items-center">
                  <Line className="w-48" />
                </div>
              )
            ))}
        </section>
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
