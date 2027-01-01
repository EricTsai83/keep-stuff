import {
  type ItemDetail,
  type ItemSummary,
  managePath,
  type Origins,
  ownThumbnailPath,
  type PublishResult,
  publicUrls,
  type SharedAddress,
  type ShareResult,
  type TagsRecord,
  type VersionSummary,
} from "@keepstuff/core";
import type { LibraryItem, LibraryVersion, PublishedVersion, Sharing } from "@keepstuff/store";

type LibraryDetail = {
  readonly item: LibraryItem;
  readonly versions: readonly LibraryVersion[];
  readonly tagsRecord: TagsRecord | null;
};

/** Adds the links that depend on where this installation runs. */
export class Presenter {
  readonly #origins: Origins;

  constructor(env: Pick<Env, "CONTENT_ORIGIN" | "SITE_ORIGIN">) {
    this.#origins = { site: env.SITE_ORIGIN, content: env.CONTENT_ORIGIN };
  }

  manageUrl(itemId: string): string {
    return this.#origins.site + managePath(itemId);
  }

  item({ shareKey, thumbnail, ...item }: LibraryItem): ItemSummary {
    const { shareUrl } = this.#urls({ ...item, shareKey }, item.latestVersion);
    return { ...item, shareUrl, manageUrl: this.manageUrl(item.id) };
  }

  /** With its picture, which only opens for somebody who is signed in. */
  pictured(item: LibraryItem): ItemSummary {
    const { id, thumbnail } = item;
    const path = thumbnail && ownThumbnailPath(id, thumbnail);
    return { ...this.item(item), ...(path && { thumbnailUrl: this.#origins.site + path }) };
  }

  itemDetail({ item, versions, tagsRecord }: LibraryDetail): ItemDetail {
    return {
      ...this.item(item),
      versions: versions.map(
        (version): VersionSummary => ({
          ...version,
          versionUrl: this.#urls(item, version.version).versionUrl,
        }),
      ),
      tagsRecord,
    };
  }

  published(item: LibraryItem, result: PublishedVersion): PublishResult {
    return {
      ok: true,
      id: item.id,
      version: result.version,
      publishedAt: result.publishedAt,
      visibility: item.visibility,
      ...this.#urls(item, result.version),
      manageUrl: this.manageUrl(item.id),
      journalPending: result.journalPending,
    };
  }

  shared(itemId: string, sharing: Sharing): ShareResult {
    const { shareUrl, versionUrl } = this.#urls({ ...sharing, id: itemId }, sharing.latestVersion);
    return {
      ok: true,
      id: itemId,
      visibility: sharing.visibility,
      sharingRevision: sharing.sharingRevision,
      latestVersion: sharing.latestVersion,
      shareUrl,
      versionUrl,
      manageUrl: this.manageUrl(itemId),
      journalPending: sharing.journalPending,
    };
  }

  #urls(item: SharedAddress, version: number) {
    return publicUrls(this.#origins, item, version);
  }
}
