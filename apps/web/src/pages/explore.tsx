import type { PublicListItem } from "@keepstuff/core";
import { cn } from "cn";
import { Globe, SearchX } from "lucide-react";
import { memo, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ButtonLink } from "../components/button-link.tsx";
import { Message } from "../components/message.tsx";
import { Picture, useTurn } from "../components/picture.tsx";
import { PublicFrame } from "../components/public-frame.tsx";
import { Marked, SearchField } from "../components/search.tsx";
import { Time } from "../components/time.tsx";
import { hasWords } from "../library.ts";

type Props = {
  description: string;
  items: readonly PublicListItem[];
  initialQuery: string;
  onQuery: (query: string) => void;
};

export function Explore({ description, items, initialQuery, onQuery }: Props) {
  const [query, setQuery] = useState(initialQuery);
  const search = useRef<HTMLInputElement>(null);
  // Typing goes on while a long list is still catching up. It only does something once per search.
  const text = useDeferredValue(query).trim();
  const found = useMemo(
    () => items.filter(({ title, summary, tags }) => hasWords([title, summary, ...tags], text)),
    [items, text],
  );
  return (
    <PublicFrame>
      <main className="px-5 pt-8 pb-20 two:px-8 two:pt-12">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
          <div>
            <h1 className="title-page leading-tight">Public list</h1>
            {items.length > 0 && <p className="mt-1.5 text-muted-foreground">{description}</p>}
          </div>
          {items.length > 0 && (
            <SearchField
              input={search}
              label="Search the public list"
              value={query}
              onChange={(next) => {
                setQuery(next);
                onQuery(next);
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
            <ul className="mt-8 grid gap-x-6 gap-y-9 two:grid-cols-2 lg:grid-cols-3">
              {found.map((item) => (
                <Card key={item.id} item={item} query={text} />
              ))}
            </ul>
          </>
        )}
        {items.length > 0 && found.length === 0 && (
          <Message icon={<SearchX />} title={`Nothing found for “${text}”`} text="Try other words.">
            <ButtonLink
              variant="outline"
              to="/explore/"
              search={{}}
              replace
              onClick={(event) => {
                // Those open it somewhere else, and this page stays as it is.
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                setQuery("");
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
        {...{ box, turn }}
        url={on ? versionUrl : null}
        className="aspect-[8/5] rounded-lg border transition-colors group-hover:border-ring"
      />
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
