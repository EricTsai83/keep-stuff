import type { Visibility } from "./access.ts";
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
  /** A picture of it, once there is one. Another picture has another address. */
  thumbnailUrl?: string;
};

/** `/explore/index.json`, with the latest first. */
export type PublicList = { items: readonly PublicListItem[] };

/** `/a/{name}/latest.json`: what a share page is about. */
export type SharedPage = PublicUrls & {
  id: string;
  visibility: Visibility;
  version: number;
  title: string;
  summary: string;
  publishedAt: string;
};

export type SharedPageVersion = {
  version: number;
  title: string;
  publishedAt: string;
  url: string;
};

/** `/a/{name}/versions.json`, with the latest first. */
export type SharedVersions = {
  id: string;
  latestVersion: number;
  versions: readonly SharedPageVersion[];
};
