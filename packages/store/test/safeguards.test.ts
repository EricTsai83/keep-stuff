import { expect, it, vi } from "vitest";
import {
  actor,
  count,
  failingStore,
  interrupted,
  interruptedQuery,
  publish,
  rebuild,
  store,
  takeSnapshot,
  upload,
  useDatabase,
  wipeDatabase,
} from "./helpers.ts";
import {
  deleteItem,
  getItem,
  getSystemStatus,
  getVersion,
  importRecord,
  purgeDeletedItems,
  RETENTION_DAYS,
  rebuildStep,
  runDailyMaintenance,
  runHourlyMaintenance,
  setSharing,
} from "./promised.ts";

/** Cleaning up and rebuilding must not trust records that are odd, or states that are over. */

useDatabase();
const DAY = 24 * 60 * 60 * 1000;
const { db, bucket } = store;
const inDays = (days: number) => Date.now() + days * DAY;

const visibilityOf = async (itemId: string) =>
  (await getItem(store, actor, itemId)).item.visibility;
const share = (itemId: string) =>
  setSharing(store, actor, itemId, { visibility: "public", expectedVersion: 1 });
const withdraw = (itemId: string) => setSharing(store, actor, itemId, { visibility: "private" });
const filesLeft = async () => (await bucket.list({ prefix: "blobs/" })).objects.length;
const listing = (prefix: string) => (options: unknown) =>
  (options as R2ListOptions).prefix === prefix;

/** Gives a record another name or none of its marks, as repairs by hand do. */
async function copyRecord(from: string, to: string) {
  const text = (await (await bucket.get(from))?.text()) ?? "";
  await bucket.delete(from);
  await bucket.put(to, text);
}

it("keeps the files of a deleted item for as long as promised, also after a rebuild", async () => {
  await publish("a", 0, "one");
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  await wipeDatabase();
  expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({ purged: 0, removed: 0 });
  expect(await filesLeft()).toBe(1);
  await expect(getItem(store, actor, "a")).rejects.toMatchObject({ _tag: "ITEM_DELETED" });
  const last = await runDailyMaintenance(store, inDays(RETENTION_DAYS + 2));
  expect(last).toMatchObject({ purged: 1, removed: 1, problem: null });
  expect(await count("versions")).toBe(0);
});

it("reads the records that do not show in a listing which version they are", async () => {
  const record = "journal/versions/a/00000001.json";
  await publish("a", 0, "one");
  await publish("same", 0, "same");
  await copyRecord("journal/versions/same/00000001.json", "journal/versions/same/00000001.json");
  const goBack = await takeSnapshot();
  await wipeDatabase();
  await bucket.delete(record);
  await publish("a", 0, "another one");
  await copyRecord(record, record);
  await goBack();
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({
    problem: "DATABASE_BEHIND",
    removed: 0,
  });
  expect((await rebuild()).conflicts).toEqual(["a v1"]);
  // One that was confirmed says so from now on.
  const { objects } = await bucket.list({
    prefix: "journal/versions/same/",
    include: ["customMetadata"],
  });
  expect(objects[0]?.customMetadata?.mark).toBeTruthy();
});

it.each([
  ["journal/versions/a/00000001.json", "journal/versions/a/1.json.bak"],
  ["journal/sharing/a/00000002.json", "journal/sharing/a.json"],
  ["journal/sharing/a/00000002.json", "journal/sharing/a/latest.json"],
])("erases nothing and does not rebuild while %s is called %s", async (from, to) => {
  await publish("a", 0, "one");
  await share("a");
  const goBack = await takeSnapshot();
  await withdraw("a");
  await copyRecord(from, to);
  await goBack();
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({
    problem: "DATABASE_BEHIND",
    removed: 0,
  });
  await expect(rebuild()).rejects.toThrow("is not readable");
});

it("does not finish a rebuild over sharing records that disappear while it reads them", async () => {
  await publish("a", 0, "one");
  await share("a");
  const vanishing = interrupted("list", "after", listing("journal/sharing/"), () =>
    bucket.delete("journal/sharing/a/00000001.json"),
  );
  const run = async () => {
    let cursor: string | null = null;
    do cursor = (await rebuildStep(vanishing, actor, cursor)).nextCursor;
    while (cursor);
  };
  await expect(run()).rejects.toMatchObject({ _tag: "UNAVAILABLE" });
});

it("goes by the number of a sharing record, however many digits it has", async () => {
  await publish("a", 0, "one");
  const record = { schemaVersion: 1 as const, type: "sharing" as const, itemId: "a" };
  await importRecord(store, actor, {
    ...record,
    revision: 99_999_999,
    visibility: "public",
    publicId: "key",
  });
  expect((await withdraw("a")).journalPending).toBe(false);
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("keeps a withdrawal that is made and recorded during an import", async () => {
  await publish("a", 0, "one");
  const overtaken = interrupted("list", "after", listing("journal/sharing/a/"), () =>
    withdraw("a"),
  );
  await importRecord(overtaken, actor, {
    schemaVersion: 1,
    type: "sharing",
    itemId: "a",
    revision: 3,
    visibility: "public",
    publicId: "key",
  });
  expect(await visibilityOf("a")).toBe("private");
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("private");
});

it("does not call an item purged when a rebuild stopped that", async () => {
  await publish("a", 0, "one");
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  const overtaken = interrupted(
    "delete",
    "after",
    (keys) => String(keys).startsWith("journal/versions/a/"),
    () => rebuildStep(store, actor, null),
  );
  const purge = purgeDeletedItems(overtaken, inDays(RETENTION_DAYS + 1));
  await expect(purge).rejects.toThrow("while the cleanup was running");
  expect(await count("items", "purged_at IS NOT NULL")).toBe(0);
});

it("keeps the files of the version that a deleted item had in the journal", async () => {
  await publish("a", 0, "old");
  await wipeDatabase();
  await publish("a", 0, "new");
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  await rebuild();
  // Nothing is wrong that the owner could settle, so there is no warning either.
  const early = await runDailyMaintenance(store, inDays(2));
  expect(early).toMatchObject({ purged: 0, removed: 0, problem: null });
  expect(await filesLeft()).toBe(2);
  const last = await runDailyMaintenance(store, inDays(RETENTION_DAYS + 2));
  expect(last).toMatchObject({ purged: 1, removed: 0 });
  const next = await runDailyMaintenance(store, inDays(RETENTION_DAYS + 3));
  expect(next).toMatchObject({ purged: 0, removed: 2 });
});

it("does not hold up the cleanup for a deleted item whose record has no mark", async () => {
  const record = "journal/versions/a/00000001.json";
  await publish("a", 0, "one");
  await copyRecord(record, record);
  await deleteItem(store, actor, "a", { expectedVersion: 1, expectedDraftRevision: 0 });
  await upload("unused");
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({ removed: 1 });
});

it("neither rebuilds nor erases next to records of a kind that it does not know", async () => {
  await publish("a", 0, "one");
  await share("a");
  await withdraw("a");
  await copyRecord("journal/sharing/a/00000002.json", "journal/withdrawals/a/00000002.json");
  await expect(rebuild()).rejects.toThrow("journal/withdrawals/ is not readable");
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({ problem: "DATABASE_BEHIND" });
});

it("takes no version whose number would be sorted before the ones that it follows", async () => {
  await publish("a", 0, "one");
  const detail = await getVersion(store, actor, "a", 1);
  const record = { schemaVersion: 1 as const, type: "version" as const, ...detail };
  const late = importRecord(store, actor, { ...record, itemId: "b", version: 100_000_000 });
  await expect(late).rejects.toMatchObject({ _tag: "INVALID_INPUT" });
  const text = JSON.stringify({ ...record, version: 100_000_000 });
  await bucket.put("journal/versions/a/100000000.json", text);
  await expect(rebuild()).rejects.toThrow("is not readable");
});

it.each(["with", "without"])(
  "notices that the journal has another decision with the same number, %s a mark",
  async (mark) => {
    const record = "journal/sharing/a/00000002.json";
    await publish("a", 0, "one");
    await share("a");
    const goBack = await takeSnapshot();
    await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
    const linked = await takeSnapshot();
    await bucket.delete(record);
    await goBack();
    await withdraw("a");
    if (mark === "without") await copyRecord(record, record);
    expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
    await linked();
    expect(await runHourlyMaintenance(store)).toMatchObject({ state: "behind" });
    await rebuild();
    expect(await visibilityOf("a")).toBe("private");
    expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
  },
);

it("does not take a withdrawal for another one because its record still names the key", async () => {
  const record = "journal/sharing/a/00000002.json";
  await publish("a", 0, "one");
  await share("a");
  await withdraw("a");
  const text = (await (await bucket.get(record))?.text()) ?? "";
  await bucket.put(record, JSON.stringify({ ...JSON.parse(text), publicId: "old-key" }));
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
});

it("lets no cleanup that was replaced say that a file is lost", async () => {
  await publish("a", 0, "one");
  const [file] = (await bucket.list({ prefix: "blobs/" })).objects;
  const body = await (await bucket.get(file?.key ?? ""))?.arrayBuffer();
  await bucket.delete(file?.key ?? "");
  const overtaken = interrupted("list", "after", listing("blobs/"), async () => {
    await bucket.put(file?.key ?? "", body ?? "");
    await rebuild();
  });
  await expect(runDailyMaintenance(overtaken, inDays(2))).rejects.toThrow("while the cleanup");
  expect(await count("blobs", "missing_since IS NOT NULL")).toBe(0);
});

it("lets no rebuild that was replaced say that a file is lost", async () => {
  await publish("a", 0, "one");
  const { objects } = await bucket.list({ prefix: "blobs/" });
  const key = objects[0]?.key ?? "";
  const bytes = await (await bucket.get(key))?.arrayBuffer();
  await bucket.delete(key);
  let cursor: string | null = null;
  do cursor = (await rebuildStep(store, actor, cursor)).nextCursor;
  while (cursor && !cursor.startsWith("files"));
  const overtaken = interrupted("list", "after", listing("blobs/"), async () => {
    await bucket.put(key, bytes ?? "");
    await rebuild();
  });
  // Only a file that was there for a while can be lost.
  await db.prepare("UPDATE blobs SET created_at = '2026-01-01T00:00:00.000Z'").run();
  const step = rebuildStep(overtaken, actor, cursor);
  await expect(step).rejects.toMatchObject({ _tag: "VERSION_CONFLICT" });
  expect(await count("blobs", "missing_since IS NOT NULL")).toBe(0);
});

it("replays no version whose number has too many digits, however genuine its record is", async () => {
  await publish("a", 0, "one");
  const stored = await bucket.get("journal/versions/a/00000001.json");
  const record = { ...(await stored?.json<object>()), version: 100_000_000 };
  await bucket.put("journal/versions/a/100000000.json", JSON.stringify(record));
  await expect(rebuild()).rejects.toThrow("100000000.json is not readable");
  await expect(getVersion(store, actor, "a", 100_000_000)).rejects.toThrow();
});

it.each([
  ["with", "DATABASE_BEHIND"],
  ["without", null],
])(
  "erases nothing while D1 waits to write another decision than a record %s a mark",
  async (mark, problem) => {
    await publish("a", 0, "one");
    await share("a");
    const shared = await takeSnapshot();
    await withdraw("a");
    await shared();
    const record = "journal/sharing/a/00000002.json";
    if (mark === "without") await copyRecord(record, record);
    // As D1 was while that share was still to be written.
    await db.prepare("UPDATE items SET visibility = 'link', sharing_revision = 2").run();
    await upload("unused");
    const offline = failingStore("get", (key) => key.startsWith("journal/sharing/"));
    const result = await runDailyMaintenance(offline, inDays(2));
    expect(result).toMatchObject({ problem, removed: 0 });
  },
);

it("still finds lost files of other items while it keeps those of a deleted one", async () => {
  await publish("a", 0, "one");
  const onlyFirst = await takeSnapshot();
  await publish("a", 1, "old");
  await onlyFirst();
  await publish("a", 1, "new");
  await publish("b", 0, "b");
  await deleteItem(store, actor, "a", { expectedVersion: 2, expectedDraftRevision: 0 });
  const [file] = (await getVersion(store, actor, "b", 1)).files;
  const { objects } = await bucket.list({ prefix: `blobs/${file?.sha256}/` });
  await bucket.delete(objects.map(({ key }) => key));
  const before = await filesLeft();
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({ problem: null, removed: 0 });
  expect(await filesLeft()).toBe(before);
  expect((await getSystemStatus(store)).missingFiles).toBe(1);
});

it.each(["a.bak", "-a", "a-", "a--b", "a".repeat(65)])(
  "does not erase next to a sharing record of %s, which is no name of an item",
  async (name) => {
    await publish("a", 0, "one");
    await share("a");
    await withdraw("a");
    await copyRecord("journal/sharing/a/00000002.json", `journal/sharing/${name}/00000002.json`);
    expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({
      problem: "DATABASE_BEHIND",
    });
  },
);

it("keeps the site closed when a rebuild could not even start", async () => {
  await publish("a", 0, "one");
  await rebuild();
  const rebuiltAt = () =>
    db.prepare("SELECT value FROM system_state WHERE key = 'rebuilt_at'").first("value");
  expect(await rebuiltAt()).not.toBeNull();
  await bucket.put("journal/unknown/a.json", "{}");
  await expect(rebuild()).rejects.toThrow("journal/unknown/ is not readable");
  expect(await rebuiltAt()).toBeNull();
});

it("leaves the word of a later cleanup alone", async () => {
  await publish("a", 0, "one");
  const state = "INSERT OR REPLACE INTO system_state VALUES (?1, ?2)";
  const another = async () => {
    await db.prepare(state).bind("cleanup_run", "a-later-one").run();
    await db.prepare(state).bind("cleanup_problem", "DATABASE_BEHIND").run();
  };
  await runDailyMaintenance(
    interruptedQuery("before", "DELETE FROM blobs", another),
    inDays(2),
  ).catch(() => {});
  expect((await getSystemStatus(store)).cleanupProblem).toBe("DATABASE_BEHIND");
});

it("gives old records their mark a few at a time, and erases nothing until all have it", async () => {
  const names = Array.from({ length: 101 }, (_, i) => `old-${i}`);
  await upload("the same page"); // Or each of them would store a copy of its own.
  await Promise.all(names.map((name) => publish(name, 0, "the same page")));
  for (const name of names) {
    const key = `journal/versions/${name}/00000001.json`;
    await copyRecord(key, key);
  }
  await upload("unused");
  let queries = 0;
  const counting = new Proxy(db, {
    get(target, property) {
      if (property === "prepare") queries++;
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const first = await runDailyMaintenance({ db: counting, bucket }, inDays(2));
  expect(first).toMatchObject({ problem: null, removed: 0 });
  // Cloudflare allows 50 for each run, or 1000 where they are paid for.
  expect(queries).toBeLessThan(30);
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
  expect(await runDailyMaintenance(store, inDays(2))).toMatchObject({ removed: 1 });
});

it.each(["before", "after"] as const)(
  "says that a cleanup failed whose connection was lost %s its very first write",
  async (moment) => {
    await publish("a", 0, "one");
    await runDailyMaintenance(store);
    const lost = interruptedQuery(moment, "INSERT INTO system_state", () =>
      Promise.reject(new Error("Network connection lost.")),
    );
    await expect(runDailyMaintenance(lost)).rejects.toThrow();
    expect((await getSystemStatus(store)).cleanupProblem).toBe("FAILED");
    // The hourly job knows nothing about it, and does not make up for it.
    await db.exec("UPDATE system_state SET value = 'DATABASE_BEHIND' WHERE value = 'FAILED'");
    await runHourlyMaintenance(store);
    const earlier = new Date(Date.now() - DAY).toISOString();
    const age = "UPDATE system_state SET value = ?1 WHERE key = 'cleanup_started_at'";
    await db.prepare(age).bind(earlier).run();
    expect((await getSystemStatus(store)).cleanupProblem).toBe("FAILED");
  },
);

it("keeps a warning while a cleanup has to wait, and names a record that is damaged", async () => {
  await publish("a", 0, "one");
  await share("a");
  const key = "journal/sharing/a/00000001.json";
  await copyRecord(key, key);
  await db.exec("INSERT INTO system_state (key, value) VALUES ('cleanup_problem', 'FAILED')");
  const unread = failingStore("get", (name) => name === key);
  expect(await runDailyMaintenance(unread)).toMatchObject({ problem: null, removed: 0 });
  expect((await getSystemStatus(store)).cleanupProblem).toBe("FAILED");

  await bucket.put(key, "{");
  const log = vi.spyOn(console, "error");
  expect(await runDailyMaintenance(store)).toMatchObject({ problem: "DATABASE_BEHIND" });
  expect(JSON.stringify(log.mock.calls)).toContain(key);
  log.mockRestore();
});

it("replaces no record that is about something else, although its content is the same", async () => {
  await publish("a", 0, "one");
  await publish("b", 0, "one");
  await copyRecord("journal/versions/b/00000001.json", "journal/versions/a/00000001.json");
  await db.prepare("UPDATE versions SET journaled_at = NULL WHERE item_id = 'a'").run();
  await expect(rebuild()).rejects.toThrow("journal/versions/a/00000001.json is not readable");
});

it("does not take records that still have no mark for those of a later state", async () => {
  const names = Array.from({ length: 201 }, (_, i) => `old-${i}`);
  await upload("the same page"); // Or each of them would store a copy of its own.
  await Promise.all(names.map((name) => publish(name, 0, "the same page")));
  await Promise.all(names.map(share));
  await Promise.all(
    names.map((name) => {
      const key = `journal/sharing/${name}/00000001.json`;
      return copyRecord(key, key);
    }),
  );
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "waiting" });
});

it("stops at the name of a revocation that no token can have", async () => {
  await publish("a", 0, "one");
  await bucket.put(`journal/revocations/${"-".repeat(36)}.json`, "{}");
  expect(await runDailyMaintenance(store)).toMatchObject({ problem: "DATABASE_BEHIND" });
});

it("does not replace the warning about D1 by one that says less", async () => {
  await db.exec(
    "INSERT INTO system_state (key, value) VALUES ('cleanup_problem', 'DATABASE_BEHIND')",
  );
  const lost = interruptedQuery("before", "INSERT INTO system_state", () =>
    Promise.reject(new Error("Network connection lost.")),
  );
  await expect(runDailyMaintenance(lost)).rejects.toThrow();
  expect((await getSystemStatus(store)).cleanupProblem).toBe("DATABASE_BEHIND");
  await expect(runDailyMaintenance(failingStore("list", () => true))).rejects.toThrow();
  expect((await getSystemStatus(store)).cleanupProblem).toBe("DATABASE_BEHIND");
});

it("says that a cleanup failed which Cloudflare stopped halfway", async () => {
  await publish("a", 0, "one");
  let isUnderWay = () => {};
  const underWay = new Promise<void>((resolve) => {
    isUnderWay = resolve;
  });
  // What was stopped never goes on, and has no chance to say so.
  const list = () => {
    isUnderWay();
    return new Promise<never>(() => {});
  };
  const stopped = { db, bucket: { list, get: list, put: list } as unknown as R2Bucket };
  void runDailyMaintenance(stopped);
  await underWay;
  const problem = async () => (await getSystemStatus(store)).cleanupProblem;
  expect(await problem()).toBeNull(); // It may still be running.
  const earlier = new Date(Date.now() - DAY).toISOString();
  await db
    .prepare("UPDATE system_state SET value = ?1 WHERE key = 'cleanup_started_at'")
    .bind(earlier)
    .run();
  expect(await problem()).toBe("FAILED");

  // One that has to wait has not made up for it.
  const key = "journal/versions/a/00000001.json";
  await copyRecord(key, key);
  const unread = failingStore("get", (name) => name === key);
  expect(await runDailyMaintenance(unread)).toMatchObject({ isWaiting: true });
  expect(await problem()).toBe("FAILED");

  // Nor has the hourly job, when it warns of something else and that is over.
  await bucket.delete(key);
  await db.exec(
    "INSERT INTO system_state (key, value) VALUES ('cleanup_problem', 'DATABASE_BEHIND')",
  );
  expect(await problem()).toBe("DATABASE_BEHIND");
  await runHourlyMaintenance(store);
  expect(await problem()).toBe("FAILED");

  await runDailyMaintenance(store);
  expect(await problem()).toBeNull();
  expect(await count("system_state", "key = 'cleanup_started_at'")).toBe(0);
});
