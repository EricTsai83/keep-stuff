import {
  type DeletionEntry,
  type DraftDetail,
  type DurableRecord,
  type ErrorBody,
  encodePath,
  type FileKind,
  type ItemDetail,
  type ItemPage,
  type PublishResult,
  type SaveDraftResult,
  type ShareResult,
  type SharingRecord,
  type VersionContent,
  type VersionDetail,
  type Visibility,
} from "@keepstuff/core";
import type { Connection } from "./credentials.ts";
import { CliError } from "./errors.ts";

const ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;
/** A longer wait is for the user to decide on. */
const LONGEST_WAIT_MS = 10_000;

/**
 * Talks to the management API. Every write is safe to repeat, because the server recognizes a
 * retry, so brief outages are retried here instead of being passed on.
 */
export class ApiClient {
  readonly url: string;
  readonly #token: string;

  constructor({ url, token }: Connection) {
    this.url = url;
    this.#token = token;
  }

  listItems(query: Record<string, string | undefined>): Promise<ItemPage> {
    const entries = Object.entries(query).filter((entry): entry is [string, string] => !!entry[1]);
    return this.#json("GET", `/items?${new URLSearchParams(entries)}`);
  }

  getItem(id: string): Promise<ItemDetail> {
    return this.#json("GET", `/items/${id}`);
  }

  getVersion(id: string, version: number): Promise<VersionDetail> {
    return this.#json("GET", `/items/${id}/versions/${version}`);
  }

  getDraft(id: string): Promise<DraftDetail> {
    return this.#json("GET", `/items/${id}/draft`);
  }

  async getSharing(id: string): Promise<SharingRecord | null> {
    const body = await this.#json<{ sharing: SharingRecord | null }>("GET", `/items/${id}/sharing`);
    return body.sharing;
  }

  async listDeletions(): Promise<DeletionEntry[]> {
    return (await this.#json<{ deletions: DeletionEntry[] }>("GET", "/deletions")).deletions;
  }

  async download(
    id: string,
    from: number | "draft",
    kind: FileKind,
    path: string,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const base = from === "draft" ? "draft" : `versions/${from}`;
    const url = `/items/${id}/${base}/files/${kind}/${encodePath(path)}`;
    return this.#send("GET", url, undefined, async (response) => {
      return new Uint8Array(await response.arrayBuffer());
    });
  }

  async findMissing(sha256: string[]): Promise<string[]> {
    const body = await this.#json<{ missing: string[] }>("POST", "/blobs/missing", { sha256 });
    return body.missing;
  }

  async upload(sha256: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.#send("PUT", `/blobs/${sha256}`, bytes, (response) => response.arrayBuffer());
  }

  saveDraft(
    id: string,
    input: { expectedRevision: number; baseVersion: number; content: VersionContent },
  ): Promise<SaveDraftResult> {
    return this.#json("PUT", `/items/${id}/draft`, input);
  }

  publish(
    id: string,
    input: { expectedVersion: number } & ({ content: VersionContent } | { draftRevision: number }),
  ): Promise<PublishResult> {
    return this.#json("POST", `/items/${id}/versions`, input);
  }

  share(id: string, visibility: Visibility, expectedVersion?: number): Promise<ShareResult> {
    // If the answer gets lost, the owner may have stopped sharing before a repeat arrives, which
    // would then undo that. Going private again harms nobody.
    const attempts = visibility === "private" ? ATTEMPTS : 1;
    return this.#json("PUT", `/items/${id}/sharing`, { visibility, expectedVersion }, attempts);
  }

  recordBackup(): Promise<unknown> {
    return this.#json("POST", "/backups");
  }

  restoreRecord(record: DurableRecord): Promise<unknown> {
    return this.#json("POST", "/restore/records", record);
  }

  async #json<T>(method: string, path: string, body?: unknown, attempts = ATTEMPTS): Promise<T> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return this.#send(method, path, payload, (response) => response.json() as Promise<T>, attempts);
  }

  /** `read` runs as part of the attempt, so an answer that breaks off is asked for again too. */
  async #send<T>(
    method: string,
    path: string,
    body: string | Uint8Array<ArrayBuffer> | undefined,
    read: (response: Response) => Promise<T>,
    attempts = ATTEMPTS,
  ): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.#token}` };
    if (typeof body === "string") headers["Content-Type"] = "application/json";

    for (let attempt = 1; ; attempt++) {
      let failure: CliError;
      let wait = RETRY_DELAY_MS * 2 ** (attempt - 1);
      try {
        const url = `${this.url}/api/v1${path}`;
        // Never follow a redirect: it would lead to a sign-in page, not to the API.
        const response = await fetch(url, { method, headers, body, redirect: "manual" });
        if (response.ok) return await read(response);
        failure = await toError(response);
        const requested = Number(response.headers.get("Retry-After") ?? 0) * 1000;
        if (requested > wait) wait = Math.min(requested, LONGEST_WAIT_MS);
      } catch (error) {
        const reason = error instanceof Error ? (error.cause ?? error) : error;
        failure = new CliError("UNAVAILABLE", `Could not reach ${this.url}: ${reason}`);
      }
      if (failure.code !== "UNAVAILABLE" || attempt >= attempts) throw failure;
      // Uploads run side by side. Spreading them out keeps them from all returning at once.
      await new Promise((resolve) => setTimeout(resolve, wait * (1 + Math.random() / 2)));
    }
  }
}

async function toError(response: Response): Promise<CliError> {
  const text = await response.text();
  try {
    const { code, message, details } = (JSON.parse(text) as ErrorBody).error;
    return new CliError(code, message, details);
  } catch {
    // Not from KeepStuff: a proxy, or Cloudflare Access guarding the API path by mistake.
    const isOutage = response.status >= 500 || response.status === 429;
    const code = isOutage ? "UNAVAILABLE" : "INTERNAL";
    return new CliError(code, `Unexpected answer from the server (HTTP ${response.status})`);
  }
}
