import {
  hasTag,
  type ItemSummary,
  LIMITS,
  type RenameTagResult,
  renameTagIn,
  restoreTag,
} from "@keepstuff/core";
import { Pencil } from "lucide-react";
import { type SubmitEvent, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { api, isConflict } from "../api.ts";
import { byName } from "../library.ts";
import { retagged, useMaintenance } from "../queries.ts";
import { Busy } from "./busy.tsx";
import { Hint } from "./hint.tsx";
import { isComposing } from "./tag-editor.tsx";
import { itemsOf, TAG, TagText } from "./tags.tsx";
import { Button } from "./ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog.tsx";
import { Field, FieldError, FieldLabel } from "./ui/field.tsx";
import { Input } from "./ui/input.tsx";

const pagesOf = (count: number) => itemsOf(count, "page");

/** As long as it takes to look through the list and see that it was a mistake. */
const UNDO_MS = 30_000;

/** The same but for its case, spaces and hyphens, or one that goes on: "CSS", "css" and "css3". */
function isAlike(one: string, other: string) {
  const bare = (tag: string) => tag.toLowerCase().replace(/[\s_-]/g, "");
  const a = bare(one);
  const b = bare(other);
  return a === b || (a !== "" && b !== "" && (a.startsWith(b) || b.startsWith(a)));
}

/** Tags that may be meant: alike as long as nothing else was typed, and then what was typed. */
function suggest(known: ReadonlyMap<string, number>, from: string, to: string) {
  const others = [...known.keys()].filter((tag) => tag !== from && tag !== to);
  const found =
    to === "" || to === from
      ? others.filter((tag) => isAlike(tag, from))
      : others.filter((tag) => tag.toLowerCase().includes(to.toLowerCase()));
  return found
    .sort((a, b) => (known.get(b) ?? 0) - (known.get(a) ?? 0) || byName(a, b))
    .slice(0, 4);
}

type Props = {
  tag: string;
  /** The whole library, whatever is looked for. */
  items: readonly ItemSummary[];
  /** All tags with how many pages have each. */
  known: ReadonlyMap<string, number>;
  /** The list goes on with the pages it showed, now by the other name. */
  follow: (from: string, to: string) => void;
  /** Told which drafts were saved again for it, with the revision they had before. */
  onSavedAgain: (drafts: ReadonlyMap<string, number>) => void;
};

const showsIt = (tag: string) => (page: ItemSummary) =>
  page.visibility === "public" && page.tags.includes(tag);

/** Renames a tag on all pages, or makes one of two, after saying what that will change. */
export function RenameTag({ tag, follow, onSavedAgain, ...library }: Props) {
  const frozen = useMaintenance();
  const [isOpen, setOpen] = useState(false);
  const [isFocused, setFocused] = useState(false);
  /** The one it is about. It has the new name before the dialog is gone. */
  const [from, setFrom] = useState(tag);
  const [text, setText] = useState(tag);
  /** The library that somebody has agreed to change. It stays on the screen until the dialog is gone. */
  const [agreed, setAgreed] = useState<Pick<Props, "items" | "known"> | null>(null);
  const { items, known } = agreed ?? library;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  const to = text.trim();
  const pages = items.filter((item) => hasTag(item, from));
  const merges = to !== from && known.has(to);
  const write = (next: string) => {
    setText(next);
    setProblem(null);
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy || frozen) return;
    if (to === "") {
      setProblem("Enter a name.");
      return input.current?.focus();
    }
    if (to === from) return setOpen(false);
    setBusy(true);
    setProblem(null);
    setAgreed({ items, known });
    try {
      const receipt = await api.renameTag({
        ...{ from, to, merges },
        pages: pages.map(({ id }) => id),
        publicPages: pages.filter(showsIt(from)).map(({ id }) => id),
      });
      onSavedAgain(draftsOf(receipt.pages, -1));
      await retagged((item) => renameTagIn(item, { from, to })?.retagged);
      follow(from, to);
      setOpen(false);
      tell({ from, to, merges, receipt, follow, onSavedAgain });
    } catch (failure) {
      if (!isConflict(failure)) setProblem((failure as Error).message);
      // Only with the latest numbers can anybody decide again.
      else if (await retagged()) setProblem("Tags were changed while you were here. Look again.");
      else setProblem("Tags were changed while you were here, and the latest couldn’t be loaded.");
      setAgreed(null);
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  // It stays while it is in use, as the keyboard would be lost. The list may have the new name first.
  if (!library.known.has(tag) && !isOpen && !isFocused) return null;
  return (
    <Dialog open={isOpen} onOpenChange={(open) => !busy && setOpen(open)}>
      <Hint label={`Rename “${tag}” on all pages`}>
        <Button
          variant="ghost"
          size="sm"
          disabled={frozen}
          aria-label={`Rename tag “${tag}”`}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          // Only its picture where there is hardly room for the tags.
          className="px-2 text-[0.8125rem] font-normal text-muted-foreground"
          onClick={() => {
            setFrom(tag);
            write(tag);
            setAgreed(null);
            setOpen(true);
          }}
        >
          <Pencil />
          <span className="hidden @3xl:inline">Rename</span>
        </Button>
      </Hint>
      {/* It grows downwards while somebody types, and stays above the keyboard of a phone. */}
      <DialogContent
        showCloseButton={false}
        initialFocus={input}
        className="top-[max(1rem,12dvh)] max-h-[calc(100dvh-max(1rem,12dvh)-1rem)] translate-y-0"
      >
        <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
          <DialogHeader>
            <DialogTitle className="break-words">Rename “{from}”</DialogTitle>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor={id}>New name</FieldLabel>
            <Input
              ref={input}
              id={id}
              value={text}
              readOnly={busy}
              maxLength={LIMITS.tagLength}
              autoComplete="off"
              autoCapitalize="none"
              enterKeyHint="done"
              aria-invalid={!!problem || undefined}
              aria-describedby={`${id}-effect`}
              onFocus={(event) => event.target.select()}
              onChange={(event) => write(event.target.value)}
              onKeyDown={(event) => {
                // Where nothing can be deleted, WebKit on a Mac can take it for the way back.
                if (busy && event.key === "Backspace") event.preventDefault();
                // It only chooses the characters.
                if (event.key === "Enter" && isComposing(event)) event.preventDefault();
              }}
            />
            <Suggestions
              {...{ known, from, to }}
              choose={(next) => {
                if (busy) return;
                write(next);
                input.current?.focus();
              }}
            />
          </Field>
          <DialogDescription
            id={`${id}-effect`}
            render={<div />}
            role="status"
            className="flex flex-col gap-1.5 text-pretty"
          >
            <Effect {...{ from, to, pages, merges }} all={items} />
          </DialogDescription>
          {problem && <FieldError>{problem}</FieldError>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={frozen || pages.length === 0 || pages.length > LIMITS.renamedPages}
              aria-disabled={busy || undefined}
            >
              <Busy busy={busy} meanwhile={merges ? "Merging…" : "Renaming…"}>
                {merges ? "Merge tags" : "Rename"}
              </Busy>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Suggestions({
  known,
  from,
  to,
  choose,
}: Pick<Props, "known"> & { from: string; to: string; choose: (tag: string) => void }) {
  const found = suggest(known, from, to);
  if (found.length === 0) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset has no line of its own to begin with.
    <div role="group" aria-label="Merge into" className="flex flex-wrap items-center gap-1.5">
      <span aria-hidden className="text-[0.8125rem] text-muted-foreground">
        Merge into
      </span>
      {found.map((tag) => (
        <Button
          key={tag}
          type="button"
          variant="outline"
          size="sm"
          aria-description={pagesOf(known.get(tag) ?? 0)}
          className={`max-w-full ${TAG}`}
          onClick={() => choose(tag)}
        >
          <TagText tag={tag} count={known.get(tag)} isOn={false} className="truncate" />
        </Button>
      ))}
    </div>
  );
}

/** What will happen, in the numbers of the library as it is now. */
function Effect({
  from,
  to,
  pages,
  all,
  merges,
}: {
  from: string;
  to: string;
  pages: readonly ItemSummary[];
  all: readonly ItemSummary[];
  merges: boolean;
}) {
  if (pages.length === 0) return <p>No page has this tag any more.</p>;
  if (pages.length > LIMITS.renamedPages) {
    return (
      <p>
        It is on {pagesOf(pages.length)}, and no more than {LIMITS.renamedPages} can be changed at
        once.
      </p>
    );
  }
  const shown = pages.filter(showsIt(from)).length;
  const both = pages.filter((page) => hasTag(page, to)).length;
  const having = all.filter((page) => hasTag(page, to)).length;
  const isPlain = to === "" || to === from;
  return (
    <>
      {merges ? (
        <p>
          <strong className="font-medium text-foreground">“{to}” is a tag already,</strong> on{" "}
          {pagesOf(having)}. On {pagesOf(pages.length)}, “{from}” will become “{to}”
          {both > 0 &&
            both < pages.length &&
            `, and ${both} of them ${both === 1 ? "has" : "have"} both now`}
          . Other tags stay as they are.
        </p>
      ) : (
        <p>
          {isPlain
            ? `It is on ${pagesOf(pages.length)}.`
            : `This changes ${pagesOf(pages.length)}, without new versions.`}
        </p>
      )}
      {shown > 0 && (
        <p>
          {shown === pages.length
            ? shown === 1
              ? "It is public"
              : "All of them are public"
            : `${shown} of them ${shown === 1 ? "is" : "are"} public`}
          , so {isPlain ? "the public list shows it too" : "the public list changes too"}.
        </p>
      )}
      {merges && <p>You can undo this right afterwards, but not later.</p>}
    </>
  );
}

type Renamed = Pick<Props, "follow" | "onSavedAgain"> & {
  from: string;
  to: string;
  merges: boolean;
  receipt: Pick<RenameTagResult, "renamedAt" | "pages">;
};

const draftsOf = (pages: Renamed["receipt"]["pages"], since: -1 | 0) =>
  new Map(
    pages.filter(({ draft }) => draft).map(({ id, draftRevision }) => [id, draftRevision + since]),
  );

/** Says that it is done, and how to go back. */
function tell(renamed: Renamed) {
  const { from, to, merges, receipt } = renamed;
  const count = receipt.pages.length;
  toast.success(merges ? `“${from}” merged into “${to}”` : `“${from}” renamed to “${to}”`, {
    // An earlier try had done it, whose answer got lost, and with it the way back.
    ...(count === 0 && { description: "It was done before, so it can’t be undone here." }),
    ...(count > 0 && {
      description: `${pagesOf(count)} changed`,
      duration: UNDO_MS,
      action: { label: "Undo", onClick: () => leaveMessage(() => undo(renamed)) },
    }),
  });
}

/** What undoing it leaves a page with, as far as the library shows it. */
function restored(
  { tags, draft }: ItemSummary,
  page: Renamed["receipt"]["pages"][number],
  names: { from: string; to: string },
) {
  const back = (tags: readonly string[], before: typeof page.draft) =>
    before && before !== "settled" ? restoreTag(tags, names, before) : tags;
  return page.version === 0
    ? { tags: back(tags, page.draft) }
    : { tags: back(tags, page.tags), ...(draft && { draft: back(draft.tags, page.draft) }) };
}

/** The message goes, and its button with it, so the keyboard has to be somewhere else. */
function leaveMessage(act: () => void) {
  // Leaving it leads to what had the focus before, which may be gone. Only then it can be moved.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const places = ["[data-action] button", "[data-item][aria-current]", "[data-heading]", "h1"];
  places.some((place) => {
    const element = document.querySelector<HTMLElement>(place);
    element?.focus({ preventScroll: true });
    // On a phone it may be covered.
    return !!element && document.activeElement === element;
  });
  act();
}

async function undo(renamed: Renamed) {
  const { from, to, receipt, follow, onSavedAgain } = renamed;
  const { renamedAt, pages } = receipt;
  const id = toast.loading("Undoing…");
  try {
    const undone = await api.undoRename({ from, to, renamedAt, pages });
    const ids = new Set(undone.pages);
    onSavedAgain(
      draftsOf(
        pages.filter(({ id }) => ids.has(id)),
        0,
      ),
    );
    if (ids.size === 0) {
      retagged();
      toast.error("Nothing was undone", { id, description: "The pages were changed again since." });
      return;
    }
    const before = new Map(pages.map((page) => [page.id, page]));
    await retagged((item) => {
      const page = ids.has(item.id) && before.get(item.id);
      return page ? restored(item, page, { from, to }) : undefined;
    });
    follow(to, from);
    const left = pages.length - ids.size;
    const stay =
      left === 1
        ? "1 page was changed since and stays as it is."
        : `${left} pages were changed since and stay as they are.`;
    toast.success(`“${from}” is back`, { id, description: left > 0 ? stay : undefined });
  } catch (failure) {
    // It may have been, if only the answer got lost.
    toast.error("Couldn’t confirm the undo", {
      id,
      description: (failure as Error).message,
      duration: UNDO_MS,
      action: { label: "Try again", onClick: () => leaveMessage(() => undo(renamed)) },
    });
  }
}
