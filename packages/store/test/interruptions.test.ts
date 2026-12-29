import { sha256Hex } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { beforeEach, expect, it } from "vitest";
import {
  actor,
  count,
  expectCode,
  failingStore,
  interrupted,
  interruptedQuery,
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
  countPendingJournal,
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
const hasPrefix = (prefix: string) => (options: unknown) =>
  (options as R2ListOptions).prefix === prefix;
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
  await expectCode(rebuildStep(overtaken, actor, cursor), "VERSION_CONFLICT");
  expect(await visibilityOf("reborn")).toBe("private");
});

it("adds no version in a step that was under way when another rebuild was started", async () => {
  // One more than a step reads, so that the conflict is found in another step than the last one.
  for (let i = 0; i <= 20; i++) await publish("reborn", i, `private page ${i}`);
  await wipeDatabase();
  await publish("reborn", 0, "the public page");
  await db.prepare("UPDATE items SET visibility = 'public', public_id = 'key'").run();
  const cursor = await rebuildUntil("versions");
  const second = (await rebuildStep(store, actor, cursor)).nextCursor;
  expect(second).toMatch(/^versions:.+:.+/);
  expect(await count("items", "has_conflict = 1")).toBe(1);

  let replacement: string | null = null;
  const overtaken = interrupted("list", "after", hasPrefix("journal/versions/"), async () => {
    replacement = (await rebuildStep(store, actor, null)).nextCursor;
  });
  await expectCode(rebuildStep(overtaken, actor, second), "VERSION_CONFLICT");
  while (replacement) {
    replacement = (await rebuildStep(store, actor, replacement)).nextCursor;
  }
  const { item, versions } = await getItem(store, actor, "reborn");
  expect(versions.map(({ title }) => title)).toEqual(["the public page"]);
  expect(item.latestVersion).toBe(1);
});

it("lets no step of a finished rebuild count for a later one", async () => {
  await publish("a", 0, "one");
  const last = await rebuildUntil("files");
  await rebuildStep(store, actor, last);
  expect(await count("system_state", "key = 'rebuilt_at'")).toBe(1);
  // What closing the site does. See scripts/production.ts.
  await db.prepare("DELETE FROM system_state WHERE key = 'rebuilt_at'").run();
  await expectCode(rebuildStep(store, actor, last), "VERSION_CONFLICT");
  expect(await count("system_state", "key = 'rebuilt_at'")).toBe(0);

  await rebuild();
  await rebuildStep(store, actor, null);
  expect(await count("system_state", "key = 'rebuilt_at'")).toBe(0);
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
      isLast ||= hasPrefix("journal/versions/")(options);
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

it("does not erase the copy that a rebuild has just moved a file to", async () => {
  await publish("moved", 0, "bytes");
  const [lost = ""] = await keysUnder("blobs/");
  const copy = `${lost}-repaired`;
  await bucket.put(copy, "bytes");
  await bucket.delete(lost);
  // Too new for the cleanup to look for a copy itself.
  await db
    .prepare("UPDATE blobs SET created_at = ?1")
    .bind(new Date(later() + DAY).toISOString())
    .run();
  const overtaken = interruptedQuery("before", "SELECT sha256, r2_key FROM blobs", async () => {
    await db.prepare("UPDATE blobs SET created_at = ?1").bind(new Date(0).toISOString()).run();
    await rebuild();
  });
  await runDailyMaintenance(overtaken, later()).catch(() => null);
  expect(await readPage("moved")).toBe("bytes");
});

it("stops a cleanup when a rebuild is started", async () => {
  await bucket.put("blobs/unused/x", "x");
  const overtaken = interrupted("list", "after", hasPrefix("blobs/"), () =>
    rebuildStep(store, actor, null),
  );
  await expect(sweepBlobs(overtaken, later())).rejects.toThrow("while the cleanup was running");
  expect(await keysUnder("blobs/unused/")).toHaveLength(1);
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
  await expect(sweepBlobs(restored, later())).rejects.toThrow("while the cleanup was running");
  expect(await countObjects("blobs/")).toBe(1);
});

it("asks again before every batch of records that it erases", async () => {
  await publish("gone", 0, "gone");
  await deleteItem(store, actor, "gone", { expectedVersion: 1, expectedDraftRevision: 0 });
  await fill((i) => `journal/versions/gone/${String(i).padStart(8, "0")}.json`);
  const restored = interrupted("delete", "after", () => true, restoreDatabase);
  const afterRetention = Date.now() + (RETENTION_DAYS + 1) * DAY;
  await expect(purgeDeletedItems(restored, afterRetention)).rejects.toThrow(
    "while the cleanup was running",
  );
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

it("keeps a withdrawal that is made while a rebuild finishes", async () => {
  await publish("a", 0, "one");
  const rewind = await takeSnapshot();
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  await rewind();
  const overtaken = interrupted("list", "after", hasPrefix("journal/sharing/a/"), rebuild);
  const result = await setSharing(overtaken, actor, "a", { visibility: "private" });
  expect(result.visibility).toBe("private");
  expect(await visibilityOf("a")).toBe("private");
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("keeps a withdrawal that the journal could not take while a rebuild was sharing", async () => {
  await publish("a", 0, "one");
  await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
  const rewind = await takeSnapshot();
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  await rewind();
  const cursor = await rebuildUntil("sharing");
  const offline = failingStore("put", startsWith("journal/sharing/"));
  const overtaken = interrupted("get", "after", startsWith("journal/sharing/a/"), () =>
    setSharing(offline, actor, "a", { visibility: "private" }),
  );
  const { nextCursor: last } = await rebuildStep(overtaken, actor, cursor);
  expect(await visibilityOf("a")).toBe("private");
  // It is not over before the journal has the withdrawal.
  await expectCode(rebuildStep(offline, actor, last), "UNAVAILABLE");
  await rebuildStep(store, actor, last);
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it.each(["at once", "one after the other, while R2 cannot be read"])(
  "revives no withdrawn link when a restored item is shared twice, %s",
  async (order) => {
    await publish("a", 0, "one");
    const link = { visibility: "link" as const, expectedVersion: 1 };
    const everyone = { visibility: "public" as const, expectedVersion: 1 };
    await setSharing(store, actor, "a", link);
    const rewind = await takeSnapshot();
    await setSharing(store, actor, "a", { visibility: "private" });
    await rewind();
    if (order === "at once") {
      const overtaken = interrupted("list", "before", hasPrefix("journal/sharing/a/"), () =>
        setSharing(store, actor, "a", link),
      );
      await setSharing(overtaken, actor, "a", everyone);
    } else {
      const offline = failingStore("list", startsWith("journal/sharing/"));
      await setSharing(offline, actor, "a", everyone);
      await expectCode(setSharing(offline, actor, "a", link), "UNAVAILABLE");
      // The journal has later decisions than the one that waits, which is dropped for them.
      await expectCode(setSharing(store, actor, "a", link), "UNAVAILABLE");
      await setSharing(store, actor, "a", link);
    }
    await rebuild();
    expect(await visibilityOf("a")).toBe("private");
  },
);

it("shares again after a withdrawal that had to wait, once that is recorded", async () => {
  await publish("a", 0, "one");
  const link = { visibility: "link" as const, expectedVersion: 1 };
  const { shareKey: withdrawn } = await setSharing(store, actor, "a", link);
  const offline = failingStore("put", startsWith("journal/sharing/"));
  await setSharing(offline, actor, "a", { visibility: "private" });
  await expectCode(setSharing(offline, actor, "a", link), "UNAVAILABLE");
  expect(await visibilityOf("a")).toBe("private");
  const { shareKey, journalPending } = await setSharing(store, actor, "a", link);
  expect(journalPending).toBe(false);
  expect(shareKey).not.toBe(withdrawn);
  expect(await keysUnder("journal/sharing/a/")).toHaveLength(3);
});

it.each(["link", "private"] as const)(
  "lets a withdrawal win over a share that waits for the journal, of what was %s",
  async (visibility) => {
    await publish("a", 0, "one");
    const offline = failingStore("put", startsWith("journal/sharing/"));
    await setSharing(offline, actor, "a", { visibility, expectedVersion: 1 });
    const overtaken = interrupted("list", "before", hasPrefix("journal/sharing/a/"), () =>
      setSharing(store, actor, "a", { visibility: "private" }),
    );
    const everyone = { visibility: "public" as const, expectedVersion: 1 };
    await expectCode(setSharing(overtaken, actor, "a", everyone), "VERSION_CONFLICT");
    expect(await visibilityOf("a")).toBe("private");
    // Asking once more is a new decision.
    expect((await setSharing(store, actor, "a", everyone)).visibility).toBe("public");
  },
);

it.each([
  ["private", "FROM items"],
  ["public", "FROM items"],
  ["public", "UPDATE items"],
] as const)("lets a withdrawal win over a share of what was %s, after %s", async (state, query) => {
  await publish("a", 0, "one");
  const everyone = { visibility: "public" as const, expectedVersion: 1 };
  await setSharing(store, actor, "a", { visibility: state, expectedVersion: 1 });
  const overtaken = interruptedQuery("after", query, () =>
    setSharing(store, actor, "a", { visibility: "private" }),
  );
  await expectCode(setSharing(overtaken, actor, "a", everyone), "VERSION_CONFLICT");
  expect(await visibilityOf("a")).toBe("private");
});

/** D1 has forgotten what the journal holds as revision 1, and a new decision has that number. */
async function reuseRevision() {
  await publish("a", 0, "one");
  const rewind = await takeSnapshot();
  await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
  await rewind();
  const offline = failingStore("list", startsWith("journal/sharing/"));
  await setSharing(offline, actor, "a", { visibility: "public", expectedVersion: 1 });
  return async () => {
    // The hourly job drops that decision, so the withdrawal gets the same number once more.
    await runHourlyMaintenance(store);
    await setSharing(offline, actor, "a", { visibility: "private" });
  };
}

it("does not take a withdrawal for an earlier decision with the same number", async () => {
  const withdraw = await reuseRevision();
  const overtaken = interruptedQuery("after", "UPDATE items", withdraw);
  const link = { visibility: "link" as const, expectedVersion: 1 };
  await expectCode(setSharing(overtaken, actor, "a", link), "VERSION_CONFLICT");
  expect(await visibilityOf("a")).toBe("private");
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("does not drop a withdrawal in place of an earlier decision with the same number", async () => {
  const withdraw = await reuseRevision();
  await runHourlyMaintenance(
    interrupted("list", "after", hasPrefix("journal/sharing/a/"), withdraw),
  );
  expect(await visibilityOf("a")).toBe("private");
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it.each(["link", "public"] as const)(
  "does not share over a withdrawal that the journal has with the same number, as %s",
  async (visibility) => {
    await publish("a", 0, "one");
    const share = (to: typeof store, as: "link" | "public") =>
      setSharing(to, actor, "a", { visibility: as, expectedVersion: 1 });
    const withdraw = () => setSharing(store, actor, "a", { visibility: "private" });
    await share(store, "link");
    const rewind = await takeSnapshot();
    await withdraw();
    await rewind();
    // Going from one to the other makes a second revision, which the journal has as a withdrawal.
    const offline = failingStore("list", startsWith("journal/sharing/"));
    await share(offline, "public");
    const overtaken = interruptedQuery("after", "FROM items", async () => {
      await runHourlyMaintenance(store);
      expect((await withdraw()).journalPending).toBe(false);
    });
    await expectCode(share(overtaken, visibility), "VERSION_CONFLICT");
    expect(await visibilityOf("a")).toBe("private");
    await rebuild();
    expect(await visibilityOf("a")).toBe("private");
  },
);

it("does not take the record of a decision that D1 has forgotten for the current one", async () => {
  await publish("a", 0, "one");
  await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
  const rewind = await takeSnapshot();
  await setSharing(store, actor, "a", { visibility: "private" });
  const overtaken = interrupted("put", "after", startsWith("journal/sharing/a/"), rewind);
  const late = setSharing(overtaken, actor, "a", { visibility: "public", expectedVersion: 1 });
  await expectCode(late, "VERSION_CONFLICT");
  await setSharing(store, actor, "a", { visibility: "private" });
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("does not mix a version with the files of another one that takes its number", async () => {
  const offline = failingStore("put", startsWith("journal/versions/"));
  await publish("a", 0, "one", offline);
  const reuse = async () => {
    await wipeDatabase();
    await publish("a", 0, "another one", offline);
  };
  await runHourlyMaintenance(interruptedQuery("before", "f.version = ?2 ORDER BY", reuse));
  await wipeDatabase();
  expect((await rebuild()).conflicts).toEqual([]);
  expect((await getVersion(store, actor, "a", 1)).files).toHaveLength(1);
});

it("does not take the record of a version that D1 has forgotten for the current one", async () => {
  const offline = failingStore("put", startsWith("journal/versions/"));
  const overtaken = interrupted("put", "after", startsWith("journal/versions/a/"), async () => {
    await wipeDatabase();
    await publish("a", 0, "another one", offline);
  });
  await publish("a", 0, "one", overtaken);
  expect(await countPendingJournal(store)).toBe(1);
});

it("finishes a rebuild whose last obstacle was removed while it asked for it", async () => {
  await publish("a", 0, "one");
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  const cursor = await rebuildUntil("files");
  const offline = failingStore("put", startsWith("journal/sharing/"));
  const overtaken = interruptedQuery(
    "after",
    /AS total|^SELECT value FROM system_state/,
    async () => {}, // The step belongs to the latest rebuild.
    () => setSharing(offline, actor, "a", { visibility: "private" }), // Nothing was pending.
    () => runHourlyMaintenance(store), // It still is the latest one, after it could not finish.
  );
  expect((await rebuildStep(overtaken, actor, cursor)).nextCursor).toBeNull();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("does not finish a rebuild over a withdrawal that comes in at the last moment", async () => {
  await publish("a", 0, "one");
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  const cursor = await rebuildUntil("files");
  const offline = failingStore("put", startsWith("journal/sharing/"));
  const overtaken = interruptedQuery("after", "AS total", () =>
    setSharing(offline, actor, "a", { visibility: "private" }),
  );
  await expectCode(rebuildStep(overtaken, actor, cursor), "UNAVAILABLE");
  expect(await count("system_state", "key = 'rebuilt_at'")).toBe(0);
  expect((await rebuildStep(store, actor, cursor)).nextCursor).toBeNull();
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});
