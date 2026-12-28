import { sha256Hex } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { beforeEach, expect, it } from "vitest";
import {
  actor,
  count,
  expectCode,
  failingStore,
  interrupted,
  publish,
  rebuild,
  store,
  streamOf,
  takeSnapshot,
  upload,
  useDatabase,
  wipeDatabase,
} from "./helpers.ts";
import {
  clearCleanupProblem,
  deleteItem,
  getItem,
  getVersion,
  openLibraryFile,
  purgeDeletedItems,
  putBlob,
  RETENTION_DAYS,
  rebuildStep,
  runDailyMaintenance,
  runHourlyMaintenance,
  setSharing,
  sweepBlobs,
} from "./promised.ts";

/** What happens when long work is overtaken by something else, at the worst possible moment. */

useDatabase();
const DAY = 24 * 60 * 60 * 1000;
const { db, bucket } = store;
const later = () => Date.now() + 2 * DAY;

beforeEach(async () => {
  await wipeDatabase();
  await clearCleanupProblem(store);
  await db.prepare("DELETE FROM system_state").run();
  const { objects } = await bucket.list();
  if (objects.length > 0) await bucket.delete(objects.map(({ key }) => key));
});

const visibilityOf = async (itemId: string) =>
  (await getItem(store, actor, itemId)).item.visibility;
const keysUnder = async (prefix: string) =>
  (await bucket.list({ prefix })).objects.map(({ key }) => key);
const startsWith = (prefix: string) => (key: unknown) => String(key).startsWith(prefix);
const restoreDatabase = () => db.prepare("DELETE FROM system_state").run();

/** The journal shares "reborn" with everyone, but D1 has used its version for something else. */
async function reuseVersion() {
  await publish("reborn", 0, "the public page");
  await setSharing(store, actor, "reborn", { visibility: "public", expectedVersion: 1 });
  await wipeDatabase();
  await publish("reborn", 0, "something private");
}

async function rebuildUntil(phase: string) {
  let cursor: string | null = null;
  do cursor = (await rebuildStep(store, actor, cursor)).nextCursor;
  while (cursor && !cursor.startsWith(phase));
  return cursor;
}

it("shares nothing in a rebuild that another one has replaced", async () => {
  await reuseVersion();
  const first = await rebuildUntil("sharing");
  // Has forgotten the conflict, and not found it again yet.
  const { nextCursor: second } = await rebuildStep(store, actor, null);
  expect(await count("items", "has_conflict = 1")).toBe(0);
  await expectCode(rebuildStep(store, actor, first), "VERSION_CONFLICT");
  expect(await visibilityOf("reborn")).toBe("private");

  let cursor = second;
  while (cursor) cursor = (await rebuildStep(store, actor, cursor)).nextCursor;
  expect(await visibilityOf("reborn")).toBe("private");
});

it("shares nothing in a step that was under way when another rebuild was started", async () => {
  await reuseVersion();
  const cursor = await rebuildUntil("sharing");
  const overtaken = interrupted("get", "after", startsWith("journal/sharing/reborn/"), () =>
    rebuildStep(store, actor, null),
  );
  await rebuildStep(overtaken, actor, cursor);
  expect(await visibilityOf("reborn")).toBe("private");
});

it("does not take a rebuild for finished that was replaced during its last step", async () => {
  await publish("a", 0, "one");
  const cursor = await rebuildUntil("files");
  const overtaken = interrupted(
    "list",
    "after",
    () => true,
    () => rebuildStep(store, actor, null),
  );
  await expectCode(rebuildStep(overtaken, actor, cursor), "VERSION_CONFLICT");
  expect(await count("system_state", "key = 'rebuilt_at'")).toBe(0);
  await rebuild();
  expect(await count("system_state", "key = 'rebuilt_at'")).toBe(1);
});

it("keeps a conflict that a rebuild finds while the hourly job compares", async () => {
  await publish("a", 0, "one");
  let isLast = false;
  const overtaken = interrupted(
    "list",
    "after",
    (options) => {
      const { prefix } = options as { prefix: string };
      isLast ||= prefix === "journal/versions/";
      return isLast;
    },
    async () => {
      await rebuildStep(store, actor, null);
      await db.prepare("UPDATE items SET has_conflict = 1").run();
    },
  );
  expect(await runHourlyMaintenance(overtaken)).toMatchObject({ state: "current" });
  expect(await count("items", "has_conflict = 1")).toBe(1);
});

const hash = (text: string) => Effect.runPromise(sha256Hex(text));
const bytesOf = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  return [streamOf(bytes), bytes.length] as const;
};
const readPage = async (itemId: string) => {
  const from = { version: 1 };
  const { body } = await openLibraryFile(store, actor, itemId, from, "site", "index.html");
  return new Response(body).text();
};

it("does not remove an upload that a rebuild has begun to use", async () => {
  await publish("damaged", 0, "bytes");
  const [{ sha256 } = { sha256: "" }] = (await getVersion(store, actor, "damaged", 1)).files;
  await bucket.delete(await keysUnder("blobs/"));
  await runDailyMaintenance(store, later());
  const paused = interrupted("put", "after", startsWith("blobs/"), rebuild);
  await putBlob(paused, sha256, ...bytesOf("bytes"));
  expect(await readPage("damaged")).toBe("bytes");
});

it("leaves the copy of a slower simultaneous upload to the cleanup", async () => {
  let sha256 = "";
  const paused = interrupted("put", "after", startsWith("blobs/"), async () => {
    sha256 = await upload("both");
  });
  await putBlob(paused, await hash("both"), ...bytesOf("both"));
  expect(await keysUnder(`blobs/${sha256}/`)).toHaveLength(2);
  await publish("twice", 0, "both");
  await runDailyMaintenance(store, later());
  expect(await keysUnder(`blobs/${sha256}/`)).toHaveLength(1);
  expect(await readPage("twice")).toBe("both");
});

/** More than one deletion in R2 can take. */
const MANY = 1001;
const fill = async (keyOf: (i: number) => string) => {
  for (let start = 1; start <= MANY; start += 100) {
    const numbers = Array.from({ length: Math.min(100, MANY - start + 1) }, (_, i) => start + i);
    await Promise.all(numbers.map((i) => bucket.put(keyOf(i), "x")));
  }
};
const countObjects = async (prefix: string) => {
  let total = 0;
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({ prefix, cursor });
    total += page.objects.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return total;
};

it("asks again before every batch of unused files that it erases", async () => {
  await db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MANY})
       INSERT INTO blobs (sha256, r2_key, size, created_at)
       SELECT printf('%064x', i), printf('blobs/%064x/x', i), 1, '2026-01-01T00:00:00.000Z' FROM n`,
    )
    .run();
  await fill((i) => `blobs/${i.toString(16).padStart(64, "0")}/x`);
  const restored = interrupted("delete", "after", () => true, restoreDatabase);
  await expect(sweepBlobs(restored, later())).rejects.toThrow("restored while");
  expect(await countObjects("blobs/")).toBe(1);
});

it("asks again before every batch of records that it erases", async () => {
  await publish("gone", 0, "gone");
  await deleteItem(store, actor, "gone", { expectedVersion: 1, expectedDraftRevision: 0 });
  await fill((i) => `journal/versions/gone/${String(i).padStart(8, "0")}.json`);
  const restored = interrupted("delete", "after", () => true, restoreDatabase);
  const afterRetention = Date.now() + (RETENTION_DAYS + 1) * DAY;
  await expect(purgeDeletedItems(restored, afterRetention)).rejects.toThrow("restored while");
  expect(await countObjects("journal/versions/gone/")).toBe(1);
  expect(await count("versions", "item_id = 'gone'")).toBe(1);
  expect(await count("items", "purged_at IS NOT NULL")).toBe(0);
});

it("erases nothing from D1 once it was restored", async () => {
  await publish("gone", 0, "gone");
  await deleteItem(store, actor, "gone", { expectedVersion: 1, expectedDraftRevision: 0 });
  const isLast = startsWith("journal/versions/gone/");
  const restored = interrupted("delete", "after", (keys) => isLast(String(keys)), restoreDatabase);
  const afterRetention = Date.now() + (RETENTION_DAYS + 1) * DAY;
  await purgeDeletedItems(restored, afterRetention).catch(() => null);
  expect(await count("versions", "item_id = 'gone'")).toBe(1);
  expect(await count("items", "purged_at IS NOT NULL")).toBe(0);
});

it.each(["works", "fails"])(
  "remembers a withdrawal of what a restored database shows as private, if R2 %s",
  async (state) => {
    await publish("a", 0, "one");
    const rewind = await takeSnapshot();
    await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
    await rewind();
    const offline = failingStore("list", startsWith("journal/sharing/"));
    const target = state === "fails" ? offline : store;
    const { journalPending } = await setSharing(target, actor, "a", { visibility: "private" });
    expect(journalPending).toBe(state === "fails");
    await rebuild();
    expect(await visibilityOf("a")).toBe("private");
  },
);

it("adds no record when an item is made private twice", async () => {
  await publish("a", 0, "one");
  await setSharing(store, actor, "a", { visibility: "private" });
  expect(await keysUnder("journal/sharing/a/")).toEqual([]);
  await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
  for (let i = 0; i < 2; i++) await setSharing(store, actor, "a", { visibility: "private" });
  expect(await keysUnder("journal/sharing/a/")).toHaveLength(2);
});
