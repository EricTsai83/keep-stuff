import { Combobox } from "@base-ui/react/combobox";
import { type ItemDetail, LIMITS } from "@keepstuff/core";
import { cn } from "cn";
import { Plus, X } from "lucide-react";
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, isConflict } from "../api.ts";
import { changed, useMaintenance } from "../queries.ts";
import { Busy } from "./busy.tsx";
import { Marked } from "./search.tsx";
import { itemsOf } from "./tags.tsx";
import { Button } from "./ui/button.tsx";

type Props = {
  item: Pick<ItemDetail, "id" | "title" | "tags" | "visibility">;
  /** All tags of the library with how many pages have each, the most used first. */
  known: ReadonlyMap<string, number>;
  /** Without a change if nothing was saved. */
  close: (saved: boolean) => void;
};

/** What was typed, as the server would keep it. */
const asTag = (text: string) => text.trim();
const isSame = (one: readonly string[], other: readonly string[]) =>
  one.length === other.length && one.every((tag) => other.includes(tag));
const isFull = (tags: readonly string[]) => tags.length >= LIMITS.tags;

/** These keys choose the characters while typing Chinese or Japanese. */
const isComposing = (event: KeyboardEvent) =>
  event.nativeEvent.isComposing || event.keyCode === 229;

/** Those that are left to choose from. A tag just like what was typed comes first, then its start. */
function choices(known: ReadonlyMap<string, number>, chosen: readonly string[], typed: string) {
  const start = typed.toLowerCase();
  const rank = (tag: string) => (tag === typed ? 0 : tag.toLowerCase().startsWith(start) ? 1 : 2);
  const found = [...known.keys()]
    .filter((tag) => !chosen.includes(tag) && tag.toLowerCase().includes(start))
    .sort((a, b) => rank(a) - rank(b));
  const isNew = typed !== "" && !known.has(typed) && !chosen.includes(typed);
  return isNew ? [...found, typed] : found;
}

/** Changes the tags in the place where they are shown. Nothing happens before they are saved. */
export function TagEditor({ item, known, close }: Props) {
  const frozen = useMaintenance();
  /** What the change is about. If somebody else changes them, that has to be seen first. */
  const [seen, setSeen] = useState(item.tags);
  const [chosen, setChosen] = useState<string[]>([...item.tags]);
  const [text, setText] = useState("");
  const [isOpen, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    // With "Save" below it, also on a phone, where the keyboard takes half of the screen.
    form.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const typed = asTag(text);
  const left = isFull(chosen) ? [] : choices(known, chosen, typed);

  const save = async () => {
    if (busy || frozen) return;
    // Whoever types a tag and saves means it, also without choosing it from the list.
    const next = typed && !chosen.includes(typed) ? [...chosen, typed] : chosen;
    if (next.length > LIMITS.tags) return setProblem(TOO_MANY);
    if (isSame(next, seen)) return close(false);
    setChosen(next);
    setText("");
    setProblem(null);
    setBusy(true);
    try {
      await changed(await api.setTags(item.id, next, seen));
      close(true);
    } catch (failure) {
      const { message } = failure as Error;
      if (!form.current) {
        // Another page was opened meanwhile, so nobody would see it here.
        toast.error(`The tags of “${item.title}” weren’t saved. ${message}`);
        return;
      }
      setProblem(message);
      if (isConflict(failure)) await look();
      setBusy(false);
      // Unless somebody has gone on elsewhere.
      if (isFree(form.current)) input.current?.focus();
    }
  };
  /** Somebody else changed them. What was chosen here stays, and is only saved over them on request. */
  const look = async () => {
    try {
      const latest = await api.getItem(item.id);
      await changed({ item: latest });
      setSeen(latest.tags);
      const now = latest.tags.length > 0 ? latest.tags.join(", ") : "none";
      setProblem(
        `The tags were changed while you were here. Save again to replace them. They are now: ${now}`,
      );
    } catch {
      setProblem("The tags were changed while you were here, and the latest couldn’t be loaded.");
    }
  };

  return (
    <form
      ref={form}
      className="flex flex-col gap-2"
      aria-label="Edit tags"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      // From anywhere in it. The first one closes the list, if that is open.
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isOpen && !busy && !isComposing(event)) close(false);
      }}
    >
      <Combobox.Root
        multiple
        // They are looked for above, so that a new one can be among them.
        filter={null}
        items={left}
        // What is on its way is what will be saved.
        readOnly={busy}
        autoHighlight
        value={chosen}
        onValueChange={(next: string[]) => {
          setChosen(next);
          setProblem(null);
          // Taking one away has nothing to do with what is being typed.
          if (next.length > chosen.length) setText("");
        }}
        inputValue={text}
        // It also asks to empty the field when the list closes, but nothing typed should get lost.
        onInputValueChange={(next, { reason }) => reason === "input-change" && setText(next)}
        open={isOpen}
        onOpenChange={setOpen}
      >
        <Combobox.Chips
          ref={field}
          data-slot="input-group"
          aria-label={chosen.length > 0 ? "Chosen tags" : undefined}
          className="flex min-h-9 w-full cursor-text flex-wrap items-center gap-1.5 rounded-lg border border-field p-1 dark:bg-input/30"
          onMouseDown={(event) => {
            // Anywhere in the field leads to where one types, as in any other field.
            if (event.target !== event.currentTarget) return;
            event.preventDefault();
            input.current?.focus();
          }}
        >
          {chosen.map((tag) => (
            <Combobox.Chip
              key={tag}
              aria-label={tag}
              aria-description="Press Backspace to remove"
              className="flex min-h-6.5 max-w-full items-center rounded-md bg-accent pl-2 text-[0.8125rem] leading-5 outline-none focus-visible:outline-2 focus-visible:outline-ring max-two:min-h-10 pointer-coarse:min-h-10"
            >
              <span className="min-w-0">{tag}</span>
              <Combobox.ChipRemove
                aria-label={`Remove ${tag}`}
                className="grid h-6.5 w-6.5 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring max-two:size-10 pointer-coarse:size-10"
              >
                <X className="size-3.5" />
              </Combobox.ChipRemove>
            </Combobox.Chip>
          ))}
          <Combobox.Input
            ref={input}
            aria-label="Add a tag"
            aria-invalid={problem === TOO_MANY || undefined}
            placeholder="Add a tag"
            maxLength={LIMITS.tagLength}
            autoComplete="off"
            autoCapitalize="none"
            enterKeyHint="done"
            className="h-6.5 min-w-24 flex-1 bg-transparent px-1.5 text-base outline-none placeholder:text-muted-foreground max-two:h-10 md:text-sm pointer-coarse:h-10"
            onKeyDown={(event) => {
              // It would remove tags, all of them with Escape.
              if (isComposing(event) || (event.key === "Escape" && !isOpen)) {
                event.preventBaseUIHandler();
                return;
              }
              if (event.key === "Enter" && chosen.includes(typed) && !(isOpen && left.length)) {
                // It is there already, and nobody who types a tag wants to be done yet.
                event.preventBaseUIHandler();
                event.preventDefault();
                setText("");
              }
            }}
          />
        </Combobox.Chips>
        <Choices {...{ field, known, chosen, typed }} />
      </Combobox.Root>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p
          role="status"
          className={cn(
            "min-w-0 text-[0.8125rem]",
            // Whatever has to be read first gets a line of its own.
            problem ? "basis-full text-destructive" : "flex-[1_1_9rem] text-muted-foreground",
          )}
        >
          {problem ?? (item.visibility === "public" && "Also shown in the public list.")}
        </p>
        <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
          <Button variant="ghost" type="button" disabled={busy} onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={frozen} aria-disabled={busy || undefined}>
            <Busy busy={busy} meanwhile="Saving…">
              Save
            </Busy>
          </Button>
        </div>
      </div>
    </form>
  );
}
/** Whether the focus is nowhere else than in there. */
export const isFree = (box: Element | null) => {
  const { activeElement, body } = document;
  return !activeElement || activeElement === body || !!box?.contains(activeElement);
};
const TOO_MANY = `A page can have ${LIMITS.tags} tags at most.`;

function Choices({
  field,
  known,
  chosen,
  typed,
}: Pick<Props, "known"> & {
  field: RefObject<HTMLDivElement | null>;
  chosen: readonly string[];
  typed: string;
}) {
  return (
    <Combobox.Portal>
      <Combobox.Positioner anchor={field} sideOffset={4} className="isolate z-50 outline-none">
        <Combobox.Popup className="max-h-[min(18rem,var(--available-height))] w-(--anchor-width) max-w-(--available-width) scroll-pb-12 overflow-y-auto overscroll-contain rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
          <Combobox.Empty className="px-2 py-1.5 text-muted-foreground empty:hidden">
            {isFull(chosen)
              ? TOO_MANY
              : chosen.includes(typed)
                ? `“${typed}” is there already.`
                : "Type a new tag."}
          </Combobox.Empty>
          <Combobox.List>
            {(tag: string) => {
              const count = known.get(tag);
              const isNew = count === undefined;
              return (
                <Combobox.Item
                  key={tag}
                  value={tag}
                  className={cn(
                    "flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 py-1 outline-none select-none data-highlighted:bg-accent max-two:min-h-11 pointer-coarse:min-h-11",
                    // Set apart from those that there are, and in sight however many that may be.
                    isNew &&
                      "sticky -bottom-1 bg-popover text-muted-foreground not-first:mt-2.25 not-first:before:absolute not-first:before:inset-x-0 not-first:before:-top-1.25 not-first:before:h-px not-first:before:bg-border data-highlighted:text-foreground",
                  )}
                >
                  {isNew ? (
                    <>
                      <Plus className="size-4 shrink-0" />
                      <span className="min-w-0">New tag “{tag}”</span>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 [&_mark]:bg-transparent [&_mark]:font-semibold">
                        <Marked text={tag} query={typed} />
                      </span>
                      <span className="fact ml-auto shrink-0 text-muted-foreground">
                        {itemsOf(count, "page")}
                      </span>
                    </>
                  )}
                </Combobox.Item>
              );
            }}
          </Combobox.List>
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>
  );
}
