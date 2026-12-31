import { env } from "cloudflare:workers";
import { MEMBER, sha256Hex } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it } from "vitest";
import * as api from "../src/index.ts";
import {
  count,
  interrupted,
  interruptedQuery,
  content as ownContent,
  actor as owner,
  publish as ownPublish,
  upload as ownUpload,
  rebuild,
  store,
  streamOf,
  useDatabase,
} from "./helpers.ts";
import type { Store } from "./promised.ts";

/**
 * Guests share the database and the bucket with the owner. This is about what neither may do to the
 * other, and about what can happen at the same time. The rest is tested where people come in, in the
 * API Worker.
 */
useDatabase();
beforeEach(() => run(api.setTrialSettings({ isOpen: true })));

const OWNER_EMAIL = "owner@example.com";
const LONG_AGO = "2020-01-01T00:00:00.000Z";

const run = <A, E>(effect: Effect.Effect<A, E, api.Store>, { db, bucket }: Store = store) =>
  Effect.runPromise(Effect.provide(effect, api.storeLayer({ DB: db, BUCKET: bucket })));
const sql = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();

const hashOf = (text: string) => Effect.runPromise(sha256Hex(new TextEncoder().encode(text)));
const keys = async (prefix = "") =>
  (await store.bucket.list({ prefix })).objects.map(({ key }) => key);
const textAt = async (key: string) => (await store.bucket.get(key))?.text();
const keyOf = async (text: string) =>
  env.DB.prepare("SELECT r2_key FROM blobs WHERE sha256 = ?1")
    .bind(await hashOf(text))
    .first<string>("r2_key");
const end = (id: string) => run(api.eraseTrials([id]));
const cleanUp = async (isCurrent = true, to = store) => {
  const cleanup = await run(api.startGuestCleanup);
  return run(api.cleanUpGuests(cleanup, { ownerEmail: OWNER_EMAIL, isCurrent }), to);
};

const signUp = (id: string, email = `${id}@example.com`) =>
  sql(`INSERT INTO "user" VALUES (?1, '', ?2, 1, NULL, ?3, ?3)`, id, email, LONG_AGO);

/** Somebody who tries KeepStuff. */
async function start(name: string) {
  await signUp(name);
  const { guest } = await run(api.startTrial(`person ${name}`, name));
  if (!guest) throw new Error("There is no trial");
  const { id } = guest;
  const actor = { workspaceId: id, name };
  const as = async <A, E>(effect: Effect.Effect<A, E, api.Store>, to = store) =>
    run(api.asGuest((await run(api.findGuest(id))) ?? guest)(effect), to);
  const upload = async (text: string, to = store) => {
    const bytes = new TextEncoder().encode(text);
    const sha256 = await hashOf(text);
    await as(api.putBlob(sha256, streamOf(bytes), bytes.length), to);
    return sha256;
  };
  const contentOf = async (html: string) => ({
    title: html,
    summary: "",
    tags: [],
    files: [{ kind: "site" as const, path: "index.html", sha256: await upload(html) }],
  });
  const draft = async (itemId: string, html: string) =>
    as(
      api.saveDraft(actor, itemId, {
        expectedRevision: 0,
        baseVersion: 0,
        content: await contentOf(html),
      }),
    );
  const publish = async (itemId: string, html: string, expectedVersion = 0) =>
    as(api.publishVersion(actor, itemId, { expectedVersion, content: await contentOf(html) }));
  const become = (role: "member" | "trial") =>
    sql("UPDATE guests SET role = ?2 WHERE workspace_id = ?1", id, role);
  const expire = () => sql("UPDATE guests SET ends_at = ?2 WHERE workspace_id = ?1", id, LONG_AGO);
  return { id, actor, as, upload, contentOf, draft, publish, become, expire };
}

/** All that the owner has, in the database and in the bucket. */
async function belongings() {
  const rows = (query: string) => env.DB.prepare(query).all();
  const mine = "SELECT id FROM items WHERE workspace_id = 'default'";
  const found = await Promise.all([
    rows("SELECT * FROM items WHERE workspace_id = 'default' ORDER BY id"),
    ...["versions", "version_files", "drafts", "draft_files"].map((table) =>
      rows(`SELECT * FROM ${table} WHERE item_id IN (${mine}) ORDER BY item_id`),
    ),
    rows("SELECT * FROM blobs WHERE r2_key GLOB 'blobs/*' ORDER BY sha256"),
    rows("SELECT * FROM api_tokens WHERE workspace_id = 'default'"),
    rows("SELECT * FROM workspaces WHERE id = 'default'"),
  ]);
  return {
    rows: found.map(({ results }) => results),
    files: await keys("blobs/"),
    journal: await keys("journal/"),
  };
}
const seen = { expectedVersion: 1, expectedDraftRevision: 0 };

describe("the owner and the guests", () => {
  it("keeps guests out of all that is about the installation", async () => {
    await ownPublish("lesson", 0, "the owner's");
    const { token } = await run(api.createToken(owner, { name: "cli", scopes: ["read"] }));
    await run(api.runHourlyMaintenance());
    await run(api.runDailyMaintenance());
    const [before, status] = [await belongings(), await run(api.getSystemStatus())];

    const ann = await start("ann");
    await ann.publish("one", "Ann's");
    await ann.publish("two", "gone");
    await ann.as(api.setTags(ann.actor, "one", { tags: ["x"], expectedTags: [] }));
    await ann.draft("three", "a draft");
    await ann.as(api.deleteItem(ann.actor, "two", seen));
    const made = await ann.as(api.createToken(ann.actor, { name: "cli", scopes: ["read"] }));
    await ann.as(api.revokeToken(ann.actor, made.summary.id));
    // Even if a file of theirs is lost.
    await store.bucket.delete((await keyOf("Ann's")) as string);
    await sql("UPDATE blobs SET missing_since = ?1 WHERE r2_key NOT GLOB 'blobs/*'", LONG_AGO);

    expect(await run(api.getSystemStatus())).toEqual(status);
    expect(await run(api.countPendingJournal())).toBe(0);
    expect(await run(api.runHourlyMaintenance())).toEqual({ failed: 0, state: "current" });
    await run(api.runDailyMaintenance(Date.now() + 40 * 86_400_000));
    expect(await run(api.getMaintenanceState())).toMatchObject({ cleanupProblem: null });
    expect(await belongings()).toEqual(before);
    expect(await count("items", `workspace_id = '${ann.id}'`)).toBe(3);
    expect(
      await run(api.listItems(owner, { query: "", sort: "updated", limit: 10 })),
    ).toMatchObject({ items: [{ id: "lesson" }] });
    expect(await run(api.listDeletions(owner))).toEqual([]);
    expect(await run(api.authenticateToken(token))).toMatchObject({
      actor: { workspaceId: "default" },
    });
  });

  it("does not take an installation in which only guests have something for one that lost its data", async () => {
    const ann = await start("ann");
    await ann.publish("one", "Ann's");
    expect(await run(api.runHourlyMaintenance())).toMatchObject({ state: "current" });
    // But one that lost everything stays closed to the clean-up, whatever guests have done since.
    await ownUpload("the owner's");
    await sql("DELETE FROM blobs WHERE r2_key GLOB 'blobs/*'");
    expect(await run(api.runHourlyMaintenance())).toMatchObject({ state: "behind" });
    await run(api.runDailyMaintenance(Date.now() + 40 * 86_400_000));
    expect(await keys("blobs/")).toHaveLength(1);
  });

  it("shows neither what the other has", async () => {
    await ownPublish("lesson", 0, "the owner's");
    const ann = await start("ann");
    await ann.publish("hers", "Ann's");
    const notFound = { _tag: "NOT_FOUND", message: '"lesson" does not exist' };
    await expect(ann.as(api.getItem(ann.actor, "lesson"))).rejects.toMatchObject(notFound);
    await expect(ann.as(api.getDraft(ann.actor, "lesson"))).rejects.toMatchObject(notFound);
    await expect(run(api.getItem(owner, "hers"))).rejects.toMatchObject({ _tag: "FORBIDDEN" });
    await expect(run(api.getDraft(owner, "hers"))).rejects.toMatchObject({ _tag: "FORBIDDEN" });
    await expect(ann.publish("lesson", "Ann's", 1)).rejects.toMatchObject({ _tag: "FORBIDDEN" });
    await expect(ownPublish("hers", 1, "the owner's")).rejects.toMatchObject({
      _tag: "FORBIDDEN",
      message: expect.stringContaining("by a guest"),
    });
    await expect(run(api.deleteItem(owner, "hers", seen))).rejects.toThrow();
    // Not even to readers, if a guest ever had something that is shared.
    await sql("UPDATE items SET visibility = 'public', public_id = 'k' WHERE id = 'hers'");
    expect(await run(api.listPublicItems())).toEqual([]);
    expect(await run(api.findSharedItem({ name: "hers", key: null }))).toBeNull();
    expect(await run(api.findSharedItem({ name: "k", key: null }))).toBeNull();
  });
});

describe("a file that both have", () => {
  it("is asked for again when only a guest has it, and then belongs to the owner", async () => {
    const ann = await start("ann");
    await ann.publish("hers", "the same");
    const sha256 = await hashOf("the same");
    expect(await keyOf("the same")).toMatch(/^guest-blobs\//);
    expect(await run(api.findMissingBlobs([sha256]))).toEqual([sha256]);
    const content = { title: "x", summary: "", tags: [] };
    const files = [{ kind: "site" as const, path: "index.html", sha256 }];
    const input = { expectedVersion: 0, content: { ...content, files } };
    await expect(run(api.publishVersion(owner, "lesson", input))).rejects.toMatchObject({
      _tag: "MISSING_BLOB",
    });

    await ownPublish("lesson", 0, "the same");
    expect(await keyOf("the same")).toMatch(/^blobs\//);
    expect(await ann.as(api.findMissingBlobs([sha256]))).toEqual([]);
    await end(ann.id);
    expect(await textAt((await keyOf("the same")) as string)).toBe("the same");
    expect(await run(api.getSystemStatus())).toMatchObject({ missingFiles: 0, versions: 1 });
    // The copy from before is of no use to anybody.
    expect(await keys("guest-blobs/")).toHaveLength(1);
    await expect(sweepLater()).resolves.toMatchObject({ removed: 1 });
    expect(await keys("guest-blobs/")).toEqual([]);
  });

  it("stays with the owner when a guest has it as well", async () => {
    await ownPublish("lesson", 0, "the same");
    const before = await belongings();
    const ann = await start("ann");
    expect(await ann.as(api.findMissingBlobs([await hashOf("the same")]))).toHaveLength(1);
    await ann.publish("hers", "the same");
    expect(await keys("guest-blobs/")).toEqual([]);
    await ann.as(api.deleteItem(ann.actor, "hers", seen));
    await cleanUp();
    await end(ann.id);
    await cleanUp();
    expect(await belongings()).toEqual(before);
  });

  it("outlives the page of the owner for as long as a guest uses it", async () => {
    await ownUpload("the same");
    const ann = await start("ann");
    await ann.upload("the same");
    await sql("UPDATE blobs SET created_at = ?1", LONG_AGO);
    await run(api.sweepBlobs());
    expect(await ann.as(api.findMissingBlobs([await hashOf("the same")]))).toEqual([]);
    await end(ann.id);
    expect(await keys("blobs/")).toHaveLength(1);
    await run(api.sweepBlobs());
    expect(await keys()).toEqual([]);
  });

  it("is repaired for the owner by a guest who has it", async () => {
    await ownPublish("lesson", 0, "the same");
    await store.bucket.delete((await keyOf("the same")) as string);
    await sql("UPDATE blobs SET missing_since = ?1", LONG_AGO);
    const ann = await start("ann");
    await ann.publish("hers", "the same");
    await end(ann.id);
    await cleanUp();
    expect(await textAt((await keyOf("the same")) as string)).toBe("the same");
    expect(await keyOf("the same")).toMatch(/^blobs\//);
    expect(await run(api.getSystemStatus())).toMatchObject({ missingFiles: 0 });
  });

  it("is not used by the owner when it turned into one of a guest right before", async () => {
    const ann = await start("ann");
    const content = await ownContent("the same");
    const input = { expectedVersion: 0, content };
    const between = interruptedQuery("before", "AS fingerprints FROM drafts", async () => {
      await sql("DELETE FROM blobs");
      await ann.upload("the same");
    });
    await expect(run(api.publishVersion(owner, "lesson", input), between)).rejects.toMatchObject({
      _tag: "MISSING_BLOB",
    });
    expect(await count("versions")).toBe(0);
  });

  it("goes to the owner when both upload it at once", async () => {
    const ann = await start("ann");
    const sha256 = await hashOf("the same");
    // The owner is done first, and then the guest.
    const first = interrupted(
      "put",
      "after",
      () => true,
      () => ownUpload("the same"),
    );
    await ann.upload("the same", first);
    expect(await keyOf("the same")).toMatch(/^blobs\//);
    expect(await keys("guest-blobs/")).toEqual([]);
    expect(await ann.as(api.findMissingBlobs([sha256]))).toEqual([]);
  });
});

/** Once an upload cannot be on its way any more. */
async function sweepLater(to = store, isCurrent = true) {
  const { now } = Date;
  Date.now = () => now() + 3_600_000;
  try {
    return await cleanUp(isCurrent, to);
  } finally {
    Date.now = now;
  }
}

const DELETION = {
  schemaVersion: 1 as const,
  type: "deletion" as const,
  latestVersion: 0,
  deletedAt: LONG_AGO,
  deletedBy: "restore",
};

describe("bringing the owner's pages back", () => {
  it("does so also where a trial has taken an ID since", async () => {
    await ownPublish("lesson", 0, "the owner's");
    await ownPublish("other", 0, "deleted");
    await run(api.deleteItem(owner, "other", seen));
    for (const table of ["version_files", "versions", "items", "blobs"]) {
      await sql(`DELETE FROM ${table}`);
    }
    const ann = await start("ann");
    await ann.publish("lesson", "Ann's");
    await ann.publish("other", "the owner's");
    expect(await run(api.runHourlyMaintenance())).toMatchObject({ state: "behind" });
    expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
    expect(await run(api.getItem(owner, "lesson"))).toMatchObject({
      item: { title: "the owner's" },
    });
    expect(await count("items", "id = 'other' AND deleted_at IS NOT NULL")).toBe(1);
    expect(await count("guests")).toBe(0);
    expect(await count("versions", "workspace_id <> 'default'")).toBe(0);
    expect(await textAt((await keyOf("the owner's")) as string)).toBe("the owner's");
    expect(await run(api.runHourlyMaintenance())).toMatchObject({ state: "current" });
  });

  it("changes nothing of a member, and says that something is in the way", async () => {
    await ownPublish("lesson", 0, "the owner's");
    await ownPublish("other", 0, "deleted");
    await run(api.deleteItem(owner, "other", seen));
    for (const table of ["version_files", "versions", "items", "blobs"]) {
      await sql(`DELETE FROM ${table}`);
    }
    const ann = await start("ann");
    await ann.become("member");
    await ann.publish("lesson", "the owner's");
    await ann.publish("other", "Ann's");
    const theirs = async () => [
      (await env.DB.prepare("SELECT * FROM items ORDER BY id").all()).results,
      (await env.DB.prepare("SELECT * FROM versions ORDER BY item_id").all()).results,
    ];
    const before = await theirs();
    expect(await rebuild()).toMatchObject({
      conflicts: ["lesson v1", "other v1"],
    });
    expect(await theirs()).toEqual(before);
    // Nothing of the owner's is cleaned up as long as that is so.
    expect(await run(api.runHourlyMaintenance())).toMatchObject({ state: "behind" });
    const deletion = await run(api.listDeletions(owner));
    expect(deletion).toEqual([]);

    // The way out that the operations guide describes.
    await ownPublish("elsewhere", 0, "the owner's");
    for (const id of ["lesson", "other"]) {
      await store.bucket.delete(await keys(`journal/versions/${id}/`));
    }
    const record = { ...DELETION, itemId: "lesson" };
    await store.bucket.put("journal/deletions/lesson.json", JSON.stringify(record));
    expect(await run(api.runHourlyMaintenance())).toMatchObject({ state: "current" });
    // Nothing of the old pages comes back, also when the member is gone.
    await sql(`DELETE FROM "user"`);
    await cleanUp();
    expect(await run(api.runHourlyMaintenance())).toMatchObject({ state: "behind" });
    expect(await rebuild()).toEqual({ missing: [], conflicts: [] });
    expect((await run(api.listDeletions(owner))).map((entry) => entry.record.itemId)).toEqual([
      "lesson",
      "other",
    ]);
    expect(await run(api.runHourlyMaintenance())).toMatchObject({ state: "current" });
  });

  it("finds the file of a member again that had moved to the owner's", async () => {
    const ann = await start("ann");
    await ann.publish("hers", "the same");
    await ann.become("member");
    const before = await keyOf("the same");
    // The owner needs it for a draft, which no journal knows. Then D1 is restored to before that.
    await ownUpload("the same");
    await sweepLater();
    expect(await keys("guest-blobs/")).toEqual([]);
    await sql("UPDATE blobs SET r2_key = ?1", before);
    await rebuild();
    // The owner has nothing else, which looks as if D1 were empty.
    const { state } = await run(api.runHourlyMaintenance());
    expect(state).toBe("behind");
    await sweepLater(store, state === "behind" ? false : undefined);
    expect(await textAt((await keyOf("the same")) as string)).toBe("the same");
    expect(await count("blobs", "missing_since IS NOT NULL")).toBe(0);
  });

  it("refuses a backup for an ID that a guest has", async () => {
    const ann = await start("ann");
    await ann.publish("lesson", "Ann's");
    await ann.as(api.deleteItem(ann.actor, "lesson", seen));
    const record = { ...DELETION, itemId: "lesson" };
    await expect(run(api.importRecord(owner, record))).rejects.toMatchObject({ _tag: "FORBIDDEN" });
    expect(await keys("journal/")).toEqual([]);
    await end(ann.id);
    await run(api.importRecord(owner, record));
    expect(await keys("journal/")).toHaveLength(1);
  });
});

describe("a member", () => {
  it("keeps everything after the day is over, with other limits than a trial", async () => {
    const ann = await start("ann");
    await ann.publish("one", "first");
    await ann.become("member");
    await ann.expire();
    await sql("UPDATE guests SET changes = 100000, uploads = 100000, uploaded_bytes = 1e12");
    expect(await sweepLater()).toEqual({ ended: 0, removed: 0 });
    await run(api.eraseTrials([ann.id]));
    await run(api.eraseAllTrials());
    expect(await run(api.findGuest(ann.id))).toEqual({ id: ann.id, endsAt: null });
    expect(await run(api.findGuestOf("ann"))).toEqual({ id: ann.id, endsAt: null });
    expect(await run(api.admitToTrial("person ann"))).toBe("running");
    expect(await run(api.spendChange(ann.id))).toBe(true);
    expect(await run(api.spendUpload(ann.id, 20_000_000))).toBe(true);
    for (const id of ["two", "three", "four"]) await ann.publish(id, id);
    for (const version of [1, 2, 3, 4, 5]) await ann.publish("one", `v${version + 1}`, version);
    expect(await ann.as(api.getItem(ann.actor, "one"))).toMatchObject({
      item: { latestVersion: 6 },
    });
    // Takes no place of those who try it, and is not among them.
    await run(api.setTrialSettings({ seats: 1 }));
    expect(await run(api.getTrialState())).toBe("open");
    expect(await run(api.listTrials())).toEqual([]);
    // Still a guest: no journal, and nothing of anybody else.
    expect(await keys("journal/")).toEqual([]);
    const { sha256 } = { sha256: await ownUpload("the owner's") };
    expect(await ann.as(api.findMissingBlobs([sha256]))).toEqual([sha256]);

    await ann.become("trial");
    expect(await cleanUp()).toMatchObject({ ended: 1 });
    expect(await count("items")).toBe(0);
  });

  it("can use up so much a day, and hold so much altogether", async () => {
    const ann = await start("ann");
    await ann.become("member");
    const change = () => run(api.spendChange(ann.id));
    const upload = (bytes: number) => run(api.spendUpload(ann.id, bytes));
    const most = MEMBER.uploadedBytesPerDay;
    await sql("UPDATE guests SET counted_on = date('now')");
    await sql("UPDATE guests SET changes = ?1", MEMBER.changesPerDay - 1);
    expect(await Promise.all([change(), change()])).toEqual(expect.arrayContaining([true, false]));
    expect(await upload(most)).toBe(true);
    expect(await upload(1)).toBe(false);
    await sql("UPDATE guests SET uploaded_bytes = 0, uploads = ?1", MEMBER.uploadsPerDay);
    expect(await upload(1)).toBe(false);

    await sql("UPDATE guests SET counted_on = '2020-01-01'");
    expect(await upload(1)).toBe(true);
    expect(await change()).toBe(true);
    expect(await count("guests", "changes = 1 AND uploads = 1 AND uploaded_bytes = 1")).toBe(1);

    // What others have does not count, and what is deleted makes room.
    await (await start("bob")).upload("Bob's");
    await ann.publish("page", "Ann's");
    await sql("UPDATE blobs SET size = ?1", MEMBER.storedBytes);
    expect(await upload(1)).toBe(false);
    expect(await change()).toBe(true);
    await ann.as(api.deleteItem(ann.actor, "page", seen));
    expect(await upload(1)).toBe(true);
  });

  it("can have so many pages, versions and tokens", async () => {
    const ann = await start("ann");
    await ann.publish("page", "one");
    await ann.become("member");
    await sql("UPDATE items SET latest_version = ?1", MEMBER.versions);
    await expect(ann.publish("page", "more", MEMBER.versions)).rejects.toMatchObject({
      message: "A page of this account has at most 100 versions",
    });
    await sql(
      `WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       INSERT INTO items (id, workspace_id, created_by, created_at, updated_at)
       SELECT 'page-' || i, ?2, 'ann', ?3, ?3 FROM n`,
      MEMBER.pages,
      ann.id,
      LONG_AGO,
    );
    await expect(ann.publish("another", "x")).rejects.toMatchObject({
      message: "This account holds at most 100 pages. Delete one to make room",
    });
    const token = (name: string) => ann.as(api.createToken(ann.actor, { name, scopes: ["read"] }));
    const names = Array.from({ length: MEMBER.tokens }, (_, i) => `token ${i}`);
    for (const name of names) await token(name);
    await expect(token("more")).rejects.toMatchObject({
      message: "This account has at most 10 tokens",
    });
    // One that was revoked makes room.
    await sql("UPDATE api_tokens SET revoked_at = ?1 WHERE name = 'token 3'", LONG_AGO);
    await token("more");
  });

  it("does not keep files that nothing uses any more, but those of a trial until its end", async () => {
    const ann = await start("ann");
    for (const [revision, html] of ["one", "two", "three"].entries()) {
      await ann.as(
        api.saveDraft(ann.actor, "draft", {
          expectedRevision: revision,
          baseVersion: 0,
          content: await ann.contentOf(html),
        }),
      );
    }
    await ann.publish("page", "published");
    await cleanUp();
    await sql("UPDATE guest_files SET claimed_at = ?1", LONG_AGO);
    await cleanUp();
    expect(await keys("guest-blobs/")).toHaveLength(4);

    await ann.become("member");
    await ann.upload("just now");
    await ann.upload("one");
    await cleanUp();
    expect(await keyOf("two")).toBeNull();
    const kept = ["one", "three", "published", "just now"].map(keyOf);
    expect((await keys("guest-blobs/")).sort()).toEqual((await Promise.all(kept)).sort());
  });

  it("stays when that was decided while the trial was about to be erased", async () => {
    const ann = await start("ann");
    await ann.publish("one", "first");
    await ann.expire();
    const between = interruptedQuery("after", "role = 'trial' AND ends_at <= ?1", () =>
      ann.become("member"),
    );
    await cleanUp(true, between);
    expect(await ann.as(api.getItem(ann.actor, "one"))).toMatchObject({ item: { title: "first" } });
    expect(await count("past_trials")).toBe(0);
    expect(await count(`"user"`)).toBe(1);
  });
});

describe("the end of a guest", () => {
  it("comes with the end of the account, and takes along all of theirs", async () => {
    await signUp("owner", OWNER_EMAIL);
    await ownPublish("lesson", 0, "the owner's");
    const before = await belongings();
    const [ann, bob] = [await start("ann"), await start("bob")];
    await ann.become("member");
    await ann.publish("one", "Ann's");
    await ann.draft("two", "Ann's draft");
    await ann.as(api.createToken(ann.actor, { name: "cli", scopes: ["read"] }));
    await bob.publish("three", "Bob's");
    await sql(`DELETE FROM "user" WHERE "id" = 'ann'`);
    expect(await run(api.findGuest(ann.id))).toBeNull();
    await cleanUp();
    expect(await count("workspaces")).toBe(2);
    expect(await count("api_tokens")).toBe(0);
    expect(await count("items")).toBe(2);
    expect(await count("drafts")).toBe(0);
    expect(await keys("guest-blobs/")).toEqual([await keyOf("Bob's")]);
    expect(await belongings()).toEqual(before);
    expect(await count(`"user"`)).toBe(2);
  });

  it("never erases anything of the owner, whatever it is asked for", async () => {
    await signUp("owner", OWNER_EMAIL);
    await ownUpload("waits for its page");
    await ownPublish("lesson", 0, "the owner's");
    await run(api.createToken(owner, { name: "cli", scopes: ["read"] }));
    const before = await belongings();
    await end("default");
    await sweepLater();
    expect(await belongings()).toEqual(before);
    expect(await count(`"user"`)).toBe(1);
    await expect(
      sql(
        "INSERT INTO guests VALUES ('default', 'owner', 'p', 'trial', ?1, ?1, 0, 0, 0, '')",
        LONG_AGO,
      ),
    ).rejects.toThrow("CHECK");
  });

  it("removes no file that D1 may only have forgotten", async () => {
    const ann = await start("ann");
    await ann.publish("one", "Ann's");
    await ann.become("member");
    await sql("DELETE FROM version_files");
    await sql("DELETE FROM guest_files");
    await sql("DELETE FROM blobs");
    const { now } = Date;
    Date.now = () => now() + 3_600_000;
    expect(await cleanUp(false).finally(() => (Date.now = now))).toEqual({ ended: 0, removed: 0 });
    expect(await keys("guest-blobs/")).toHaveLength(1);
    expect(await sweepLater()).toEqual({ ended: 0, removed: 1 });
  });

  it("stops when D1 is restored or rebuilt meanwhile", async () => {
    const [ann, bob] = [await start("ann"), await start("bob")];
    await ann.publish("one", "Ann's");
    await ann.become("member");
    await bob.publish("two", "Bob's");
    await bob.expire();
    const restore = () => sql("DELETE FROM system_state WHERE key = 'guest_cleanup_run'");
    const rows = interruptedQuery("after", "role = 'trial' AND ends_at <= ?1", restore);
    await expect(sweepLater(rows)).rejects.toThrow("restored or rebuilt");
    expect(await count("guests")).toBe(2);

    // The row of an unused file is gone already, and D1 brings it back.
    await bob.become("member");
    await sql("DELETE FROM guest_files WHERE workspace_id = ?1", ann.id);
    await sql("DELETE FROM version_files WHERE item_id = 'one'");
    const unused = interruptedQuery("after", "DELETE FROM blobs WHERE r2_key GLOB", restore);
    await expect(sweepLater(unused)).rejects.toThrow("restored or rebuilt");
    expect(await keys("guest-blobs/")).toHaveLength(2);

    const files = interrupted(
      "list",
      "after",
      () => true,
      async () => {
        for (const table of ["version_files", "guest_files", "blobs"]) {
          await sql(`DELETE FROM ${table}`);
        }
        await run(api.startRebuild);
      },
    );
    await expect(sweepLater(files)).rejects.toThrow("restored or rebuilt");
    expect(await keys("guest-blobs/")).toHaveLength(2);
  });

  it("forgets who signed in and is no guest", async () => {
    await signUp("owner", "Owner@Example.com");
    await signUp("stranger");
    await start("ann");
    await cleanUp();
    const { results } = await env.DB.prepare(`SELECT "id" FROM "user" ORDER BY "id"`).all();
    expect(results).toEqual([{ id: "ann" }, { id: "owner" }]);
  });
});

const ITEM_STATE = "sharing_journaled, latest_version";

it("does not show a draft of somebody who took over the ID in between", async () => {
  const [ann, bob] = [await start("ann"), await start("bob")];
  await ann.draft("lesson", "Ann's");
  const taken = interruptedQuery("after", ITEM_STATE, async () => {
    await end(ann.id);
    await bob.draft("lesson", "Bob's");
  });
  await expect(ann.as(api.getDraft(ann.actor, "lesson"), taken)).rejects.toMatchObject({
    _tag: "NOT_FOUND",
  });
  expect((await bob.as(api.getDraft(bob.actor, "lesson"))).title).toBe("Bob's");
});

it("erases nothing of somebody else, whoever had the ID before", async () => {
  const [ann, bob] = [await start("ann"), await start("bob")];
  await ann.publish("lesson", "Ann's");
  await end(ann.id);
  await bob.publish("lesson", "Bob's");
  await expect(ann.as(api.deleteItem(ann.actor, "lesson", seen))).rejects.toMatchObject({
    _tag: "NOT_FOUND",
  });
  // Nor of one's own, if it is not what was seen.
  const old = { expectedVersion: 7, expectedDraftRevision: 0 };
  await expect(bob.as(api.deleteItem(bob.actor, "lesson", old))).rejects.toMatchObject({
    _tag: "VERSION_CONFLICT",
  });
  expect(await count("versions")).toBe(1);
  expect(await count("version_files")).toBe(1);
  expect(await count("guest_files")).toBe(1);
});

it("keeps what was uploaded until the trial ends, but not what was deleted", async () => {
  const ann = await start("ann");
  const waiting = await ann.upload("not published yet");
  await ann.publish("one", "in both");
  await ann.publish("two", "in both");
  await ann.publish("three", "only here");
  await sql("UPDATE blobs SET created_at = ?1", LONG_AGO);
  expect(await cleanUp()).toEqual({ ended: 0, removed: 0 });
  expect(await ann.as(api.findMissingBlobs([waiting]))).toEqual([]);

  await ann.as(api.deleteItem(ann.actor, "one", seen));
  await ann.as(api.deleteItem(ann.actor, "three", seen));
  expect(await cleanUp()).toEqual({ ended: 0, removed: 1 });
  const left = await Promise.all(["not published yet", "in both"].map(hashOf));
  expect(await ann.as(api.findMissingBlobs(left))).toEqual([]);
  expect(await keys()).toHaveLength(2);
});

it("leaves no file behind when the trial ends during the upload", async () => {
  const ann = await start("ann");
  const ended = interrupted(
    "put",
    "after",
    () => true,
    () => end(ann.id),
  );
  await expect(ann.upload("too late", ended)).rejects.toThrow();
  expect(await keys()).toEqual([]);
  expect(await count("blobs")).toBe(0);
});

it("keeps the file of whoever uploads the same when another trial ends", async () => {
  const [ann, bob] = [await start("ann"), await start("bob")];
  const both = interrupted(
    "put",
    "after",
    () => true,
    async () => {
      await bob.upload("the same");
      await end(ann.id);
    },
  );
  await expect(ann.upload("the same", both)).rejects.toThrow();
  expect(await keys()).toHaveLength(1);
  expect(await bob.as(api.findMissingBlobs([await hashOf("the same")]))).toEqual([]);
});
