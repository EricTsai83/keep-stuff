import type { PublicUrls } from "./urls.ts";

/**
 * The documents about shared items that anyone may read. The content Worker makes them, and the
 * website, the CLI and other programs read them, so fields are only ever added.
 */
export type PublicListItem = PublicUrls & {
  id: string;
  title: string;
  summary: string;
  tags: readonly string[];
  version: number;
  publishedAt: string;
};

/** `/explore/index.json`, with the latest first. */
export type PublicList = { items: readonly PublicListItem[] };
