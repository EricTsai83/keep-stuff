import type { ItemSummary } from "@keepstuff/core";
import { cn } from "cn";
import { Search, X } from "lucide-react";
import { Fragment, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { draftAt, VISIBILITY, within } from "../library.ts";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "./ui/input-group.tsx";
import { Kbd } from "./ui/kbd.tsx";

/** Who can see it, and which version. A narrow row has no room for the version next to a draft. */
export function State({
  item,
  narrow,
  query,
}: {
  item: ItemSummary;
  narrow?: boolean;
  query: string;
}) {
  const { icon: Icon, name } = VISIBILITY[item.visibility];
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 whitespace-nowrap text-[0.8125rem] text-muted-foreground">
      <span className="flex items-center gap-1">
        <Icon className="relative -top-px size-3.5" />
        <span>
          <Marked text={name} query={query} />
        </span>
      </span>
      {item.latestVersion > 0 && (
        <span className={cn("fact", narrow && draftAt(item) && "sr-only @[20rem]:not-sr-only")}>
          v{item.latestVersion}
        </span>
      )}
    </span>
  );
}

const pen = document.createElement("canvas").getContext("2d");

/** One line of a text. Only as much is left out as would hide the words. */
export function Excerpt({ text, words, query }: { text: string; words: string[]; query: string }) {
  const self = useRef<HTMLSpanElement>(null);
  const [part, setPart] = useState(text);
  const wanted = words.join(" ");
  useLayoutEffect(() => {
    const line = self.current;
    // Its own width follows from what is left out, so the room is measured around it.
    const row = line?.parentElement;
    if (!pen || !line || !row) return;
    const lower = text.toLowerCase();
    const spots = wanted
      .split(" ")
      .map((word) => ({ at: lower.indexOf(word), end: lower.indexOf(word) + word.length }))
      .sort((a, b) => a.at - b.at);
    const shorten = () => {
      const beside = [...row.children].reduce(
        (sum, other) => sum + (other === line ? 0 : (other as HTMLElement).offsetWidth),
        0,
      );
      const room = row.clientWidth - beside - 2;
      const style = getComputedStyle(line);
      pen.font = style.font;
      pen.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
      const fits = (start: number, end: number) =>
        pen.measureText(
          `${start ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`,
        ).width <= room;
      const starts = [0, ...[...text.matchAll(/\s+/g)].map((gap) => gap.index + gap[0].length)];
      const from = (start: number) => `${start ? "…" : ""}${text.slice(start)}`;
      const first = spots[0] ?? { at: 0, end: 0 };
      const last = Math.max(...spots.map(({ end }) => end));
      const together = starts.find((at) => at <= first.at && fits(at, last));
      if (together !== undefined) return setPart(from(together));
      // Too far apart: only the words themselves, and what follows the last one.
      if (spots.length > 1)
        return setPart(
          spots
            .map(({ at, end }, i) => (i < spots.length - 1 ? text.slice(at, end) : text.slice(at)))
            .reduce((all, next) => `${all}…${next}`, ""),
        );
      setPart(from(starts.find((at) => at <= first.at && fits(at, first.end)) ?? first.at));
    };
    shorten();
    const watch = new ResizeObserver(shorten);
    watch.observe(row);
    return () => watch.disconnect();
  }, [text, wanted]);
  return (
    <span ref={self} className="min-w-0 truncate">
      <Marked text={part} query={query} />
    </span>
  );
}

/** The words that are marked in a text, but only where it is cut off already. */
export function useCut(find: () => Element | null | undefined, text: string, query: string) {
  const [cut, setCut] = useState("");
  const latest = useRef(find);
  latest.current = find;
  useLayoutEffect(() => {
    const box = latest.current();
    if (!box) return;
    const look = () => {
      const { right, bottom } = box.getBoundingClientRect();
      const marks = [...box.querySelectorAll("mark")].map((mark) => {
        const own = mark.getBoundingClientRect();
        const seen = own.right <= right + 1 && own.bottom <= bottom + 2;
        return { text: mark.textContent.toLowerCase(), seen };
      });
      const hidden = within(text, query).filter((word) => {
        const places = marks.filter((mark) => mark.text.includes(word));
        return places.length > 0 && !places.some(({ seen }) => seen);
      });
      setCut(hidden.join(" "));
    };
    look();
    const watch = new ResizeObserver(look);
    watch.observe(box);
    return () => watch.disconnect();
  }, [text, query]);
  return cut ? cut.split(" ") : [];
}

/** Shows why something was found, when its title does not, or is cut off before that. */
export function Reason({ item, query }: { item: ItemSummary; query: string }) {
  const self = useRef<HTMLSpanElement>(null);
  const cut = useCut(
    () => self.current?.parentElement?.querySelector("[title]"),
    item.title,
    query,
  );
  const named = within(item.title, query);
  // The row itself says who can see it, and whether there is a draft.
  const status = within(
    `${VISIBILITY[item.visibility].name} ${draftAt(item) ? "draft" : ""}`,
    query,
  );
  const explained = new Set([...named, ...status]);
  const rest = (text: string) => within(text, query).filter((word) => !explained.has(word));
  const summary = rest(item.summary);
  for (const word of summary) explained.add(word);
  const isNew = (text: string) => {
    const found = rest(text);
    for (const word of found) explained.add(word);
    return found.length > 0;
  };
  const others = [...item.tags, item.id].filter(isNew);
  // What only the draft says is not in the title above, so it needs to be told where it is from.
  const { draft } = item;
  const drafted = draft ? [draft.title, draft.summary, ...draft.tags].filter(isNew) : [];
  const lines = [
    { text: item.title, words: cut },
    { text: item.summary, words: summary },
  ].filter(({ words }) => words.length > 0);
  const last = lines.length - 1;
  const more = others.length > 0 && (
    <span className={cn("truncate", last >= 0 && "max-w-1/2 shrink-0 whitespace-pre")}>
      {last >= 0 && " · "}
      <Marked text={others.join(", ")} query={query} />
    </span>
  );
  return (
    <span
      ref={self}
      hidden={last < 0 && !more && drafted.length === 0}
      className="flex min-w-0 flex-col text-[0.8125rem] text-muted-foreground"
    >
      {lines.map((line, i) => (
        <span key={line.text} className="flex min-w-0">
          <Excerpt {...line} query={query} />
          {i === last && more}
        </span>
      ))}
      {last < 0 && more && <span className="flex min-w-0">{more}</span>}
      {drafted.map((text) => (
        <span key={text} className="flex min-w-0">
          <span className="shrink-0 whitespace-pre">In the draft: </span>
          <Excerpt text={text} words={within(text, query)} query={query} />
        </span>
      ))}
    </span>
  );
}

/** Marks the words of the search, so it is clear why something was found. */
export function Marked({ text, query }: { text: string; query: string }) {
  // Longer ones first, or a shorter one inside would be marked instead.
  const words = query
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (words.length === 0) return text;
  const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.split(new RegExp(`(${pattern})`, "gi")).map((part, i) => {
    const key = `${i}${part}`;
    return i % 2 ? <mark key={key}>{part}</mark> : <Fragment key={key}>{part}</Fragment>;
  });
}

type SearchProps = {
  input?: RefObject<HTMLInputElement | null>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Enter or arrow down: on to the results. */
  onLeave?: () => void;
  className?: string;
};

export function SearchField({ input, label, value, onChange, onLeave, className }: SearchProps) {
  return (
    <InputGroup className={cn("bg-background", className)}>
      <InputGroupAddon>
        <Search />
      </InputGroupAddon>
      <InputGroupInput
        ref={input}
        type="search"
        aria-label={label}
        placeholder="Search"
        autoComplete="off"
        value={value}
        className="[&::-webkit-search-cancel-button]:hidden"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // These keys choose the characters while typing Chinese or Japanese.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && value) onChange("");
          if (onLeave && (event.key === "ArrowDown" || event.key === "Enter")) {
            event.preventDefault();
            onLeave();
          }
        }}
      />
      <InputGroupAddon align="inline-end">
        {value ? (
          <InputGroupButton
            size="icon-xs"
            aria-label="Clear search"
            onClick={(event) => {
              event.currentTarget
                .closest("[data-slot=input-group]")
                ?.querySelector("input")
                ?.focus();
              onChange("");
            }}
          >
            <X />
          </InputGroupButton>
        ) : (
          input && <Kbd className="max-two:hidden pointer-coarse:hidden">/</Kbd>
        )}
      </InputGroupAddon>
    </InputGroup>
  );
}
