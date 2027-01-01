import { cn } from "cn";
import { Search, X } from "lucide-react";
import { Fragment, type RefObject, useEffect, useEffectEvent } from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "./ui/input-group.tsx";
import { Kbd } from "./ui/kbd.tsx";

/** Marks the words of the search, so it is clear why something was found. */
export function Marked({ text, query }: { text: string; query: string }) {
  // Longer ones first, or a shorter one inside would be marked instead.
  const words = query
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (words.length === 0) return text;
  const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.split(new RegExp(`(${pattern})`, "giu")).map((part, i) => {
    // Only the place counts. With the text behind it, "1" and "2…" would be the same as "12" and "…".
    const key = i;
    return i % 2 ? <mark key={key}>{part}</mark> : <Fragment key={key}>{part}</Fragment>;
  });
}

type SearchProps = {
  input: RefObject<HTMLInputElement | null>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Enter or arrow down: on to the results. */
  onLeave?: () => void;
  /** Before a key leads here, as the field may be hidden. */
  onReach?: () => void;
  className?: string;
};

export function SearchField({
  input,
  label,
  value,
  onChange,
  onLeave,
  onReach,
  className,
}: SearchProps) {
  // The server sent the field already, and React does not report what was typed before it started.
  const catchUp = useEffectEvent(() => {
    const typed = input.current?.value ?? value;
    if (typed !== value) onChange(typed);
  });
  useEffect(() => catchUp(), []);
  const reach = useEffectEvent(() => onReach?.());
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        event.target instanceof HTMLInputElement ||
        document.querySelector(
          // Not one that is only fading out.
          "[role$=dialog]:not([data-closed]),[role=menu]:not([data-closed]),[role=listbox]:not([data-closed])",
        )
      )
        return;
      event.preventDefault();
      reach();
      input.current?.focus();
      input.current?.select();
    };
    addEventListener("keydown", focus);
    return () => removeEventListener("keydown", focus);
  }, [input]);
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
          <Kbd className="max-two:hidden pointer-coarse:hidden">/</Kbd>
        )}
      </InputGroupAddon>
    </InputGroup>
  );
}
