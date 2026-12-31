import { cn } from "cn";
import { X } from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "./ui/button.tsx";
import { Skeleton } from "./ui/skeleton.tsx";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group.tsx";

type Props = {
  /** With how many items each one would show, in the order they stand. */
  tags: readonly (readonly [tag: string, count: number])[];
  value: string | null;
  onChange: (tag: string | null) => void;
};
export type TagMenuProps = Props & { isNeeded: boolean };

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
  isLong: row.scrollWidth - (row.parentElement?.clientWidth ?? 0) + besideOf(row) > 1,
  cut: [...row.querySelectorAll(".truncate")]
    .filter((name) => name.scrollWidth > name.clientWidth)
    .map((name) => name.textContent),
});

/** How much room the action takes. */
const besideOf = (row: HTMLElement) =>
  row.parentElement?.querySelector<HTMLElement>("[data-action]")?.offsetWidth ?? 0;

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
export const itemsOf = (count: number | undefined, noun = "item") =>
  count === undefined ? undefined : `${count} ${noun}${count === 1 ? "" : "s"}`;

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
  noun,
  asked,
  action,
  menu: Menu,
}: Props & {
  /** What has the tags. */
  noun?: "item" | "page";
  /** All that is looked for. The chosen one comes back into sight when that changes. */
  asked: string;
  /** What can be done with the chosen one. */
  action?: ReactNode;
  /** From tag-menu.tsx. It is not there before it is needed, so it can also be loaded then. */
  menu: ComponentType<TagMenuProps>;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [{ before, after, isSeen }, look] = useMeasured(row, endsOf, {
    before: false,
    after: false,
    isSeen: false,
  });
  const [{ isLong, cut }] = useMeasured(row, fitOf, { isLong: false, cut: [] });
  // From then on the menu decides, as it may be in use.
  const isNeeded = isLong || cut.length > 0;
  const [hasMenu, setHasMenu] = useState(false);
  if (isNeeded && !hasMenu) setHasMenu(true);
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
        value={value === null ? [] : [value]}
        onValueChange={([next]) => onChange((next as string | undefined) ?? null)}
        onScroll={look}
        onKeyDown={(event) => {
          // At the first or the last one the browser would scroll the page instead.
          if (event.key === "Home" || event.key === "End") event.preventDefault();
        }}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (currentTarget.contains(relatedTarget)) return;
          // The chosen one may have been moved out of sight.
          reveal();
          setAt(null);
        }}
        className={cn(
          // Room for the line around the one that has the focus.
          "min-w-0 flex-1 gap-1.5 scroll-px-[32px] overflow-x-auto overscroll-x-contain rounded-none px-4 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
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
            aria-description={itemsOf(count, noun)}
            tabIndex={tag === stop ? 0 : -1}
            onFocus={() => setAt(tag)}
            // Never wider than what can be seen of the row, or its X could be out of reach.
            className={cn(
              // What can be done with the chosen one takes some of that.
              action && tag === value
                ? "max-w-[calc(100cqw-10rem)] @3xl:max-w-[calc(100cqw-13rem)]"
                : "max-w-[calc(100cqw-7rem)]",
              TAG,
            )}
          >
            <TagText tag={tag} count={count} isOn={tag === value} className="truncate" />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {action && (
        <span data-action className="ml-1 flex shrink-0 not-has-[+*]:mr-3 empty:hidden">
          {action}
        </span>
      )}
      {hasMenu && (
        <Suspense
          // As wide as the button of the menu, so that no tag moves away under a finger.
          fallback={<Button disabled aria-hidden size="icon-sm" className="invisible mr-3 ml-1" />}
        >
          <Menu {...{ tags, value, onChange, isNeeded }} />
        </Suspense>
      )}
    </div>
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
