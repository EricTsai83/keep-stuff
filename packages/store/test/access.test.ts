import { expect, it } from "vitest";
import { actor, content, expectCode, publish, store, upload, useDatabase } from "./helpers.ts";
import {
  authenticateToken,
  createToken,
  deleteItem,
  findPreviewFile,
  findSharedFile,
  findSharedItem,
  findSharedManifest,
  isDraftReplaced,
  listDeletions,
  listPublicItems,
  listSharedVersions,
  listTokens,
  publishVersion,
  revokeToken,
  run,
  saveDraft,
  setSharing,
} from "./promised.ts";

useDatabase();
const { db } = store;

/** Everything a reader could try with an ID or key, and the key from a share link's query. */
async function readableParts(name: string, key: string | null = null) {
  const address = { name, key };
  const [file, item, versions, manifest] = await Promise.all([
    findSharedFile(db, address, 1, "index.html"),
    findSharedItem(db, address),
    listSharedVersions(db, address),
    findSharedManifest(db, address, 1),
  ]);
  return [file, item, versions[0], manifest].filter(Boolean).length;
}

const share = async (id: string, visibility: "link" | "public", expectedVersion = 1) =>
  (await setSharing(store, actor, id, { visibility, expectedVersion })).shareKey ?? "";
const stopSharing = (id: string) => setSharing(store, actor, id, { visibility: "private" });

it("opens an item shared by link only with its key", async () => {
  await publish("by-link", 0, "one");
  await publish("neighbor", 0, "one");
  expect(await readableParts("by-link")).toBe(0);

  const key = await share("by-link", "link");
  const otherKey = await share("neighbor", "link");
  expect(key).toMatch(/^[0-9a-z]{16}$/);
  expect(await readableParts("by-link", key)).toBe(4);
  expect(await readableParts(key)).toBe(4);
  for (const wrong of [null, "", "by-link", otherKey]) {
    expect(await readableParts("by-link", wrong), String(wrong)).toBe(0);
  }
  expect(await listPublicItems(db)).toEqual([]);
});

it("makes a new key after sharing stopped, so old links stay dead", async () => {
  await publish("again", 0, "one");
  const first = await share("again", "link");
  expect((await stopSharing("again")).shareKey).toBeNull();
  expect(await readableParts("again", first)).toBe(0);

  const second = await share("again", "link");
  expect(second).not.toBe(first);
  expect(await readableParts("again", second)).toBe(4);
  expect(await readableParts("again", first)).toBe(0);
  expect(await readableParts(first)).toBe(0);
  // Sharing the same way again is a retry, not a new link.
  expect(await share("again", "link")).toBe(second);
});

it("opens a public item by its ID until it is narrowed to a link", async () => {
  await publish("open", 0, "one");
  const key = await share("open", "link");
  expect(await share("open", "public")).toBe(key);
  expect((await listPublicItems(db)).map((item) => item.id)).toContain("open");
  expect(await readableParts("open")).toBe(4);
  expect(await readableParts("open", key)).toBe(4);

  expect(await share("open", "link")).toBe(key);
  expect(await readableParts("open")).toBe(0);
  expect(await readableParts("open", key)).toBe(4);
});

/** Sharing as it was stored before keys existed. */
const shareTheOldWay = (id: string, visibility: string, publicId: string) =>
  db
    .prepare("UPDATE items SET visibility = ?2, public_id = ?3, sharing_revision = 1 WHERE id = ?1")
    .bind(id, visibility, publicId)
    .run();

it("keeps links from before keys existed", async () => {
  await publish("old-link", 0, "one");
  await shareTheOldWay("old-link", "link", "old-link-0123456789abcdef");
  expect(await readableParts("old-link-0123456789abcdef")).toBe(4);
  expect(await readableParts("old-link", "old-link-0123456789abcdef")).toBe(4);
  expect(await readableParts("old-link")).toBe(0);

  await publish("old-public", 0, "one");
  await shareTheOldWay("old-public", "public", "old-public");
  expect(await readableParts("old-public")).toBe(4);
  // Its ID was its public code. That is no secret, so a link needs a real key.
  const key = await share("old-public", "link");
  expect(await readableParts("old-public")).toBe(0);
  expect(await readableParts("old-public", key)).toBe(4);

  // Withdrawn under the old rules, which kept the code for next time.
  await publish("old-private", 0, "one");
  await shareTheOldWay("old-private", "private", "old-private-0123456789abcdef");
  await share("old-private", "link");
  expect(await readableParts("old-private-0123456789abcdef")).toBe(0);
});

it("does not widen access to a version the author has not seen", async () => {
  await publish("review", 0, "one");
  await publish("review", 1, "two");
  await expectCode(
    setSharing(store, actor, "review", { visibility: "link", expectedVersion: 1 }),
    "VERSION_CONFLICT",
  );
  await setSharing(store, actor, "review", { visibility: "link", expectedVersion: 2 });
  await publish("review", 2, "three");
  // Going private needs no version, and repeating it is harmless.
  await setSharing(store, actor, "review", { visibility: "private" });
  expect((await setSharing(store, actor, "review", { visibility: "private" })).visibility).toBe(
    "private",
  );
});

it("cannot share something without a published version", async () => {
  const c = await content("d");
  await saveDraft(store, actor, "only-draft", { expectedRevision: 0, baseVersion: 0, content: c });
  await expectCode(
    setSharing(store, actor, "only-draft", { visibility: "link", expectedVersion: 1 }),
    "NOT_PUBLISHED",
  );
});

it("never exposes source files or drafts to readers", async () => {
  const source = {
    kind: "source" as const,
    path: "App.tsx",
    sha256: await upload("secret source"),
  };
  const c = await content("built", { files: [source] });
  await publishVersion(store, actor, "with-source", { expectedVersion: 0, content: c });
  await setSharing(store, actor, "with-source", { visibility: "public", expectedVersion: 1 });
  expect(await findSharedFile(db, { name: "with-source", key: null }, 1, "App.tsx")).toBeNull();
  const manifest = await findSharedManifest(db, { name: "with-source", key: null }, 1);
  expect(manifest?.files.map((file) => file.path)).toEqual(["index.html"]);

  const preview = {
    itemId: "with-source",
    expiresAt: 0,
    target: { type: "version" as const, number: 1 },
  };
  expect(await findPreviewFile(db, preview, "App.tsx")).toBeNull();
  expect(await findPreviewFile(db, preview, "index.html")).not.toBeNull();
});

it("previews only the draft revision the token names", async () => {
  const save = async (expectedRevision: number, html: string) =>
    saveDraft(store, actor, "peek", {
      expectedRevision,
      baseVersion: 0,
      content: await content(html),
    });
  await save(0, "one");
  const claims = { itemId: "peek", expiresAt: 0, target: { type: "draft" as const, number: 1 } };
  expect(await findPreviewFile(db, claims, "index.html")).not.toBeNull();
  expect(await isDraftReplaced(db, claims)).toBe(false);
  await save(1, "two");
  expect(await findPreviewFile(db, claims, "index.html")).toBeNull();
  expect(await isDraftReplaced(db, claims)).toBe(true);
});

it("withdraws every version at once on deletion", async () => {
  await publish("doomed", 0, "one");
  await setSharing(store, actor, "doomed", { visibility: "public", expectedVersion: 1 });
  expect(await readableParts("doomed")).toBe(4);
  await publish("doomed", 1, "two");
  await expectCode(
    deleteItem(store, actor, "doomed", { expectedVersion: 1, expectedDraftRevision: 0 }),
    "VERSION_CONFLICT",
  );
  expect(await readableParts("doomed")).toBe(4);
  const c = await content("a new draft");
  await saveDraft(store, actor, "doomed", { expectedRevision: 0, baseVersion: 2, content: c });
  await expectCode(
    deleteItem(store, actor, "doomed", { expectedVersion: 2, expectedDraftRevision: 0 }),
    "VERSION_CONFLICT",
  );
  await deleteItem(store, actor, "doomed", { expectedVersion: 2, expectedDraftRevision: 1 });
  expect(await readableParts("doomed")).toBe(0);
  const preview = {
    itemId: "doomed",
    expiresAt: 0,
    target: { type: "version" as const, number: 1 },
  };
  expect(await findPreviewFile(db, preview, "index.html")).toBeNull();
  await expectCode(
    setSharing(store, actor, "doomed", { visibility: "link", expectedVersion: 2 }),
    "ITEM_DELETED",
  );
  const deletions = await listDeletions(store, actor);
  expect(deletions.map(({ record }) => record.itemId)).toContain("doomed");
});

it("authenticates API tokens until they are revoked", async () => {
  const { token, summary } = await createToken(store, actor, { name: "laptop", scopes: ["read"] });
  expect(token).toMatch(/^ks_[\w-]{43}$/);
  const session = await authenticateToken(store, token);
  expect(session).toMatchObject({
    actor: { workspaceId: "default", name: "token:laptop" },
    scopes: ["read"],
  });
  if (session?.recordUse) await run(store, session.recordUse);
  expect((await authenticateToken(store, token))?.recordUse).toBeNull();
  expect(JSON.stringify(await listTokens(store, actor))).not.toContain(token);

  await revokeToken(store, actor, summary.id);
  expect(await authenticateToken(store, token)).toBeNull();
  await expectCode(revokeToken(store, actor, summary.id), "NOT_FOUND");
});

it("gives no two working tokens names that look the same", async () => {
  const create = (name: string) => createToken(store, actor, { name, scopes: ["read"] });
  const { summary } = await create("Codex on MacBook");
  for (const name of ["Codex on MacBook", "codex  ON macbook", "Codex on\u200b MacBook"]) {
    await expectCode(create(name), "INVALID_INPUT");
  }
  await create("Codex on Mac mini");
  await revokeToken(store, actor, summary.id);
  await create("Codex on MacBook");

  const names = ["Pi", "pi", "PI ", "p\u200bi"];
  const results = await Promise.allSettled([...names, "Other"].map(create));
  expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(2);
  const left = (await listTokens(store, actor)).map(({ name }) => name.toLowerCase());
  expect(left.filter((name) => name.startsWith("p"))).toHaveLength(1);
});
