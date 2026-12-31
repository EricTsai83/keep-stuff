import { cn } from "cn";
import { ChevronDown, X } from "lucide-react";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { byName } from "../library.ts";
import { Hint } from "./hint.tsx";
import { Button } from "./ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";
import { Skeleton } from "./ui/skeleton.tsx";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group.tsx";

type Props = {
  /** With how many items each one would show, in the order they stand. */
  tags: readonly (readonly [tag: string, count: number])[];
  value: string | null;
  onChange: (tag: string | null) => void;
};

/** As high as it is with tags, also while there are none, so that the list below stays in place. */
const ROOM = "-mt-1 flex h-9 shrink-0 items-center max-two:h-12 @3xl:-mt-2 pointer-coarse:h-12";

/** How far the fade at either end goes, in pixels, as in its classes. */
const FADE = 32;

/** At which ends it goes on, and whether the chosen one is in sight. */
function endsOf(row: HTMLElement) {
  const { left, right } = row.getBoundingClientRect();
  const chosen = row.querySelector("[aria-pressed=true]")?.getBoundingClientRect();
  return {
    before: row.scrollLeft > 1,
    after: row.scrollWidth - row.clientWidth - row.scrollLeft > 1,
    isSeen: !!chosen && chosen.left >= left && chosen.right <= right,
  };
}

/** Whether it would go on without the menu too, and which names are cut off. */
const fitOf = (row: HTMLElement) => ({
  isLong: row.scrollWidth - (row.parentElement?.clientWidth ?? 0) > 1,
  cut: [...row.querySelectorAll(".truncate")]
    .filter((name) => name.scrollWidth > name.clientWidth)
    .map((name) => name.textContent),
});

/** After every change of the row or its size, or when the function that it returns is called. */
function useMeasured<T>(
  row: RefObject<HTMLElement | null>,
  measure: (row: HTMLElement) => T,
  first: T,
) {
  const [last, setLast] = useState(first);
  const look = useCallback(() => {
    if (!row.current) return;
    const next = measure(row.current);
    setLast((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
  }, [row, measure]);
  useLayoutEffect(look);
  useResize(row, look);
  return [last, look] as const;
}

/** Said after the name, which stays the same when the tag is chosen. */
export const itemsOf = (count: number | undefined) =>
  count === undefined ? undefined : `${count} ${count === 1 ? "item" : "items"}`;

/** With how many items it has. The number is next to the search once it is chosen. */
export const TagText = ({
  tag,
  count,
  isOn,
  className,
}: {
  tag: string;
  count: number | undefined;
  isOn: boolean;
  className?: string;
}) => (
  <>
    <span className={className}>{tag}</span>
    {(isOn || count !== undefined) && (
      // What ends it takes the same room.
      <span
        aria-hidden
        className="fact relative grid min-w-3.5 shrink-0 place-items-center text-muted-foreground"
      >
        <span className={cn(isOn && "invisible")}>{count}</span>
        {isOn && <X className="absolute text-foreground" />}
      </span>
    )}
  </>
);

/** The line around it, here and in an item. */
export const TAG =
  "border-border font-normal hover:bg-hover aria-pressed:border-foreground aria-pressed:bg-accent dark:border-border dark:aria-pressed:border-foreground dark:aria-pressed:bg-accent";

function useResize(box: RefObject<HTMLElement | null>, act: () => void) {
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(act);
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [box, act]);
}

/**
 * What there is to look at, in one line that goes on sideways. Pressing the same one again ends it.
 * If they do not fit, a menu at the end has them by name.
 */
export function TagRow({
  tags,
  value,
  onChange,
  asked,
}: Props & {
  /** All that is looked for. The chosen one comes back into sight when that changes. */
  asked: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [{ before, after, isSeen }, look] = useMeasured(row, endsOf, {
    before: false,
    after: false,
    isSeen: false,
  });
  const [{ isLong, cut }] = useMeasured(row, fitOf, { isLong: false, cut: [] });
  /** Moves the row to the one in use, or else to the chosen one. The list below stays in place. */
  const reveal = useCallback(() => {
    const one =
      row.current?.querySelector(":focus") ?? row.current?.querySelector("[aria-pressed=true]");
    if (!row.current || !one) return;
    const { left, right } = row.current.getBoundingClientRect();
    const own = one.getBoundingClientRect();
    if (own.left < left + FADE) row.current.scrollLeft -= left + FADE - own.left;
    else if (own.right > right - FADE) row.current.scrollLeft += own.right - right + FADE;
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: otherwise it stays where it was moved to.
  useEffect(reveal, [asked, value]);
  // Others may be saved while somebody looks through the row, which moves nothing they moved away.
  const names = JSON.stringify(tags);
  // biome-ignore lint/correctness/useExhaustiveDependencies: whether it was in sight before that.
  useEffect(() => {
    if (isSeen) reveal();
  }, [names]);
  // Also when it comes back: on a phone an item covers the list.
  useResize(row, reveal);
  /** Which one has the focus. The Tab key leads to the chosen one, and from any of them out. */
  const [at, setAt] = useState<string | null>(null);
  // One that is gone took the focus with it.
  if (at !== null && !tags.some(([tag]) => tag === at)) setAt(null);
  const stop = at ?? value ?? tags[0]?.[0];
  return (
    <div className={ROOM}>
      <ToggleGroup
        ref={row}
        aria-label="Tags"
        variant="outline"
        size="sm"
        spacing={1.5}
        value={value === null ? [] : [value]}
        onValueChange={([next]) => onChange((next as string | undefined) ?? null)}
        onScroll={look}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (currentTarget.contains(relatedTarget)) return;
          // The chosen one may have been moved out of sight.
          reveal();
          setAt(null);
        }}
        className={cn(
          // Room for the line around the one that has the focus.
          "min-w-0 flex-1 scroll-px-[32px] overflow-x-auto overscroll-x-contain rounded-none px-4 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          before && after
            ? "mask-[linear-gradient(to_right,transparent,black_32px,black_calc(100%-32px),transparent)]"
            : before
              ? "mask-[linear-gradient(to_right,transparent,black_32px)]"
              : after && "mask-[linear-gradient(to_left,transparent,black_32px)]",
        )}
      >
        {tags.map(([tag, count]) => (
          <ToggleGroupItem
            key={tag}
            data-tag
            value={tag}
            title={cut.includes(tag) ? tag : undefined}
            aria-description={itemsOf(count)}
            tabIndex={tag === stop ? 0 : -1}
            onFocus={() => setAt(tag)}
            // Never wider than what can be seen of the row, or its X could be out of reach.
            className={cn("max-w-[calc(100cqw-7rem)]", TAG)}
          >
            <TagText tag={tag} count={count} isOn={tag === value} className="truncate" />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <TagMenu tags={tags} value={value} onChange={onChange} isNeeded={isLong || cut.length > 0} />
    </div>
  );
}

/** Stays while it is in use, even if it is not needed any more, as the keyboard would be lost. */
function TagMenu({ tags, value, onChange, isNeeded }: Props & { isNeeded: boolean }) {
  const [isOpen, setOpen] = useState(false);
  const [isFocused, setFocused] = useState(false);
  const chosen = useRef<HTMLDivElement>(null);
  // It starts at the chosen one, which may be far down. By then it has taken the focus itself.
  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => chosen.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);
  if (!isNeeded && !isOpen && !isFocused) return null;
  return (
    <DropdownMenu
      onOpenChange={(next) => next && setOpen(true)}
      // By then its button has the focus again.
      onOpenChangeComplete={(next) => next || requestAnimationFrame(() => setOpen(false))}
    >
      <Hint label="Tags by name">
        <DropdownMenuTrigger
          render={
            <Button
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              variant="ghost"
              size="icon-sm"
              aria-label="Tags by name"
              className="mr-3 ml-1 text-muted-foreground"
            />
          }
        >
          <ChevronDown />
        </DropdownMenuTrigger>
      </Hint>
      <DropdownMenuContent
        align="end"
        className="max-h-[min(24rem,var(--available-height))] w-64 max-w-(--available-width)"
      >
        <DropdownMenuRadioGroup
          // No tag is empty.
          value={value ?? ""}
          onValueChange={(next: string) => onChange(next || null)}
        >
          <DropdownMenuRadioItem value="" closeOnClick>
            Any tag
          </DropdownMenuRadioItem>
          {[...tags]
            .sort(([a], [b]) => byName(a, b))
            .map(([tag, count]) => (
              <DropdownMenuRadioItem
                key={tag}
                ref={tag === value ? chosen : undefined}
                value={tag}
                closeOnClick
              >
                <span className="min-w-0">{tag}</span>
                <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{count}</span>
              </DropdownMenuRadioItem>
            ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const TagRowPlaceholder = () => (
  <div className={cn(ROOM, "gap-1.5 overflow-hidden px-4")}>
    {["w-20", "w-24", "w-16", "w-28"].map((width) => (
      <Skeleton
        key={width}
        className={cn("h-7 shrink-0 max-two:h-10 pointer-coarse:h-10", width)}
      />
    ))}
  </div>
);
