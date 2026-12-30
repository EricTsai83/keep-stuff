import type {
  ItemSummary,
  PreviewTarget,
  Scope,
  VersionSummary,
  Visibility,
} from "@keepstuff/core";
import { Globe, Link2, Lock, type LucideIcon } from "lucide-react";

/** A version of an item, by its number, or its draft. */
export type Shown = number | "draft";

/** Which one an address asks for. Without a version it is the latest. */
export const shownIn = ({ version }: Record<string, unknown>): { version?: Shown } =>
  version === "draft" || (Number.isSafeInteger(version) && Number(version) > 0)
    ? { version: version as Shown }
    : {};
export const searchFor = (version: Shown | null) => (version === null ? {} : { version });

export const VISIBILITY: Record<Visibility, { name: string; icon: LucideIcon; note: string }> = {
  private: { name: "Private", icon: Lock, note: "Only you, after signing in." },
  link: { name: "Link only", icon: Link2, note: "Anyone with the link. Not in the public list." },
  public: { name: "Public", icon: Globe, note: "Anyone. Shown in the public list." },
};

export const SCOPES: Record<Scope, { name: string; note: string }> = {
  read: { name: "Read", note: "Find and download pages, and export a backup." },
  write: { name: "Save drafts", note: "Add and update private drafts." },
  publish: { name: "Publish", note: "Add versions. Shared pages update right away." },
  share: { name: "Change sharing", note: "Let others see a page. Safer to do that here yourself." },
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

/** Said where a page stays as it is until somebody asks for what is new. As short as on a phone. */
export const newsOf = (next: Shown) =>
  `${next === "draft" ? "New draft saved" : `v${next} is out`}. Updating restarts the page.`;
export const LATE = "Open for a while, so links may not work.";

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
    .filter((word) => word && text.toLowerCase().includes(word));

/** Every word has to appear somewhere, in any order, as in the search of the API. */
export function matches(item: ItemSummary, query: string): boolean {
  const { id, title, summary, tags, visibility, draft } = item;
  const state = [VISIBILITY[visibility].name, draftAt(item) ? "draft" : ""];
  const drafted = draft ? [draft.title, draft.summary, ...draft.tags] : [];
  const text = [title, summary, ...tags, id, ...state, ...drafted].join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

// ── Times ────────────────────────────────────────────────────────────────────────────────────
// The same as on the public pages, which get this file as it is.
export { day, exact, inline, moment } from "@keepstuff/theme/time.js";
