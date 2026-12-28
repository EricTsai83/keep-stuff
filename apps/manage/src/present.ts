import {
  type ItemDetail,
  type ItemSummary,
  type Origins,
  type PublishResult,
  publicUrls,
  type ShareResult,
  type VersionSummary,
} from "@keepstuff/core";
import type { LibraryItem, LibraryVersion, PublishedVersion, Sharing } from "@keepstuff/store";

/** Adds the links that depend on where this installation runs. */
export class Presenter {
  readonly #origins: Origins;

  constructor(env: Pick<Env, "CONTENT_ORIGIN" | "SITE_ORIGIN">) {
    this.#origins = { site: env.SITE_ORIGIN, content: env.CONTENT_ORIGIN };
  }

  manageUrl(itemId: string): string {
    return `${this.#origins.site}/items/${itemId}`;
  }

  item({ publicId, ...item }: LibraryItem): ItemSummary {
    const { shareUrl } = this.#urls({ ...item, publicId }, item.latestVersion);
    return { ...item, shareUrl, manageUrl: this.manageUrl(item.id) };
  }

  itemDetail(item: LibraryItem, versions: LibraryVersion[]): ItemDetail {
    return {
      ...this.item(item),
      versions: versions.map(
        (version): VersionSummary => ({
          ...version,
          versionUrl: this.#urls(item, version.version).versionUrl,
        }),
      ),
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
    const { shareUrl, versionUrl } = this.#urls(sharing, sharing.latestVersion);
    return {
      ok: true,
      id: itemId,
      visibility: sharing.visibility,
      shareUrl,
      versionUrl,
      manageUrl: this.manageUrl(itemId),
      journalPending: sharing.journalPending,
    };
  }

  #urls(item: Pick<LibraryItem, "publicId" | "visibility">, version: number) {
    return publicUrls(this.#origins, item, version);
  }
}
