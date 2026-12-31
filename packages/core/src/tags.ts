/** A page keeps its tags in up to two places. The draft counts only while it is not published. */
type Tagged = {
  readonly tags: readonly string[];
  readonly draft?: { readonly tags: readonly string[] } | undefined;
};
type Place = "tags" | "draft";
const PLACES: readonly Place[] = ["tags", "draft"];
const tagsAt = ({ tags, draft }: Tagged, place: Place) =>
  place === "tags" ? tags : (draft?.tags ?? []);

/** Whether a page has a tag, or its draft would give it one. */
export const hasTag = (page: Tagged, tag: string) =>
  PLACES.some((place) => tagsAt(page, place).includes(tag));

type Names = { readonly from: string; readonly to: string };
/** Whether a place had only the old name, or the other one too, which is what undoing has to know. */
export type NameBefore = "renamed" | "merged";
type Before = { readonly [place in Place]?: NameBefore };
/** The tags of the places that change. */
type Retagged = { readonly [place in Place]?: readonly string[] };

/** As every list of tags is kept. */
export const tidyTags = (tags: readonly string[]): readonly string[] => [...new Set(tags)].sort();
const swap = (tags: readonly string[], one: string, other: string) =>
  tidyTags(tags.map((tag) => (tag === one ? other : tag)));

/** What renaming a tag does to a page, or null if the page does not have it. */
export function renameTagIn(page: Tagged, { from, to }: Names) {
  const places = PLACES.filter((place) => tagsAt(page, place).includes(from));
  if (places.length === 0) return null;
  const each = <Value>(value: (tags: readonly string[]) => Value) =>
    Object.fromEntries(places.map((place) => [place, value(tagsAt(page, place))]));
  const retagged: Retagged = each((tags) => swap(tags, from, to));
  const before: Before = each((tags) => (tags.includes(to) ? "merged" : "renamed"));
  return { retagged, before };
}

/** Gives tags the old name back, provided they are as the renaming left them. */
export const restoreTag = (tags: readonly string[], { from, to }: Names, before: NameBefore) =>
  before === "merged" ? tidyTags([...tags, from]) : swap(tags, to, from);
