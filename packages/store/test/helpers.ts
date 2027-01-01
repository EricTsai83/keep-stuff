import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type AppError, type FileRef, sha256Hex, type VersionContent } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { beforeAll, beforeEach, expect } from "vitest";
import { type Actor, publishVersion, putBlob, rebuildStep, type Store } from "./promised.ts";

export const store: Store = { db: env.DB, bucket: env.BUCKET };
export const actor: Actor = { workspaceId: "default", name: "eric" };

/** Every test starts with nothing, so that none depends on the ones before it. */
export function useDatabase() {
  beforeAll(() => applyD1Migrations(env.DB, env.MIGRATIONS));
  beforeEach(eraseEverything);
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

const TABLES = [
  "thumbnails",
  "version_files",
  "versions",
  "draft_files",
  "drafts",
  "items",
  "blobs",
];
export async function wipeDatabase() {
  for (const table of TABLES) await store.db.prepare(`DELETE FROM ${table}`).run();
}

async function eraseEverything() {
  await wipeDatabase();
  // The guests go with their accounts.
  for (const table of ["system_state", "api_tokens", '"user"', "past_trials"]) {
    await store.db.prepare(`DELETE FROM ${table}`).run();
  }
  await store.db.prepare("DELETE FROM workspaces WHERE id <> 'default'").run();
  await eraseBucket();
}

export async function eraseBucket(prefix = "") {
  let page: R2Objects;
  do {
    page = await store.bucket.list({ prefix });
    if (page.objects.length > 0) await store.bucket.delete(page.objects.map(({ key }) => key));
  } while (page.truncated);
}

export async function rebuild() {
  const missing: string[] = [];
  const conflicts: string[] = [];
  let cursor: string | null = null;
  do {
    const step = await rebuildStep(store, actor, cursor);
    missing.push(...step.missingFiles);
    conflicts.push(...step.conflicts);
    cursor = step.nextCursor;
  } while (cursor);
  return { missing, conflicts };
}

/** Remembers D1 as it is. The result puts it back, as restoring it to a point in time would. */
export async function takeSnapshot() {
  const tables = TABLES.toReversed();
  const rows = await Promise.all(
    tables.map((table) =>
      store.db.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>(),
    ),
  );
  return async () => {
    await wipeDatabase();
    for (const [i, { results }] of rows.entries()) {
      for (const row of results) {
        const columns = Object.keys(row);
        const values = columns.map((_, n) => `?${n + 1}`);
        await store.db
          .prepare(`INSERT INTO ${tables[i]} (${columns}) VALUES (${values})`)
          .bind(...Object.values(row))
          .run();
      }
    }
  };
}

/** A store where something else happens at the first matching call, before or after it. */
export function interrupted(
  method: "get" | "put" | "list" | "delete",
  when: "before" | "after",
  isMeant: (first: unknown) => boolean,
  event: () => Promise<unknown>,
): Store {
  let hasHappened = false;
  return {
    db: store.db,
    bucket: new Proxy(store.bucket, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        return async (...input: unknown[]) => {
          const isNow = property === method && !hasHappened && isMeant(input[0]);
          if (isNow) hasHappened = true;
          if (isNow && when === "before") await event();
          const result = await value.apply(target, input);
          if (isNow && when === "after") await event();
          return result;
        };
      },
    }),
  };
}

/** A store in which reading or writing some keys fails. */
export function failingStore(
  method: "get" | "put" | "list",
  isAffected: (key: string) => boolean,
): Store {
  const lost = () => Promise.reject(new Error("Network connection lost."));
  return {
    db: store.db,
    bucket: new Proxy(store.bucket, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property !== method) return value.bind(target);
        return async (first: unknown, ...rest: unknown[]) => {
          const key = typeof first === "string" ? first : ((first as R2ListOptions).prefix ?? "");
          if (!isAffected(key)) return value.call(target, first, ...rest);
          if (method !== "get") return lost();
          const object = await target.get(key);
          return object && { ...object, etag: object.etag, text: lost, json: lost };
        };
      },
    }),
  };
}

/**
 * A store where something else happens around the queries that match, one event for each. A batch is
 * one query, and matches if any statement in it does.
 */
export function interruptedQuery(
  when: "before" | "after",
  sql: string | RegExp,
  ...events: (() => Promise<unknown>)[]
): Store {
  const isMeant = (text: string) => (typeof sql === "string" ? text.includes(sql) : sql.test(text));
  const paused = new WeakSet<D1PreparedStatement>();
  const around = async <Result>(query: () => Promise<Result>) => {
    const event = events.shift();
    if (when === "before") await event?.();
    const result = await query();
    if (when === "after") await event?.();
    return result;
  };
  const pausing = (statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property === "bind") return (...input: unknown[]) => pausing(target.bind(...input));
        return (...input: unknown[]) => around(() => value.apply(target, input));
      },
    });
    paused.add(proxy);
    return proxy;
  };
  return {
    db: new Proxy(store.db, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        if (property === "batch") {
          return (statements: D1PreparedStatement[]) => {
            const query = () => target.batch(statements);
            return statements.some((one) => paused.has(one)) ? around(query) : query();
          };
        }
        if (property !== "prepare") return value.bind(target);
        return (text: string) =>
          isMeant(text) ? pausing(target.prepare(text)) : target.prepare(text);
      },
    }),
    bucket: store.bucket,
  };
}
