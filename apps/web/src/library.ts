import {
  hasWords,
  type ItemSummary,
  isItemId,
  type PreviewTarget,
  type Scope,
  type VersionSummary,
  type Visibility,
} from "@keepstuff/core";
import { Globe, Link2, Lock, type LucideIcon } from "lucide-react";

/** The item that an address names, or false, which leaves the address to the page for unknown ones. */
export const itemIn = ({ id }: { id: string }) => isItemId(id) && { id };

/** A version of an item, by its number, or its draft. */
export type Shown = number | "draft";

/** Which one an address asks for. Without a version, or with one that makes no sense, the latest. */
export function shownIn({ version }: Record<string, unknown>): { version?: Shown | undefined } {
  if (version === "draft") return { version };
  // Said in so many words, as the router would keep what it was asked for.
  return { version: /^[1-9]\d{0,8}$/.test(String(version)) ? Number(version) : undefined };
}
export const searchFor = (version: Shown | null) => (version === null ? {} : { version });

export const VISIBILITY: Record<Visibility, { name: string; icon: LucideIcon; note: string }> = {
  private: { name: "Private", icon: Lock, note: "Only you, after signing in." },
  link: { name: "Link only", icon: Link2, note: "Anyone with the link. Not in Explore." },
  public: { name: "Public", icon: Globe, note: "Anyone. Shown in Explore." },
};

export const SCOPES: Record<Scope, { name: string; note: string; forGuests?: string }> = {
  read: {
    name: "Read",
    note: "Find and download pages, and export a backup.",
    forGuests: "Find and download pages.",
  },
  write: { name: "Save drafts", note: "Add and update private drafts." },
  publish: {
    name: "Publish",
    note: "Publish new pages and versions. Shared pages update right away.",
    forGuests: "Publish new pages and versions.",
  },
  share: {
    name: "Change sharing",
    note: "Change who can view a page. Safer to keep that for yourself.",
  },
  restore: {
    name: "Import a backup",
    note: "Only works during maintenance. Also needs Read and Save drafts. Revoke it afterwards.",
  },
};
export const SCOPE_ORDER = Object.keys(SCOPES) as Scope[];

// ── What an item is like ─────────────────────────────────────────────────────────────────────

type Item = Pick<
  ItemSummary,
  "latestVersion" | "draftRevision" | "hasUnpublishedChanges" | "draftUpdatedAt" | "publishedAt"
>;

/** When the draft was saved, if it has something that is not published. */
export const draftAt = (item: Item) => (item.hasUnpublishedChanges ? item.draftUpdatedAt : null);
/** When it was last published or saved. */
export const touched = (item: Item) =>
  [draftAt(item) ?? "", item.publishedAt ?? ""].sort().at(-1) as string;
export const draftIsNewer = (item: Item) => !!draftAt(item) && draftAt(item) === touched(item);
/** What is shown unless something else is asked for. */
export const latestOf = (item: Item): Shown => item.latestVersion || "draft";
export const targetOf = (item: Item, shown: Shown): PreviewTarget =>
  shown === "draft"
    ? { type: "draft", number: item.draftRevision }
    : { type: "version", number: shown };
export const isShared = (item: Pick<ItemSummary, "visibility">) => item.visibility !== "private";
export const nameOf = (shown: Shown) => (shown === "draft" ? "Draft" : `v${shown}`);

const RESTARTS = "Updating restarts the page.";
/** Said where a page stays as it is until somebody asks for what is new. As short as on a phone. */
export const newsOf = (next: Shown) =>
  `${next === "draft" ? "New draft saved" : `v${next} is out`}. ${RESTARTS}`;
/** The same after the author has renamed a tag, or undone that, which saves the draft again. */
export const RETAGGED = `Only its tags changed. ${RESTARTS}`;
export const LATE = "Links in here may have expired.";

/** Every version keeps the title it was published with, and a draft may have another one. */
export const titleOf = (
  item: ItemSummary,
  versions: readonly VersionSummary[] | undefined,
  shown: Shown | null,
) =>
  (shown === "draft"
    ? item.draft?.title
    : versions?.find(({ version }) => version === shown)?.title) ?? item.title;

/** The words of a search that are in a text. */
export const within = (text: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word && hasWords([text], word));

export function matches(item: ItemSummary, query: string): boolean {
  const { id, title, summary, tags, visibility, draft } = item;
  const state = [VISIBILITY[visibility].name, draftAt(item) ? "draft" : ""];
  const drafted = draft ? [draft.title, draft.summary, ...draft.tags] : [];
  return hasWords([title, summary, ...tags, id, ...state, ...drafted], query);
}

/** Something in the public list has no draft. */
type Tagged = Pick<ItemSummary, "tags"> & { draft?: ItemSummary["draft"] };
/** Those that nobody sees before the draft is published. */
export const draftTagsOf = ({ tags, draft }: Tagged) =>
  (draft?.tags ?? []).filter((tag) => !tags.includes(tag));
/** Both, as in the search. */
export const tagsIn = (item: Tagged) => [...item.tags, ...draftTagsOf(item)];

/** So that "v2" comes before "v10". Always the same way round, also for "v2" and "v02". */
function orderIn(language?: string) {
  const { compare } = new Intl.Collator(language, { numeric: true });
  return (a: string, b: string) => compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}
/** As in the language of the browser. */
export const byName = orderIn();
/** For what the server writes too. If the browser had another order, the page would start anew. */
const byNameAnywhere = orderIn("en");

/**
 * The tags of all items, the most used first, with how many of those that fit have each. They keep
 * their order whatever is looked for. The chosen one stays, so that it can be let go.
 */
export function tagsOf<Item extends Tagged>(
  items: readonly Item[],
  fits: (item: Item) => boolean | undefined,
  chosen: string | null,
): [tag: string, count: number][] {
  const uses = new Map<string, { all: number; fitting: number }>();
  if (chosen !== null) uses.set(chosen, { all: 0, fitting: 0 });
  for (const item of items) {
    const isFitting = fits(item);
    for (const tag of tagsIn(item)) {
      const use = uses.get(tag) ?? { all: 0, fitting: 0 };
      uses.set(tag, { all: use.all + 1, fitting: use.fitting + (isFitting ? 1 : 0) });
    }
  }
  return [...uses]
    .filter(([tag, { fitting }]) => fitting > 0 || tag === chosen)
    .sort(([a, one], [b, other]) => other.all - one.all || byNameAnywhere(a, b))
    .map(([tag, { fitting }]) => [tag, fitting]);
}
