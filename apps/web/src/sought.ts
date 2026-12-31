/** What the list is narrowed to. */
type Sought = { query: string; filter: string; tag: string | null };
/** With what a tag in an item took the place of, and where that was. */
export type Search = Sought & { before: (Sought & { place: string }) | null };

/** The filter that lets everything through. */
export const ALL = "All items";
export const EVERYTHING: Search = { query: "", filter: ALL, tag: null, before: null };

/** With the tools above the list. There is no way back to what was there before then. */
export const seek = ({ query, filter, tag }: Search, next: Partial<Sought>): Search => ({
  ...{ query, filter, tag, ...next },
  before: null,
});

/** From an item, which stays in the list, so whatever else narrows it has to go. */
export const pick = ({ query, filter, tag }: Search, next: string, place: string): Search => ({
  ...EVERYTHING,
  tag: next,
  before: { query, filter, tag, place },
});

/** Back to what was there, but only in the same place. Anywhere else nobody would expect it. */
export function goBack(now: Search, place: string): Search {
  if (now.before?.place !== place) return seek(now, { tag: null });
  const { query, filter, tag } = now.before;
  return { query, filter, tag, before: null };
}
