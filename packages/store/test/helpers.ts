import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type AppError, type FileRef, sha256Hex, type VersionContent } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { beforeAll, expect } from "vitest";
import { type Actor, publishVersion, putBlob, type Store } from "./promised.ts";

export const store: Store = { db: env.DB, bucket: env.BUCKET };
export const actor: Actor = { workspaceId: "default", name: "eric" };

export function useDatabase() {
  beforeAll(() => applyD1Migrations(env.DB, env.MIGRATIONS));
}

export async function upload(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await Effect.runPromise(sha256Hex(bytes));
  await putBlob(store, hash, streamOf(bytes), bytes.length);
  return hash;
}

export function streamOf(bytes: Uint8Array): ReadableStream {
  const { readable, writable } = new FixedLengthStream(bytes.length);
  const writer = writable.getWriter();
  void writer.write(bytes).then(() => writer.close());
  return readable;
}

/** Uploads the files and returns the content that refers to them. */
export async function content(
  html: string,
  extra: Partial<Omit<VersionContent, "files">> & { files?: FileRef[] } = {},
): Promise<VersionContent> {
  const { files = [], ...metadata } = extra;
  const index = { kind: "site" as const, path: "index.html", sha256: await upload(html) };
  return { title: html, summary: "", tags: [], ...metadata, files: [index, ...files] };
}

export async function publish(itemId: string, expectedVersion: number, html: string, to = store) {
  return publishVersion(to, actor, itemId, { expectedVersion, content: await content(html) });
}

export async function expectCode(promise: Promise<unknown>, code: AppError["_tag"]) {
  await expect(promise).rejects.toMatchObject({ _tag: code });
}

export async function count(table: string, where = "true"): Promise<number> {
  const row = await store.db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** A store whose journal writes fail, as if R2 were unavailable. */
export const storeWithoutJournal: Store = {
  db: store.db,
  bucket: new Proxy(store.bucket, {
    get(target, property) {
      if (property === "put") {
        return (key: string, ...rest: [ReadableStream]) =>
          key.startsWith("journal/")
            ? Promise.reject(new Error("R2 is unavailable"))
            : target.put(key, ...rest);
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }),
};
