import { expect, it } from "vitest";
import {
  authenticateToken,
  createToken,
  deleteItem,
  findPreviewFile,
  findSharedFile,
  findSharedItem,
  findSharedManifest,
  listDeletions,
  listPublicItems,
  listSharedVersions,
  listTokens,
  publishVersion,
  revokeToken,
  saveDraft,
  setSharing,
} from "../src/index.ts";
import { actor, content, expectCode, publish, store, upload, useDatabase } from "./helpers.ts";

useDatabase();
const { db } = store;

/** Everything a reader could try with a public ID. */
async function readableParts(publicId: string) {
  const [file, item, versions, manifest] = await Promise.all([
    findSharedFile(db, publicId, 1, "index.html"),
    findSharedItem(db, publicId),
    listSharedVersions(db, publicId),
    findSharedManifest(db, publicId, 1),
  ]);
  return [file, item, versions[0], manifest].filter(Boolean).length;
}

it("shares by link, publicly and not at all", async () => {
  await publish("share", 0, "one");
  expect(await readableParts("share")).toBe(0);

  const link = await setSharing(store, actor, "share", { visibility: "link", expectedVersion: 1 });
  const publicId = link.publicId ?? "";
  expect(publicId).toMatch(/^share-\w{16}$/);
  expect(await readableParts(publicId)).toBe(4);
  expect(await readableParts("share")).toBe(0);
  expect(await listPublicItems(db)).toEqual([]);

  await setSharing(store, actor, "share", { visibility: "public", expectedVersion: 1 });
  expect((await listPublicItems(db)).map((item) => item.publicId)).toEqual([publicId]);

  await setSharing(store, actor, "share", { visibility: "private" });
  expect(await readableParts(publicId)).toBe(0);
  expect(await listPublicItems(db)).toEqual([]);

  const again = await setSharing(store, actor, "share", { visibility: "link", expectedVersion: 1 });
  expect(again.publicId).toBe(publicId);
});

it("uses the plain ID when an item is public from the start", async () => {
  await publish("tutorial", 0, "one");
  const result = await setSharing(store, actor, "tutorial", {
    visibility: "public",
    expectedVersion: 1,
  });
  expect(result.publicId).toBe("tutorial");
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
  expect(await findSharedFile(db, "with-source", 1, "App.tsx")).toBeNull();
  const manifest = await findSharedManifest(db, "with-source", 1);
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
  await save(1, "two");
  expect(await findPreviewFile(db, claims, "index.html")).toBeNull();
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
  await deleteItem(store, actor, "doomed", { expectedVersion: 2, expectedDraftRevision: 0 });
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
  await session?.recordUse?.();
  expect((await authenticateToken(store, token))?.recordUse).toBeNull();
  expect(JSON.stringify(await listTokens(store, actor))).not.toContain(token);

  await revokeToken(store, actor, summary.id);
  expect(await authenticateToken(store, token)).toBeNull();
  await expectCode(revokeToken(store, actor, summary.id), "NOT_FOUND");
});
