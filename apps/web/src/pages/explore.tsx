import { hasWords, type PublicListItem } from "@keepstuff/core";
import { cn } from "cn";
import { Globe, SearchX } from "lucide-react";
import { lazy, memo, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ButtonLink } from "../components/button-link.tsx";
import { Message } from "../components/message.tsx";
import { Frame, Picture, useTurn } from "../components/picture.tsx";
import { AboutLink, PublicFrame } from "../components/public-frame.tsx";
import { Marked, SearchField } from "../components/search.tsx";
import { TagRow } from "../components/tags.tsx";
import { Time } from "../components/time.tsx";
import { tagsOf } from "../library.ts";

/**
 * All that a menu needs would be a quarter of what this page loads, and on a wide screen there may be
 * none. If it cannot be loaded, the tags still go on sideways.
 */
const TagMenu = lazy(() =>
  import("../components/tag-menu.tsx").then(
    ({ TagMenu }) => ({ default: TagMenu }),
    () => ({ default: () => null }),
  ),
);

/** What is looked for, as in the address. */
export type Sought = { q?: string | undefined; tag?: string | undefined };

type Props = {
  description: string;
  items: readonly PublicListItem[];
  initial: Sought;
  onChange: (sought: Sought) => void;
};

function focusFirst(list: HTMLElement | null) {
  list?.querySelector<HTMLElement>("li a, [data-way-out]")?.focus();
}

export function Explore({ description, items, initial, onChange }: Props) {
  const [{ q: query = "", tag = null }, setSought] = useState(initial);
  const change = (query: string, tag: string | null) => {
    const next = { ...(query && { q: query }), ...(tag !== null && { tag }) };
    setSought(next);
    onChange(next);
  };
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);
  // Typing goes on while a long list is still catching up. It only does something once per search.
  const text = useDeferredValue(query).trim();
  const [found, tags] = useMemo(() => {
    const fits = ({ title, summary, tags }: PublicListItem) =>
      hasWords([title, summary, ...tags], text);
    return [
      items.filter((item) => fits(item) && (tag === null || item.tags.includes(tag))),
      tagsOf(items, fits, tag),
    ];
  }, [items, text, tag]);
  // Enter can arrive before the results for the last letter. Stay in the field until they arrive.
  const pending = useRef(false);
  useLayoutEffect(() => {
    if (text !== query.trim() || !pending.current) return;
    pending.current = false;
    if (document.activeElement === search.current) focusFirst(list.current);
  }, [query, text]);
  const chooseTag = (next: string | null) => {
    const used = document.activeElement;
    flushSync(() => change(query, next));
    // The one that was let go is gone if nothing that is looked for has it, and the focus with it.
    // The search would open a keyboard on a phone.
    if (!used?.isConnected) focusFirst(list.current);
  };
  return (
    <PublicFrame links={<AboutLink />}>
      <main ref={list} className="px-5 pt-8 pb-20 two:px-8 two:pt-12">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
          <div>
            <h1 className="title-page leading-tight">Explore</h1>
            {items.length > 0 && <p className="mt-1.5 text-muted-foreground">{description}</p>}
          </div>
          {items.length > 0 && (
            <SearchField
              input={search}
              label="Search public pages"
              value={query}
              onChange={(next) => {
                // Whoever types on is not done yet, and would lose the next letter.
                pending.current = false;
                change(next, tag);
              }}
              onLeave={() => {
                if (text === query.trim()) focusFirst(list.current);
                else pending.current = true;
              }}
              className="noscript:hidden two:w-72"
            />
          )}
        </div>
        {items.length === 0 ? (
          <Message
            icon={<Globe />}
            title="Nothing here yet"
            text="Pages appear here once they are made public."
          />
        ) : (
          <>
            <p role="status" className="sr-only">
              {found.length} {found.length === 1 ? "page" : "pages"}
            </p>
            {/* Also when nothing with a tag was found, so that the list stays in place. */}
            {(tag !== null || items.some(({ tags }) => tags.length > 0)) && (
              // Its first tag starts where everything else does, and the row goes on to the side.
              <div className="@container -mx-4 mt-7 -mb-2 noscript:hidden">
                <TagRow
                  tags={tags}
                  value={tag}
                  asked={[tag, text].join()}
                  onChange={chooseTag}
                  menu={TagMenu}
                />
              </div>
            )}
            <ul className="mt-8 grid gap-x-6 gap-y-9 two:grid-cols-2 lg:grid-cols-3">
              {found.map((item) => (
                <Card key={item.id} item={item} query={text} />
              ))}
            </ul>
          </>
        )}
        {items.length > 0 && found.length === 0 && (
          <Message
            icon={<SearchX />}
            title={
              (text ? `Nothing found for “${text}”` : "Nothing") +
              (tag === null ? "" : ` tagged “${tag}”`)
            }
            text={
              !text
                ? "There’s more to explore."
                : tag === null
                  ? "Try other words."
                  : `Try other words, or ${tags.length > 1 ? "another tag" : "remove the tag"}.`
            }
          >
            <ButtonLink
              data-way-out
              variant="outline"
              to="/explore/"
              search={{}}
              replace
              onClick={(event) => {
                // Those open it somewhere else, and this page stays as it is.
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                setSought({});
                search.current?.focus();
              }}
            >
              Show all pages
            </ButtonLink>
          </Message>
        )}
      </main>
    </PublicFrame>
  );
}

type CardProps = { item: PublicListItem; query: string };

const Card = memo(function Card({ item, query }: CardProps) {
  const { title, summary, tags, version, publishedAt, shareUrl, versionUrl } = item;
  const { box, turn, on } = useTurn();
  return (
    <li className="group relative min-w-0">
      <Picture
        box={box}
        hasTray
        className="aspect-[8/5] rounded-xl transition-colors group-hover:bg-accent"
      >
        {on && <Frame key={versionUrl} {...{ box, turn }} url={versionUrl} />}
      </Picture>
      <h2 className="mt-3 leading-6 font-medium group-hover:text-brand">
        {/* The whole card leads there. */}
        <a
          href={shareUrl}
          className="outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-ring"
        >
          <Clipped key={query} text={title} query={query} className="line-clamp-3" />
        </a>
      </h2>
      <p className="mt-0.5 text-muted-foreground">
        <Clipped key={query} text={summary} query={query} className="line-clamp-3" />
      </p>
      <p className="mt-2 flex text-[0.8125rem] text-muted-foreground">
        <span className="fact shrink-0 whitespace-pre">
          v{version} · <Time at={publishedAt} />
          {tags.length > 0 && " · "}
        </span>
        <Clipped key={query} text={tags.join(", ")} query={query} className="truncate" />
      </p>
    </li>
  );
});

type ClippedProps = { text: string; query: string; className: string };

/** Cut off if it is long, unless that would hide what was looked for. */
function Clipped({ text, query, className }: ClippedProps) {
  const box = useRef<HTMLSpanElement>(null);
  const [whole, setWhole] = useState(false);
  useLayoutEffect(() => {
    if (!box.current) return;
    const { right, bottom } = box.current.getBoundingClientRect();
    const isCut = [...box.current.querySelectorAll("mark")].some((mark) => {
      const own = mark.getBoundingClientRect();
      return own.right > right + 1 || own.bottom > bottom + 2;
    });
    if (isCut) setWhole(true);
  }, []);
  return (
    <span ref={box} className={cn("min-w-0", !whole && className)}>
      <Marked text={text} query={query} />
    </span>
  );
}
