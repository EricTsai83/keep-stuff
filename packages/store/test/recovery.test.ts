import { fingerprint } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import {
  actor,
  content,
  count,
  expectCode,
  failingStore,
  interrupted,
  publish,
  rebuild,
  store,
  takeSnapshot,
  upload,
  useDatabase,
  wipeDatabase,
} from "./helpers.ts";
import {
  authenticateToken,
  type BlobPage,
  compareBlobs,
  countPendingJournal,
  countUnknownRecords,
  createToken,
  deleteItem,
  findMissingBlobs,
  getDraft,
  getItem,
  getSystemStatus,
  getVersion,
  importRecord,
  isTransientFailure,
  journalVersion,
  openLibraryFile,
  publishVersion,
  purgeDeletedItems,
  RETENTION_DAYS,
  rebuildStep,
  retryPendingJournal,
  revokeToken,
  runDailyMaintenance,
  runHourlyMaintenance,
  type Store,
  saveDraft,
  setSharing,
  sweepBlobs,
} from "./promised.ts";

useDatabase();
const DAY = 24 * 60 * 60 * 1000;
const { db, bucket } = store;
const later = () => Date.now() + 2 * DAY;

const storedFiles = async () => (await bucket.list({ prefix: "blobs/" })).objects.length;

async function loseFile(itemId: string, version = 1): Promise<string> {
  const [file] = (await getVersion(store, actor, itemId, version)).files;
  const { objects } = await bucket.list({ prefix: `blobs/${file?.sha256}/` });
  await bucket.delete(objects.map((object) => object.key));
  return file?.sha256 ?? "";
}

const readPage = async (itemId: string, version = 1) => {
  const from = { version };
  const { body } = await openLibraryFile(store, actor, itemId, from, "site", "index.html");
  return new Response(body).text();
};

/** Puts one item back to an earlier version, as restoring D1 to a point in time would. */
async function rewind(itemId: string, version: number) {
  await db.batch([
    db
      .prepare("DELETE FROM version_files WHERE item_id = ?1 AND version > ?2")
      .bind(itemId, version),
    db.prepare("DELETE FROM versions WHERE item_id = ?1 AND version > ?2").bind(itemId, version),
    db.prepare("UPDATE items SET latest_version = ?2 WHERE id = ?1").bind(itemId, version),
  ]);
}

it("erases nothing while the database is missing what the journal knows", async () => {
  await publish("kept", 0, "one");
  await publish("kept", 1, "two");
  await wipeDatabase();

  // An empty database is opened to the public before anyone rebuilds it.
  expect(await countUnknownRecords(store)).toBe(2);
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: "DATABASE_BEHIND" });
  expect(await storedFiles()).toBe(2);
  expect((await getSystemStatus(store)).cleanupProblem).toBe("DATABASE_BEHIND");

  expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
  expect((await getSystemStatus(store)).cleanupProblem).toBeNull();
  expect(await countUnknownRecords(store)).toBe(0);
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: null, removed: 0 });
  expect(await readPage("kept", 2)).toBe("two");
});

it.each<[string, () => Promise<unknown>]>([
  ["a version", () => rewind("a", 1)],
  [
    "a withdrawal",
    async () => {
      const first = await bucket.get("journal/sharing/a/00000001.json");
      const { publicId } = (await first?.json<{ publicId: string }>()) ?? {};
      const columns = "sharing_revision = 1, sharing_journaled = 1, visibility = 'link'";
      await db.prepare(`UPDATE items SET ${columns}, public_id = ?1`).bind(publicId).run();
    },
  ],
  ["a deletion", () => db.prepare("UPDATE items SET deleted_at = NULL").run()],
])("notices that a rewound database lost %s", async (name, forget) => {
  await publish("a", 0, "one");
  await publish("a", 1, "two");
  await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 2 });
  await setSharing(store, actor, "a", { visibility: "private" });
  if (name === "a deletion") {
    await deleteItem(store, actor, "a", { expectedVersion: 2, expectedDraftRevision: 0 });
  }
  expect(await countUnknownRecords(store)).toBe(0);
  await forget();
  expect(await countUnknownRecords(store)).toBe(1);
});

it("does not hold up the cleanup for items that were deleted or purged", async () => {
  await publish("gone", 0, "one");
  await deleteItem(store, actor, "gone", { expectedVersion: 1, expectedDraftRevision: 0 });
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: null, purged: 0 });
  const afterRetention = Date.now() + (RETENTION_DAYS + 1) * DAY;
  expect(await runDailyMaintenance(store, afterRetention)).toMatchObject({ purged: 1, removed: 1 });
  expect(await runDailyMaintenance(store, afterRetention)).toMatchObject({ problem: null });
  expect(await storedFiles()).toBe(0);
});

it("never replaces a journaled version by another one with the same number", async () => {
  await publish("reused", 0, "one");
  await publish("reused", 1, "the lost second version");
  const key = "journal/versions/reused/00000002.json";
  const original = await (await bucket.get(key))?.text();
  await rewind("reused", 1);

  // Published before anyone rebuilt. It counts, but it is not journaled over the other record.
  expect(await publish("reused", 1, "a new second version")).toMatchObject({
    version: 2,
    journalPending: true,
  });
  expect(await retryPendingJournal(store)).toEqual({ failed: 1 });
  expect(await (await bucket.get(key))?.text()).toBe(original);
  // The lost version's file is still there to be rescued.
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: "DATABASE_BEHIND" });
  expect(await storedFiles()).toBe(3);

  expect((await rebuild()).conflicts).toEqual(["reused v2"]);
  expect(await readPage("reused", 2)).toBe("a new second version");
  expect((await getVersion(store, actor, "reused", 2)).files).toHaveLength(1);
});

it("does not mix the files of two versions with the same number", async () => {
  const extra = { kind: "site" as const, path: "extra.js", sha256: await upload("extra") };
  const c = await content("mine");
  await publishVersion(store, actor, "mixed", { expectedVersion: 0, content: c });
  const other = await content("theirs", { files: [extra] });
  const record = {
    schemaVersion: 1 as const,
    type: "version" as const,
    itemId: "mixed",
    version: 1,
    ...other,
    fingerprint: await Effect.runPromise(fingerprint(other)),
    publishedAt: "2026-01-02T03:04:05.000Z",
    publishedBy: "eric",
    files: other.files.map((file) => ({ ...file, size: 1, mediaType: "text/html" })),
  };
  await expectCode(importRecord(store, actor, record), "VERSION_CONFLICT");
  const { files } = await getVersion(store, actor, "mixed", 1);
  expect(files.map((file) => file.path)).toEqual(["index.html"]);
});

it("repairs a lost file when it is uploaded again", async () => {
  await publish("damaged", 0, "precious");
  await publish("same-file", 0, "precious");
  const hash = await loseFile("damaged");
  await expect(readPage("damaged")).rejects.toThrow("missing from storage");

  expect(await rebuild()).toEqual({ missing: [hash], conflicts: [] });
  expect((await getSystemStatus(store)).missingFiles).toBe(1);
  // This is what an import asks before it uploads.
  expect(await findMissingBlobs(store, [hash])).toEqual([hash]);
  await expectCode(
    publish("another", 0, "precious").then(() => loseAndPublish(hash)),
    "MISSING_BLOB",
  );

  await upload("precious");
  expect(await readPage("damaged")).toBe("precious");
  expect(await readPage("same-file")).toBe("precious");
  expect(await findMissingBlobs(store, [hash])).toEqual([]);

  // A rebuild right after the repair must not go back to the lost copy the journal still names.
  expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
  expect(await readPage("damaged")).toBe("precious");
  // Losing D1 as well is survived, because the journal names the new copy by now.
  expect(await countPendingJournal(store)).toBe(0);
  await wipeDatabase();
  expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
  expect(await readPage("damaged")).toBe("precious");
});

/** Publishes content whose file D1 lists but storage has lost. */
async function loseAndPublish(sha256: string) {
  const { objects } = await bucket.list({ prefix: `blobs/${sha256}/` });
  await bucket.delete(objects.map((object) => object.key));
  await sweepBlobs(store, later());
  const files = [{ kind: "site" as const, path: "index.html", sha256 }];
  const lost = { title: "x", summary: "", tags: [], files };
  return publishVersion(store, actor, "unlucky", { expectedVersion: 0, content: lost });
}

it("finds lost files, draft files included, during the daily cleanup", async () => {
  await publish("fine", 0, "fine");
  await publish("damaged", 0, "damaged");
  const draft = await content("only in a draft");
  await saveDraft(store, actor, "drafted", { expectedRevision: 0, baseVersion: 0, content: draft });
  await loseFile("damaged");
  const { objects } = await bucket.list({ prefix: `blobs/${draft.files[0]?.sha256}/` });
  await bucket.delete(objects.map((object) => object.key));

  await runDailyMaintenance(store); // Too early: the files could still be on their way.
  expect((await getSystemStatus(store)).missingFiles).toBe(0);
  await runDailyMaintenance(store, later());
  expect((await getSystemStatus(store)).missingFiles).toBe(2);
  expect(await readPage("fine")).toBe("fine");
});

it("compares storage with the database across pages", async () => {
  await publish("paged", 0, "paged");
  const hash = await loseFile("paged");
  // More objects than one listing holds, on both sides of the lost one.
  const batches = Array.from({ length: 11 }, (_, i) => i);
  for (const batch of batches) {
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        bucket.put(`blobs/${(batch * 100 + i).toString(16).padStart(4, "0").repeat(16)}/x`, "x"),
      ),
    );
  }
  expect(await sweepBlobs(store, later())).toEqual({ removed: 1100, lost: 1 });
  expect(await findMissingBlobs(store, [hash])).toEqual([hash]);
  expect(await storedFiles()).toBe(0);
});

it("finds every lost file when storage is empty and D1 lists more than one page", async () => {
  await db
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500)
       INSERT INTO blobs (sha256, r2_key, size, created_at)
       SELECT printf('%064x', i), printf('blobs/%064x/x', i), 1, '2026-01-01T00:00:00.000Z' FROM n`,
    )
    .run();
  let checked = 0;
  let lost = 0;
  let after: string | null = "";
  while (after !== null) {
    const page: BlobPage = await compareBlobs(store, after, new Date().toISOString());
    checked += page.checked;
    lost += page.lost.length;
    after = page.next;
  }
  expect([checked, lost]).toEqual([2500, 2500]);
});

it("purges the other items when one of them fails", async () => {
  for (const id of ["stuck", "fine-1", "fine-2"]) {
    await publish(id, 0, id);
    await deleteItem(store, actor, id, { expectedVersion: 1, expectedDraftRevision: 0 });
  }
  const failing: Store = {
    db,
    bucket: new Proxy(bucket, {
      get(target, property) {
        if (property === "list") {
          return (options: R2ListOptions) =>
            options.prefix?.includes("/stuck/")
              ? Promise.reject(new Error("R2 is unavailable"))
              : target.list(options);
        }
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  const afterRetention = Date.now() + (RETENTION_DAYS + 1) * DAY;
  expect(await purgeDeletedItems(failing, afterRetention)).toEqual({ purged: 2, failed: 1 });
  expect(await count("versions")).toBe(1);
  expect(await purgeDeletedItems(store, afterRetention)).toEqual({ purged: 1, failed: 0 });
});

it("stops a rebuild at a record it cannot read", async () => {
  await publish("ok", 0, "ok");
  await bucket.put("journal/deletions/unreadable.json", "{");
  await expect(rebuild()).rejects.toMatchObject({
    _tag: "INTERNAL",
    message: expect.stringContaining("journal/deletions/unreadable.json"),
  });
  expect((await getItem(store, actor, "ok")).item.latestVersion).toBe(1);
});

it("stops a rebuild at a record that is not about what its key says", async () => {
  await publish("gone", 0, "gone");
  await deleteItem(store, actor, "gone", { expectedVersion: 1, expectedDraftRevision: 0 });
  const key = "journal/deletions/gone.json";
  const record = await (await bucket.get(key))?.json<Record<string, unknown>>();
  await bucket.put(key, JSON.stringify({ ...record, itemId: "other" }));
  await wipeDatabase();
  const stopped = { _tag: "INTERNAL", message: expect.stringContaining(key) };
  await expect(rebuild()).rejects.toMatchObject(stopped);
  expect(await count("items")).toBe(0);

  // Listed, but not there any more: that may be a withdrawal as well.
  await bucket.put(key, JSON.stringify(record));
  const { nextCursor } = await rebuildStep(store, actor, null);
  const vanishing: Store = {
    db,
    bucket: new Proxy(bucket, {
      get(target, property) {
        if (property === "get") return async () => null;
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
  };
  await expectCode(rebuildStep(vanishing, actor, nextCursor), "UNAVAILABLE");
});

it("stops a rebuild at a version whose files are somewhere else", async () => {
  await publish("misled", 0, "page");
  const key = "journal/versions/misled/00000001.json";
  const record = await (await bucket.get(key))?.json<{ files: object[] }>();
  const files = record?.files.map((file) => ({ ...file, r2Key: "journal/deletions/x.json" }));
  await bucket.put(key, JSON.stringify({ ...record, files }));
  await wipeDatabase();
  await expectCode(rebuild(), "INTERNAL");
});

it.each([
  ["D1_ERROR: Network connection lost.", true],
  ["D1_ERROR: D1 DB is overloaded. Requests queued for too long.", true],
  ["Internal error in D1 DB storage caused object to be reset.", true],
  ["get: We encountered an internal error. Please try again. (10001)", true],
  ["D1_ERROR: UNIQUE constraint failed: items.public_id: SQLITE_CONSTRAINT", false],
  ["x is not a function", false],
])("knows whether %s passes on its own", (message, expected) => {
  expect(isTransientFailure(new Error(message))).toBe(expected);
  expect(isTransientFailure(new Error("Failed", { cause: new Error(message) }))).toBe(expected);
});

it("recognizes an outage of D1 and of R2 in the errors of the store", async () => {
  await publish("outage", 0, "one");
  const lost = () => Promise.reject(new Error("D1_ERROR: Network connection lost."));
  const statement = { bind: () => ({ all: lost, raw: lost }) };
  const offline = { prepare: () => statement, batch: lost } as unknown as D1Database;
  const flaky = { db, bucket: { get: lost } as unknown as R2Bucket };
  for (const failing of [
    getItem({ db: offline, bucket }, actor, "outage"),
    getDraft({ db: offline, bucket }, actor, "outage"),
    openLibraryFile(flaky, actor, "outage", { version: 1 }, "site", "index.html"),
  ]) {
    const error = await failing.then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(isTransientFailure(error), String(error)).toBe(true);
  }
});

/** What a backup says about a version. */
async function recordOf(itemId: string, version = 1) {
  const detail = await getVersion(store, actor, itemId, version);
  return { schemaVersion: 1 as const, type: "version" as const, ...detail };
}
/** Takes D1 back to the time this was called, for everything a point-in-time restore covers. */
const sharingRecord = (itemId: string, revision: number, visibility: "private" | "public") => ({
  schemaVersion: 1 as const,
  type: "sharing" as const,
  itemId,
  revision,
  visibility,
  publicId: itemId,
});
const visibilityOf = async (itemId: string) =>
  (await getItem(store, actor, itemId)).item.visibility;

it("never shows an item to more people because of records made for other content", async () => {
  await publish("reborn", 0, "the public page");
  await setSharing(store, actor, "reborn", { visibility: "public", expectedVersion: 1 });
  await publish("reborn", 1, "the second public page");
  const backup = [await recordOf("reborn"), await recordOf("reborn", 2)];
  await wipeDatabase();
  await publish("reborn", 0, "something private");

  expect((await rebuild()).conflicts).toEqual(["reborn v1", "reborn v2"]);
  expect((await getItem(store, actor, "reborn")).item).toMatchObject({
    visibility: "private",
    latestVersion: 1,
  });
  // The journal learns that it stayed private, so the next rebuild says the same.
  await runHourlyMaintenance(store);
  expect((await rebuild()).conflicts).toHaveLength(2);
  expect(await visibilityOf("reborn")).toBe("private");

  // A backup is held to the same rule, whichever record comes first.
  await upload("the public page");
  await upload("the second public page");
  for (const record of backup) {
    await expectCode(importRecord(store, actor, record), "VERSION_CONFLICT");
  }
  await expectCode(
    importRecord(store, actor, sharingRecord("reborn", 90, "public")),
    "INVALID_INPUT",
  );
  expect(await visibilityOf("reborn")).toBe("private");
});

it("does not lead the link of other content to an item with a conflict", async () => {
  for (const id of ["linked", "closed"]) {
    await publish(id, 0, "the public page");
    await setSharing(store, actor, id, { visibility: "public", expectedVersion: 1 });
  }
  await wipeDatabase();
  for (const id of ["linked", "closed"]) await publish(id, 0, "something private");
  const offline = failingStore("put", (key) => key.startsWith("journal/"));
  await setSharing(offline, actor, "linked", { visibility: "link", expectedVersion: 1 });

  await rebuild();
  for (const id of ["linked", "closed"]) {
    // Its own link closes as well. It looks just like one that was withdrawn after a restore point.
    expect((await getItem(store, actor, id)).item).toMatchObject({
      visibility: "private",
      shareKey: null,
    });
  }
});

it("remembers a conflict that only the journal shows", async () => {
  await publish("guarded", 0, "private notes");
  await publish("rival", 0, "the public page");
  const rival = await recordOf("rival");
  const conflicting = { ...rival, itemId: "guarded" };
  await expectCode(importRecord(store, actor, conflicting), "VERSION_CONFLICT");
  await importRecord(store, actor, sharingRecord("guarded", 1, "public"));
  expect(await visibilityOf("guarded")).toBe("private");
});

it("lets no withdrawn key work again, also if older records name it", async () => {
  await publish("rekeyed", 0, "one");
  const first = await setSharing(store, actor, "rekeyed", {
    visibility: "link",
    expectedVersion: 1,
  });
  const goBack = await takeSnapshot();
  await setSharing(store, actor, "rekeyed", { visibility: "private" });
  // Before keys were discarded, the record of a withdrawal still had one.
  const key = "journal/sharing/rekeyed/00000002.json";
  const record = await (await bucket.get(key))?.json<object>();
  await bucket.put(key, JSON.stringify({ ...record, publicId: first.shareKey }));
  for (const prepare of [goBack, wipeDatabase]) {
    await prepare();
    await rebuild();
    expect((await getItem(store, actor, "rekeyed")).item).toMatchObject({
      visibility: "private",
      shareKey: null,
    });
  }
  const again = await setSharing(store, actor, "rekeyed", {
    visibility: "link",
    expectedVersion: 1,
  });
  expect(again.shareKey).not.toBe(first.shareKey);
  await wipeDatabase();
  await rebuild();
  expect((await getItem(store, actor, "rekeyed")).item.shareKey).toBe(again.shareKey);
});

it("still withdraws an item that has a conflict", async () => {
  await publish("narrowed", 0, "one");
  await publish("narrowed", 1, "two");
  await setSharing(store, actor, "narrowed", { visibility: "public", expectedVersion: 2 });
  await setSharing(store, actor, "narrowed", { visibility: "private" });
  await rewind("narrowed", 1);
  await db
    .prepare(
      "UPDATE items SET visibility = 'public', public_id = 'k', sharing_revision = 1, sharing_journaled = 1",
    )
    .run();
  await publish("narrowed", 1, "another two");
  expect((await rebuild()).conflicts).toEqual(["narrowed v2"]);
  expect(await visibilityOf("narrowed")).toBe("private");
});

it("lets no withdrawn key work again on an item that has a conflict", async () => {
  const link = { visibility: "link" as const, expectedVersion: 1 };
  await publish("revived", 0, "one");
  await setSharing(store, actor, "revived", link);
  const goBack = await takeSnapshot();
  await setSharing(store, actor, "revived", { visibility: "private" });
  await publish("revived", 1, "two");
  await setSharing(store, actor, "revived", { ...link, expectedVersion: 2 });
  await goBack();
  await publish("revived", 1, "another two");

  // The last record shares the item again, but with another key than D1 has gone back to.
  expect((await rebuild()).conflicts).toEqual(["revived v2"]);
  for (const prepare of [async () => {}, wipeDatabase]) {
    await prepare();
    await rebuild();
    expect((await getItem(store, actor, "revived")).item).toMatchObject({
      visibility: "private",
      shareKey: null,
    });
  }
});

it("puts a decision made after a rewind behind the ones the journal knows", async () => {
  await publish("decided", 0, "one");
  await setSharing(store, actor, "decided", { visibility: "link", expectedVersion: 1 });
  await setSharing(store, actor, "decided", { visibility: "public", expectedVersion: 1 });
  await db
    .prepare("UPDATE items SET visibility = 'link', sharing_revision = 1, sharing_journaled = 1")
    .run();

  await setSharing(store, actor, "decided", { visibility: "private" });
  expect(await countPendingJournal(store)).toBe(0);
  for (const prepare of [async () => {}, wipeDatabase]) {
    await prepare();
    await rebuild();
    expect(await visibilityOf("decided")).toBe("private");
  }
});

it("goes on using a repaired copy that a rewound database has forgotten", async () => {
  await publish("repaired", 0, "bytes");
  await publish("repaired-too", 0, "bytes");
  const before = await db.prepare("SELECT * FROM blobs").first<{ r2_key: string }>();
  const hash = await loseFile("repaired");
  await runDailyMaintenance(store, later());
  await upload("bytes");
  // Only one of the two versions reaches the journal before D1 goes back in time.
  await journalVersion(store, "repaired", 1);
  await db
    .prepare("UPDATE blobs SET r2_key = ?1, created_at = '2026-01-01T00:00:00.000Z'")
    .bind(before?.r2_key)
    .run();
  await db.prepare("UPDATE versions SET journaled_at = '2026-01-01T00:00:00.000Z'").run();

  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: null, removed: 0 });
  expect(await readPage("repaired-too")).toBe("bytes");
  expect((await getSystemStatus(store)).missingFiles).toBe(0);

  // The same with an empty database, where the last record still names the lost copy.
  await wipeDatabase();
  expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
  expect(await readPage("repaired")).toBe("bytes");
  expect(await findMissingBlobs(store, [hash])).toEqual([]);
});

it("does not count an imported record as safe before the journal has it", async () => {
  await publish("carried", 0, "carried");
  await deleteItem(store, actor, "carried", { expectedVersion: 1, expectedDraftRevision: 0 });
  const deletion = { ...sharingRecord("carried", 1, "private"), type: "deletion" as const };
  const record = {
    ...deletion,
    latestVersion: 1,
    deletedAt: "2026-01-02T03:04:05.000Z",
    deletedBy: "eric",
  };
  await wipeDatabase();
  await bucket.delete("journal/deletions/carried.json");
  const offline = failingStore("put", (key) => key.startsWith("journal/"));
  await expect(importRecord(offline, actor, record)).rejects.toThrow("Network connection lost");
  expect(await countPendingJournal(store)).toBe(1);
  await runHourlyMaintenance(store);
  await wipeDatabase();
  await rebuild();
  await expectCode(getItem(store, actor, "carried"), "ITEM_DELETED");
});

it("imports nothing over a journal that nobody has rebuilt from", async () => {
  await publish("journaled", 0, "mine");
  const mine = await recordOf("journaled");
  await wipeDatabase();
  await publish("other", 0, "theirs");
  const theirs = { ...(await recordOf("other")), itemId: "journaled" };
  await expectCode(importRecord(store, actor, theirs), "VERSION_CONFLICT");
  expect(await countUnknownRecords(store)).toBe(1);
  await rebuild();
  expect(await getVersion(store, actor, "journaled", 1)).toMatchObject({
    fingerprint: mine.fingerprint,
  });
});

it("keeps simultaneous imports of the same number apart", async () => {
  const records = [];
  for (const id of ["first", "second"]) {
    const extra = { kind: "site" as const, path: `${id}.js`, sha256: await upload(id) };
    const c = await content(id, { files: [extra] });
    await publishVersion(store, actor, id, { expectedVersion: 0, content: c });
    records.push({ ...(await recordOf(id)), itemId: "raced" });
  }
  const results = await Promise.allSettled(records.map((r) => importRecord(store, actor, r)));
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  const stored = await getVersion(store, actor, "raced", 1);
  const winner = records.find((record) => record.fingerprint === stored.fingerprint);
  expect(stored.files).toEqual(winner?.files);
});

it("refuses an imported record whose content does not match its fingerprint", async () => {
  await publish("honest", 0, "honest");
  const record = await recordOf("honest");
  const [file] = record.files;
  if (!file) throw new Error("A version has files");
  const forged = { ...record, files: [file, { ...file, path: "added.js" }] };
  await expectCode(importRecord(store, actor, forged), "INVALID_INPUT");
  const unsafe = { ...record, files: [{ ...file, path: "../index.html" }] };
  await expectCode(importRecord(store, actor, unsafe), "INVALID_INPUT");
  // The type a browser is told comes from the file name, not from the record.
  const typed = { ...record, itemId: "typed", files: [{ ...file, mediaType: "text/evil" }] };
  await importRecord(store, actor, typed);
  expect((await getVersion(store, actor, "typed", 1)).files[0]?.mediaType).toContain("text/html");
});

it("journals what it imports in a form that a rebuild accepts", async () => {
  await publish("spaced", 0, "page");
  const record = await recordOf("spaced");
  await importRecord(store, actor, { ...record, itemId: "copy", title: `  ${record.title} ` });
  await wipeDatabase();
  await rebuild();
  expect((await getVersion(store, actor, "copy", 1)).title).toBe(record.title);

  // D1 still counts on a record that R2 has lost. An import writes it again right away.
  const key = "journal/versions/copy/00000001.json";
  await bucket.delete(key);
  await importRecord(store, actor, { ...record, itemId: "copy" });
  expect(await bucket.head(key)).not.toBeNull();
});

it("does not take a failed read of the journal for a damaged record", async () => {
  await publish("unread", 0, "one");
  await publish("unread", 1, "original");
  const key = "journal/versions/unread/00000002.json";
  await rewind("unread", 1);
  const flaky = failingStore("get", (name) => name === key);
  const input = { expectedVersion: 1, content: await content("replacement") };
  const published = await publishVersion(flaky, actor, "unread", input);
  expect(published.journalPending).toBe(true);
  expect(await (await bucket.get(key))?.json()).toMatchObject({ title: "original" });

  // Not even one that a newer KeepStuff may have written.
  await bucket.put(key, JSON.stringify({ schemaVersion: 2 }));
  expect(await retryPendingJournal(store)).toEqual({ failed: 1 });
  expect(await (await bucket.get(key))?.json()).toEqual({ schemaVersion: 2 });
});

it("erases nothing when only drafts were lost with the database", async () => {
  const c = await content("only a draft");
  await saveDraft(store, actor, "sketch", { expectedRevision: 0, baseVersion: 0, content: c });
  await wipeDatabase();
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: "DATABASE_BEHIND" });
  expect(await storedFiles()).toBe(1);
});

it("does not mistake a version that waits to be journaled for a forgotten one", async () => {
  await publish("waiting", 0, "waiting");
  await db.prepare("UPDATE versions SET journaled_at = NULL").run();
  expect(await countUnknownRecords(store)).toBe(1);
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: null });
});

it("writes journal records again that R2 has lost", async () => {
  const { summary } = await createToken(store, actor, { name: "gone", scopes: ["read"] });
  await revokeToken(store, actor, summary.id);
  // IDs whose order differs from the order of their keys.
  for (const id of ["a", "a-b", "removed"]) await publish(id, 0, id);
  await setSharing(store, actor, "a", { visibility: "link", expectedVersion: 1 });
  await setSharing(store, actor, "a", { visibility: "public", expectedVersion: 1 });
  await deleteItem(store, actor, "removed", { expectedVersion: 1, expectedDraftRevision: 0 });
  await runDailyMaintenance(store, later());
  expect(await countPendingJournal(store)).toBe(0);

  const keys = async () => (await bucket.list({ prefix: "journal/" })).objects.map((o) => o.key);
  const before = await keys();
  const isLost = (key: string) => !/versions\/removed|versions\/a-b|sharing\/a\/00000001/.test(key);
  await bucket.delete(before.filter(isLost));
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: null });
  expect(await countPendingJournal(store)).toBe(before.filter(isLost).length);
  await runHourlyMaintenance(store);
  expect(await keys()).toEqual(before);
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("a")).toBe("public");
});

it("keeps a revoked token out when the database goes back in time", async () => {
  const { token, summary } = await createToken(store, actor, { name: "old", scopes: ["read"] });
  await revokeToken(store, actor, summary.id);
  await db.prepare("UPDATE api_tokens SET revoked_at = NULL, revocation_journaled_at = NULL").run();

  expect(await authenticateToken(store, token, { askJournal: true })).toBeNull();
  expect(await countUnknownRecords(store)).toBe(1);
  await rebuild();
  expect(await authenticateToken(store, token, {})).toBeNull();
  expect(await countUnknownRecords(store)).toBe(0);
});

it("writes a pending withdrawal before older records can win over it", async () => {
  await publish("hidden", 0, "one");
  const rewindAll = await takeSnapshot();
  await setSharing(store, actor, "hidden", { visibility: "link", expectedVersion: 1 });
  await setSharing(store, actor, "hidden", { visibility: "public", expectedVersion: 1 });
  await rewindAll();
  await db
    .prepare("UPDATE items SET visibility = 'link', public_id = 'x', sharing_revision = 1")
    .run();
  const offline = failingStore("put", (key) => key.startsWith("journal/"));
  await setSharing(offline, actor, "hidden", { visibility: "private" });
  await expectCode(rebuildStep(offline, actor, null), "UNAVAILABLE");
  await rebuild();
  expect(await visibilityOf("hidden")).toBe("private");
});

it("does not repeat a pending decision that D1 merely went back to", async () => {
  await publish("stale", 0, "one");
  const offline = failingStore("put", (key) => key.startsWith("journal/"));
  await setSharing(offline, actor, "stale", { visibility: "public", expectedVersion: 1 });
  const rewindAll = await takeSnapshot();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await setSharing(store, actor, "stale", { visibility: "private" });
  await rewindAll();
  await runHourlyMaintenance(store);
  expect((await getSystemStatus(store)).cleanupProblem).toBe("DATABASE_BEHIND");
  await rebuild();
  expect(await visibilityOf("stale")).toBe("private");
});

it("warns within the hour, and calms down once the journal agrees again", async () => {
  await publish("late", 0, "one");
  await publish("late", 1, "old two");
  const { token, summary } = await createToken(store, actor, { name: "x", scopes: ["read"] });
  await revokeToken(store, actor, summary.id);
  await rewind("late", 1);
  await publish("late", 1, "new two");
  await db.prepare("UPDATE api_tokens SET revoked_at = NULL").run();
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "behind" });
  expect((await getSystemStatus(store)).cleanupProblem).toBe("DATABASE_BEHIND");
  expect(await authenticateToken(store, token)).toBeNull();

  // What the documentation says to do about a conflict.
  await rebuild();
  await bucket.delete("journal/versions/late/00000002.json");
  await runHourlyMaintenance(store);
  expect((await getSystemStatus(store)).cleanupProblem).toBeNull();
  expect(await count("items", "has_conflict = 1")).toBe(0);
});

it("keeps the last copy of a file that is at the end of a page", async () => {
  await publish("edge", 0, "edge");
  const hash = await loseFile("edge");
  await bucket.put(`blobs/${hash}/a`, "edge");
  await db.prepare("UPDATE blobs SET r2_key = ?1").bind(`blobs/${hash}/b`).run();
  // The good copy is the last of the first thousand. The lost one would be on the next page.
  const pad = (i: number) => i.toString(16).padStart(4, "0");
  const keys = [
    ...Array.from({ length: 999 }, (_, i) => `blobs/${"0".repeat(60)}${pad(i)}/x`),
    ...Array.from({ length: 5 }, (_, i) => `blobs/${"f".repeat(60)}${pad(i)}/x`),
  ];
  for (let i = 0; i < keys.length; i += 100) {
    await Promise.all(keys.slice(i, i + 100).map((key) => bucket.put(key, "x")));
  }
  expect(await sweepBlobs(store, later())).toEqual({ removed: 1004, lost: 0 });
  expect(await readPage("edge")).toBe("edge");
});

it("names the items that a lost file belongs to", async () => {
  await publish("whole", 0, "whole");
  for (const id of ["torn", "torn-too"]) await publish(id, 0, "torn");
  await loseFile("torn");
  await runDailyMaintenance(store, later());
  expect(await getSystemStatus(store)).toMatchObject({
    missingFiles: 1,
    damagedItems: ["torn", "torn-too"],
  });
});

it("does not take a second withdrawal for the first one", async () => {
  await publish("again", 0, "one");
  await setSharing(store, actor, "again", { visibility: "link", expectedVersion: 1 });
  const rewindAll = await takeSnapshot();
  await setSharing(store, actor, "again", { visibility: "private" });
  await setSharing(store, actor, "again", { visibility: "link", expectedVersion: 1 });
  await rewindAll();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await setSharing(store, actor, "again", { visibility: "private" });
  await rebuild();
  expect(await visibilityOf("again")).toBe("private");
});

it("keeps the only copy of a file, however new the row is that names another one", async () => {
  await publish("young", 0, "young");
  const hash = await loseFile("young");
  await bucket.put(`blobs/${hash}/repaired`, "young");
  await wipeDatabase();
  // The rebuild stops before it looks for files, and the site is opened again.
  let cursor: string | null = null;
  do cursor = (await rebuildStep(store, actor, cursor)).nextCursor;
  while (cursor && !cursor.startsWith("files"));
  await db.prepare("UPDATE blobs SET created_at = ?1").bind(new Date(later()).toISOString()).run();
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: null, removed: 0 });
  expect(await bucket.head(`blobs/${hash}/repaired`)).not.toBeNull();
});

it("does not take an outage for a conflict", async () => {
  await publish("steady", 0, "one");
  await setSharing(store, actor, "steady", { visibility: "link", expectedVersion: 1 });
  await setSharing(store, actor, "steady", { visibility: "private" });
  const flaky = failingStore("get", (key) => key.startsWith("journal/versions/"));
  await expect(importRecord(flaky, actor, await recordOf("steady"))).rejects.toThrow("lost");
  expect(await count("items", "has_conflict = 1")).toBe(0);
});

it("does not count on a decision made before the rebuild that shows an item to people", async () => {
  await publish("reopened", 0, "one");
  await setSharing(store, actor, "reopened", { visibility: "link", expectedVersion: 1 });
  const rewindAll = await takeSnapshot();
  await setSharing(store, actor, "reopened", { visibility: "private" });
  await rewindAll();
  const input = { visibility: "public" as const, expectedVersion: 1 };
  expect(await setSharing(store, actor, "reopened", input)).toMatchObject({ journalPending: true });
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "behind" });
  await rebuild();
  expect(await visibilityOf("reopened")).toBe("private");
  // From here on it counts again.
  expect(await setSharing(store, actor, "reopened", input)).toMatchObject({
    journalPending: false,
  });
  await wipeDatabase();
  await rebuild();
  expect(await visibilityOf("reopened")).toBe("public");
});

it("imports no decision over a later one, even if the journal has lost that", async () => {
  await publish("closed", 0, "one");
  await setSharing(store, actor, "closed", { visibility: "public", expectedVersion: 1 });
  await setSharing(store, actor, "closed", { visibility: "private" });
  const { objects } = await bucket.list({ prefix: "journal/sharing/" });
  await bucket.delete(objects.map(({ key }) => key));
  await importRecord(store, actor, sharingRecord("closed", 1, "public"));
  expect(await visibilityOf("closed")).toBe("private");
});

it("imports a later decision over a withdrawal that still waits for the journal", async () => {
  await publish("later", 0, "one");
  const offline = failingStore("put", (key) => key.startsWith("journal/sharing/"));
  const waiting = importRecord(offline, actor, sharingRecord("later", 2, "private"));
  await expect(waiting).rejects.toThrow("Network connection lost");
  await importRecord(store, actor, sharingRecord("later", 4, "private"));
  await rebuild();
  await importRecord(store, actor, sharingRecord("later", 3, "public"));
  await rebuild();
  expect(await visibilityOf("later")).toBe("private");
  await importRecord(store, actor, sharingRecord("later", 5, "public"));
  expect(await visibilityOf("later")).toBe("public");
});

it("puts a withdrawal that is made during an import behind the imported decision", async () => {
  await publish("closed-meanwhile", 0, "one");
  const offline = failingStore("put", (key) => key.startsWith("journal/sharing/"));
  const overtaken = interrupted(
    "list",
    "after",
    (options) => (options as R2ListOptions).prefix === "journal/sharing/closed-meanwhile/",
    () => setSharing(offline, actor, "closed-meanwhile", { visibility: "private" }),
  );
  await importRecord(overtaken, actor, sharingRecord("closed-meanwhile", 4, "public"));
  await importRecord(store, actor, sharingRecord("closed-meanwhile", 3, "public"));
  await rebuild();
  expect(await visibilityOf("closed-meanwhile")).toBe("private");
});

it("does not wait forever for an item of which only the sharing is left", async () => {
  await publish("ghost", 0, "one");
  await setSharing(store, actor, "ghost", { visibility: "public", expectedVersion: 1 });
  await publish("other", 0, "two");
  await bucket.delete("journal/versions/ghost/00000001.json");
  await wipeDatabase();
  await rebuild();
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
});

it("erases nothing while the journal has another version under a number D1 counts on", async () => {
  await publish("undone", 0, "one");
  const goBack = await takeSnapshot();
  await publish("undone", 1, "the first two");
  const goForward = await takeSnapshot();
  await goBack();
  await publish("undone", 1, "the second two");
  // The owner settles the conflict, and then undoes the restore.
  await bucket.delete("journal/versions/undone/00000002.json");
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "current" });
  await goForward();
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "behind" });
  expect((await rebuild()).conflicts).toEqual(["undone v2"]);
  expect(await runHourlyMaintenance(store)).toMatchObject({ state: "behind" });
  expect(await runDailyMaintenance(store, later())).toMatchObject({ problem: "DATABASE_BEHIND" });
  await wipeDatabase();
  expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
  expect(await readPage("undone", 2)).toBe("the second two");
});

// Once its item is purged, a file is not needed any more.
it.each([
  ["looks for unused files", "blobs/", 2],
  ["purges deleted items", "journal/versions/gone/", 3],
])("stops a cleanup when the database is restored while it %s", async (_, listed, kept) => {
  await publish("gone", 0, "gone");
  await deleteItem(store, actor, "gone", { expectedVersion: 1, expectedDraftRevision: 0 });
  await publish("before", 0, "before");
  const rewindAll = await takeSnapshot();
  await publish("after", 0, "after");
  const restoring: Store = {
    db,
    bucket: new Proxy(bucket, {
      get(target, property) {
        const value = Reflect.get(target, property);
        if (typeof value !== "function") return value;
        return async (...input: unknown[]) => {
          const [options] = input as [{ prefix?: string }];
          if (property === "list" && options.prefix === listed) {
            await rewindAll();
            await db.prepare("DELETE FROM system_state").run();
          }
          return value.apply(target, input);
        };
      },
    }),
  };
  const afterRetention = Date.now() + (RETENTION_DAYS + 1) * DAY;
  await expect(runDailyMaintenance(restoring, afterRetention)).rejects.toThrow(
    "while the cleanup was running",
  );
  expect(await storedFiles()).toBe(kept);
});
