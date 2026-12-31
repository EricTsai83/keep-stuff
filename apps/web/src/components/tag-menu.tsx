import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { byName } from "../library.ts";
import { Hint } from "./hint.tsx";
import type { TagMenuProps } from "./tags.tsx";
import { Button } from "./ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx";

/** Stays while it is in use, even if it is not needed any more, as the keyboard would be lost. */
export function TagMenu({ tags, value, onChange, isNeeded }: TagMenuProps) {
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
