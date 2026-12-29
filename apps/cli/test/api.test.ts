import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import type { DraftDetail, ItemDetail, VersionDetail, Visibility } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api-client.ts";
import { uploadMissing } from "../src/content.ts";
import {
  type Api,
  connect,
  exportCommand,
  fingerprint,
  importCommand,
  sha256Hex,
} from "./promised.ts";

type Handler = (request: IncomingMessage, response: ServerResponse) => void;
type Route = (attempt: number, body: string) => unknown;

const cleanups: (() => void)[] = [];
beforeEach(async () => {
  vi.stubEnv("XDG_CONFIG_HOME", await mkdtemp(join(tmpdir(), "keepstuff-config-")));
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function serve(handler: Handler): Promise<Api> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => server.close());
  const { port } = server.address() as AddressInfo;
  return connect({ url: `http://127.0.0.1:${port}`, token: "ks_test" });
}

const failure = (code: string) => ({ ok: false, error: { code, message: code } });
class Answer {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    this.status = status;
    this.body = body;
  }
}

const time = "2026-01-02T03:04:05.000Z";
const anItem: Omit<ItemDetail, "id" | "versions"> = {
  visibility: "private",
  latestVersion: 0,
  draftRevision: 0,
  title: "",
  summary: "",
  tags: [],
  publishedAt: null,
  draftUpdatedAt: null,
  draftFingerprint: null,
  hasUnpublishedChanges: false,
  updatedAt: time,
  shareUrl: null,
  manageUrl: "",
};
/** Adds what a server always sends, so that a route only has to name what a test is about. */
function complete(name: string, body: unknown): unknown {
  if (typeof body !== "object" || body === null) return body;
  if (name === "GET /items") {
    const { items, ...page } = body as { items: object[] };
    return { ...page, items: items.map((item) => ({ ...anItem, ...item })) };
  }
  if (/^GET \/items\/[^/]+$/.test(name)) {
    const { versions, ...item } = body as { versions: object[] };
    const aVersion = { title: "", publishedBy: "eric", versionUrl: null };
    return { ...anItem, ...item, versions: versions.map((own) => ({ ...aVersion, ...own })) };
  }
  if (/^PUT .*\/draft$/.test(name)) {
    return { ok: true, id: "", revision: 1, updatedAt: time, manageUrl: "", ...body };
  }
  return body;
}

/** Serves an API from a table. Routes receive how often they were asked, and the request's body. */
async function serveRoutes(routes: Record<string, Route>) {
  const calls: string[] = [];
  const api = await serve(async (request, response) => {
    const sent = await text(request);
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const name = `${request.method} ${decodeURIComponent(pathname.replace("/api/v1", ""))}`;
    calls.push(name);
    const result = await routes[name]?.(calls.filter((call) => call === name).length, sent);
    const { status, body } =
      result instanceof Answer
        ? result
        : result === undefined
          ? { status: 404, body: failure("NOT_FOUND") }
          : { status: 200, body: complete(name, result) };
    const isFile = typeof body === "string";
    const type = isFile ? "application/octet-stream" : "application/json";
    response.writeHead(status, { "Content-Type": type });
    response.end(isFile ? body : JSON.stringify(body));
  });
  return { api, calls };
}

it("asks again when an answer breaks off, or says to wait", async () => {
  let attempts = 0;
  const api = await serve((_request, response) => {
    attempts++;
    if (attempts === 1) {
      response.writeHead(200, { "Content-Length": "10" }).write("01234");
      setTimeout(() => response.destroy(), 20);
    } else if (attempts === 2) {
      response.writeHead(429).end("slow down");
    } else {
      response.writeHead(200, { "Content-Type": "application/octet-stream" }).end("<!doctype>");
    }
  });
  const bytes = await api.download("a", 1, "site", "index.html");
  expect(new TextDecoder().decode(bytes)).toBe("<!doctype>");
  expect(attempts).toBe(3);
});

it("does not repeat a request that would fail again", async () => {
  const { api, calls } = await serveRoutes({
    "GET /items/a": () => new Answer(500, failure("INTERNAL")),
  });
  await expect(api.getItem("a")).rejects.toMatchObject({ code: "INTERNAL" });
  expect(calls).toHaveLength(1);
});

async function versionOf(itemId: string, page: string): Promise<VersionDetail> {
  const sha256 = await sha256Hex(page);
  const file = { kind: "site" as const, path: "index.html", size: page.length };
  const files = [{ ...file, sha256, mediaType: "text/html" }];
  const content = { title: itemId, summary: "", tags: [], files };
  return {
    itemId,
    version: 1,
    ...content,
    fingerprint: await fingerprint(content),
    publishedAt: time,
    publishedBy: "eric",
  };
}
async function draftOf(itemId: string, revision: number, page: string): Promise<DraftDetail> {
  const { itemId: id, title, summary, tags, files } = await versionOf(itemId, page);
  const content = { title, summary, tags, files };
  const draft = { ...content, itemId: id, fingerprint: await fingerprint(content) };
  return { ...draft, revision, baseVersion: 0, updatedAt: time, updatedBy: "eric" };
}
const listed = ({ version, fingerprint, publishedAt }: VersionDetail) => ({
  version,
  fingerprint,
  publishedAt,
});
const list = (...ids: string[]) => ({ items: ids.map((id) => ({ id })), nextCursor: null });
const newFolder = () => mkdtemp(join(tmpdir(), "keepstuff-api-"));

it("backs up everything else when one item is damaged, and does not call that a success", async () => {
  const good = await versionOf("good", "good");
  const bad = await versionOf("bad", "bad");
  const item = (id: string) => ({
    id,
    draftRevision: 0,
    versions: [listed(id === "good" ? good : bad)],
  });
  const { api, calls } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("bad", "good"),
    "GET /items/bad": () => item("bad"),
    "GET /items/good": () => item("good"),
    "GET /items/bad/versions/1": () => bad,
    "GET /items/good/versions/1": () => good,
    "GET /items/bad/versions/1/files/site/index.html": () => new Answer(500, failure("INTERNAL")),
    "GET /items/good/versions/1/files/site/index.html": () => "good",
    "GET /items/bad/sharing": () => ({ sharing: null }),
    "GET /items/good/sharing": () => ({ sharing: null }),
  });
  const out = await newFolder();
  await expect(exportCommand(api, { out, json: true })).rejects.toMatchObject({
    code: "BACKUP_INCOMPLETE",
    details: { items: 1, failed: [{ id: "bad" }] },
  });
  const saved = join(out, "items/good/versions/1/site/index.html");
  expect(await readFile(saved, "utf8")).toBe("good");
  expect(calls).not.toContain("POST /backups");
});

it("copies an item again when its draft changes, and skips it when it is deleted", async () => {
  const [before, after] = [await draftOf("busy", 1, "old"), await draftOf("busy", 2, "new")];
  const leaving = await versionOf("leaving", "leaving");
  const { api, calls } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("busy", "leaving"),
    "GET /items/busy": (attempt) => ({
      id: "busy",
      draftRevision: attempt === 1 ? 1 : 2,
      draftFingerprint: (attempt === 1 ? before : after).fingerprint,
      versions: [],
    }),
    "GET /items/busy/draft": (attempt) => (attempt === 1 ? before : after),
    "GET /items/busy/draft/files/site/index.html": () => "new",
    "GET /items/busy/sharing": () => ({ sharing: null }),
    "GET /items/leaving": (attempt) =>
      attempt === 1
        ? { id: "leaving", draftRevision: 0, versions: [listed(leaving)] }
        : new Answer(410, failure("ITEM_DELETED")),
    "POST /backups": () => ({ ok: true }),
  });
  const out = await newFolder();
  await exportCommand(api, { out, json: true });
  expect(await readFile(join(out, "items/busy/draft/site/index.html"), "utf8")).toBe("new");
  expect(calls).toContain("POST /backups");
});

/** Writes a backup of items that each have one version and a draft. */
async function backupOf(...ids: string[]) {
  const folder = await newFolder();
  const write = async (path: string, value: unknown) =>
    writeFile(join(folder, path), JSON.stringify(value));
  await write("backup.json", { schemaVersion: 1, completedAt: time });
  await write("deletions.json", []);
  for (const id of ids) {
    await mkdir(join(folder, `items/${id}/versions/1`), { recursive: true });
    await mkdir(join(folder, `items/${id}/draft`), { recursive: true });
    const record = { schemaVersion: 1, type: "version", ...(await versionOf(id, id)) };
    await write(`items/${id}/versions/1/version.json`, record);
    await write(`items/${id}/draft/draft.json`, await draftOf(id, 1, id));
    for (const part of ["versions/1", "draft"]) {
      await mkdir(join(folder, `items/${id}/${part}/site`));
      await writeFile(join(folder, `items/${id}/${part}/site/index.html`), id);
    }
  }
  return folder;
}

it("restores the rest of a backup when a newer draft or version is already there", async () => {
  const folder = await backupOf("one", "two");
  const { api, calls } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": (_, body) =>
      JSON.parse(body).itemId === "one"
        ? new Answer(409, failure("VERSION_CONFLICT"))
        : { ok: true },
    "PUT /items/one/draft": () => new Answer(409, failure("DRAFT_CONFLICT")),
    "PUT /items/two/draft": () => ({ ok: true }),
  });
  await importCommand(api, folder, { json: true });
  expect(calls).toContain("PUT /items/two/draft");
  const output = String(vi.mocked(process.stdout.write).mock.calls[0]?.[0]);
  expect(JSON.parse(output).conflicts).toEqual(["one v1", "one draft"]);
});

it("restores everything else when one item of a backup is damaged, and says so", async () => {
  const folder = await backupOf("bad", "good");
  await writeFile(join(folder, "items/bad/versions/1/version.json"), "{}");
  const { api, calls } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": () => ({ ok: true }),
    "PUT /items/good/draft": () => ({ ok: true }),
  });
  await expect(importCommand(api, folder, { json: true })).rejects.toMatchObject({
    code: "RESTORE_INCOMPLETE",
    details: { items: 1, failed: [{ id: "bad", message: "v1/version.json is damaged" }] },
  });
  expect(calls).toContain("PUT /items/good/draft");
});

it("backs up everything else when this CLI has a bug with one item", async () => {
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("bad", "good"),
    "GET /items/good": () => ({ id: "good", draftRevision: 0, versions: [] }),
    "GET /items/good/sharing": () => ({ sharing: null }),
  });
  const faulty: Api = {
    ...api,
    call: (effect) =>
      api.call(
        Effect.flatMap(ApiClient, (client) =>
          Effect.provideService(effect, ApiClient, {
            ...client,
            getItem: (id) => (id === "bad" ? Effect.die(new Error("a bug")) : client.getItem(id)),
          }),
        ),
      ),
  };
  await expect(exportCommand(faulty, { out: await newFolder(), json: true })).rejects.toMatchObject(
    {
      code: "BACKUP_INCOMPLETE",
      details: { items: 1, failed: [{ id: "bad", message: "Error: a bug" }] },
    },
  );
});

it("does not let an item deleted during a backup come back with it", async () => {
  const record = { schemaVersion: 1, type: "deletion", itemId: "leaving", latestVersion: 1 };
  const deletion = { record: { ...record, deletedAt: time, deletedBy: "eric" }, purgedAt: null };
  const { api } = await serveRoutes({
    "GET /deletions": (attempt) => ({ deletions: attempt === 1 ? [] : [deletion] }),
    "GET /items": () => list("leaving"),
    "GET /items/leaving": () => new Answer(410, failure("ITEM_DELETED")),
    "POST /backups": () => ({ ok: true }),
  });
  const out = await newFolder();
  await exportCommand(api, { out, json: true });
  const saved = JSON.parse(await readFile(join(out, "deletions.json"), "utf8"));
  expect(saved).toEqual([deletion]);
});

it("lets no slow download of an old draft end up in the new one", async () => {
  const files = async (...pages: string[]) =>
    Promise.all(
      pages.map(async (page, i) => ({
        kind: "site" as const,
        path: i === 0 ? "index.html" : "main.js",
        size: page.length,
        sha256: await sha256Hex(page),
        mediaType: "text/html",
      })),
    );
  const draftWith = async (revision: number, ...pages: string[]) => {
    const draft = { ...(await draftOf("busy", revision, "")), files: await files(...pages) };
    return { ...draft, fingerprint: await fingerprint(draft) };
  };
  const old = await draftWith(1, "old page", "old code");
  const current = await draftWith(2, "new page", "new code");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("busy"),
    "GET /items/busy": (attempt) => ({
      id: "busy",
      draftRevision: attempt === 1 ? 1 : 2,
      draftFingerprint: (attempt === 1 ? old : current).fingerprint,
      versions: [],
    }),
    "GET /items/busy/draft": (attempt) => (attempt === 1 ? old : current),
    // The page has changed already, while the old script is still on its way.
    "GET /items/busy/draft/files/site/index.html": () => "new page",
    "GET /items/busy/draft/files/site/main.js": (attempt) =>
      attempt === 1 ? new Promise((resolve) => setTimeout(resolve, 200, "old code")) : "new code",
    "GET /items/busy/sharing": () => ({ sharing: null }),
    "POST /backups": () => ({ ok: true }),
  });
  const out = await newFolder();
  await exportCommand(api, { out, json: true });
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(await readFile(join(out, "items/busy/draft/site/main.js"), "utf8")).toBe("new code");
});

it("notices that a version number was used again, and keeps the older copy", async () => {
  const folder = await backupOf("reused");
  await mkdir(join(folder, "items/reused/versions/2"));
  const versions = join(folder, "items/reused/versions");
  await writeFile(join(versions, "2/version.json"), JSON.stringify(await versionOf("reused", "2")));
  const replacement = await versionOf("reused", "another");
  const { fingerprint: draftFingerprint } = await draftOf("reused", 1, "reused");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("reused"),
    "GET /items/reused": () => ({
      id: "reused",
      draftRevision: 1,
      draftFingerprint,
      versions: [listed(replacement)],
    }),
    "GET /items/reused/versions/1": () => replacement,
    "GET /items/reused/versions/1/files/site/index.html": () => "another",
    "GET /items/reused/sharing": () => ({ sharing: null }),
    "POST /backups": () => ({ ok: true }),
  });
  await exportCommand(api, { out: folder, json: true });
  expect(await readFile(join(versions, "1/site/index.html"), "utf8")).toBe("another");
  expect((await readdir(versions)).map((name) => name.replace(/\d{5,}$/, "")).sort()).toEqual([
    "1",
    "1.replaced-",
    "2.replaced-",
  ]);
  const output = String(vi.mocked(process.stdout.write).mock.calls[0]?.[0]);
  expect(JSON.parse(output).replaced).toEqual(["reused v1", "reused v2"]);
});

it("restores no sharing for an item whose versions are not the ones in the backup", async () => {
  const folder = await backupOf("taken", "free-1", "free-2", "free-3");
  const sharing = { schemaVersion: 1, type: "sharing", itemId: "taken", revision: 1 };
  const shared = { ...sharing, visibility: "public", publicId: "taken" };
  await writeFile(join(folder, "items/taken/sharing.json"), JSON.stringify(shared));
  const types: string[] = [];
  const { api } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": (_, body) => {
      const { itemId, type } = JSON.parse(body);
      types.push(`${itemId} ${type}`);
      return itemId === "taken" ? new Answer(409, failure("VERSION_CONFLICT")) : { ok: true };
    },
    ...Object.fromEntries(
      ["taken", "free-1", "free-2", "free-3"].map((id) => [`PUT /items/${id}/draft`, () => ({})]),
    ),
  });
  await importCommand(api, folder, { json: true });
  expect(types).not.toContain("taken sharing");
  const output = JSON.parse(String(vi.mocked(process.stdout.write).mock.calls[0]?.[0]));
  expect(output).toMatchObject({ items: 4, versions: 3, conflicts: ["taken v1"] });
});

it("forgets no deletion that a rewound server no longer knows", async () => {
  const folder = await backupOf();
  const record = { schemaVersion: 1, type: "deletion", latestVersion: 1, deletedAt: time };
  const entry = (itemId: string) => ({
    record: { ...record, itemId, deletedBy: "eric" },
    purgedAt: null,
  });
  await writeFile(join(folder, "deletions.json"), JSON.stringify([entry("old")]));
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [entry("new")] }),
    "GET /items": () => list(),
    "POST /backups": () => ({ ok: true }),
  });
  await exportCommand(api, { out: folder, json: true });
  const saved = JSON.parse(await readFile(join(folder, "deletions.json"), "utf8"));
  expect(saved).toEqual([entry("old"), entry("new")]);
});

it("skips items that were deleted after the backup was made", async () => {
  const folder = await backupOf("gone");
  const { api, calls } = await serveRoutes({
    "GET /items/gone": () => new Answer(410, failure("ITEM_DELETED")),
  });
  await importCommand(api, folder, { json: true });
  expect(calls).toEqual(["GET /items/gone"]);
});

it("keeps a newer draft that a rewound server has forgotten", async () => {
  const folder = await backupOf("sketch");
  const draft = join(folder, "items/sketch/draft/draft.json");
  await writeFile(draft, JSON.stringify(await draftOf("sketch", 5, "newer")));
  const older = await draftOf("sketch", 3, "older");
  const item = { id: "sketch", draftRevision: 3, draftFingerprint: older.fingerprint };
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("sketch"),
    "GET /items/sketch": async () => ({
      ...item,
      versions: [listed(await versionOf("sketch", "sketch"))],
    }),
    "GET /items/sketch/draft": () => older,
    "GET /items/sketch/draft/files/site/index.html": () => "older",
    "GET /items/sketch/sharing": () => ({ sharing: null }),
    "POST /backups": () => ({ ok: true }),
  });
  await exportCommand(api, { out: folder, json: true });
  const names = await readdir(join(folder, "items/sketch"));
  const aside = names.find((name) => name.startsWith("draft.replaced-")) ?? "";
  const kept = JSON.parse(
    await readFile(join(folder, "items/sketch", aside, "draft.json"), "utf8"),
  );
  expect(kept.revision).toBe(5);
  expect(JSON.parse(await readFile(draft, "utf8")).revision).toBe(3);
});

/** Leaves a backup as an export does that is killed in the middle of replacing a folder. */
async function interruptReplacing(target: string, files: Record<string, string>) {
  await rename(target, `${target}.previous`);
  await mkdir(join(`${target}.partial`, "site"), { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    await writeFile(join(`${target}.partial`, path), content);
  }
}

it("restores what an export was replacing when it was killed", async () => {
  const folder = await backupOf("whole", "torn");
  const newer = await draftOf("whole", 2, "newer");
  await interruptReplacing(join(folder, "items/whole/draft"), {
    "site/index.html": "newer",
    "draft.json": JSON.stringify(newer),
  });
  // Without its record, the new copy is not complete.
  await interruptReplacing(join(folder, "items/torn/draft"), { "site/index.html": "newer" });
  await interruptReplacing(join(folder, "items/torn/versions/1"), {});
  const drafts: string[] = [];
  const save = (_: number, body: string) => {
    drafts.push(JSON.parse(body).content.files[0].sha256);
    return { ok: true };
  };
  const { api, calls } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": () => ({ ok: true }),
    "POST /restore/withdrawals": () => ({ ok: true }),
    "PUT /items/whole/draft": save,
    "PUT /items/torn/draft": save,
  });
  await importCommand(api, folder, { json: true });
  expect(drafts.sort()).toEqual([await sha256Hex("newer"), await sha256Hex("torn")].sort());
  expect(calls.filter((call) => call === "POST /restore/records")).toHaveLength(2);
});

it("loses no newer draft of an export that was killed, when the server went back", async () => {
  const folder = await backupOf("sketch");
  await interruptReplacing(join(folder, "items/sketch/draft"), {
    "site/index.html": "newest",
    "draft.json": JSON.stringify(await draftOf("sketch", 6, "newest")),
  });
  const older = await draftOf("sketch", 3, "older");
  const version = await versionOf("sketch", "sketch");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("sketch"),
    "GET /items/sketch": () => ({
      id: "sketch",
      latestVersion: 1,
      draftRevision: 3,
      draftFingerprint: older.fingerprint,
      versions: [listed(version)],
    }),
    "GET /items/sketch/draft": () => older,
    "GET /items/sketch/draft/files/site/index.html": () => "older",
    "GET /items/sketch/sharing": () => ({ sharing: null }),
    "POST /backups": () => ({ ok: true }),
  });
  await exportCommand(api, { out: folder, json: true });
  const names = (await readdir(join(folder, "items/sketch"))).sort();
  expect(names).toEqual(["draft", expect.stringMatching(/^draft\.replaced-\d+$/), "versions"]);
  const kept = join(folder, "items/sketch", names[1] ?? "", "draft.json");
  expect(JSON.parse(await readFile(kept, "utf8")).revision).toBe(6);
});

type Shown = { visibility: Visibility; publicId: string | null };
const aLink: Shown = { visibility: "public", publicId: "abcdefgh12345678" };
const sharingOf = (itemId: string, revision: number, shown = aLink) => ({
  schemaVersion: 1,
  type: "sharing",
  itemId,
  revision,
  ...shown,
});

/** Leaves a version as an export does that is killed before it moves it into its place. */
async function leavePartialVersion(folder: string, id: string, version: number, page: string) {
  const partial = join(folder, `items/${id}/versions/${version}.partial`);
  await mkdir(join(partial, "site"), { recursive: true });
  await writeFile(join(partial, "site/index.html"), page);
  const record = { schemaVersion: 1, type: "version", ...(await versionOf(id, page)), version };
  await writeFile(join(partial, "version.json"), JSON.stringify(record));
  return partial;
}

it("does not share a version that a stopped export has left behind", async () => {
  const folder = await backupOf("shared", "closed", "kept");
  for (const id of ["shared", "closed", "kept"]) {
    await leavePartialVersion(folder, id, 2, "never shared");
    const shown = id === "closed" ? { visibility: "private" as const, publicId: null } : aLink;
    const text = JSON.stringify(sharingOf(id, 1, shown));
    await writeFile(join(folder, `items/${id}/sharing.json`), text);
  }
  const restored: string[] = [];
  const { api } = await serveRoutes({
    // People can see this one already, so its latest version would be shown at once.
    "GET /items/kept": async () => ({
      id: "kept",
      visibility: "public",
      latestVersion: 1,
      versions: [listed(await versionOf("kept", "kept"))],
    }),
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": (_, body) => {
      const { itemId, type, version = "" } = JSON.parse(body);
      restored.push(`${itemId} ${type}${version}`);
      return { ok: true };
    },
    "POST /restore/withdrawals": (_, body) => {
      restored.push(`${JSON.parse(body).itemId} withdrawal`);
      return { ok: true };
    },
    "PUT /items/shared/draft": () => ({}),
    "PUT /items/closed/draft": () => ({}),
  });
  await expect(importCommand(api, folder, { json: true })).rejects.toMatchObject({
    code: "RESTORE_INCOMPLETE",
    details: {
      items: 2,
      unshared: ["shared"],
      failed: [{ id: "kept", message: expect.stringContaining("Make it private first") }],
    },
  });
  const of = (id: string) => restored.filter((name) => name.startsWith(id));
  // The journal may still share the page, so it hears of the withdrawal before the version comes.
  const steps = ["version1", "withdrawal", "version2", "sharing"];
  expect(of("shared")).toEqual(steps.map((name) => `shared ${name}`));
  const closedSteps = ["sharing", "version1", "sharing", "withdrawal", "version2", "sharing"];
  expect(of("closed")).toEqual(closedSteps.map((name) => `closed ${name}`));
  expect(of("kept")).toEqual(["kept version1"]);
});

it("leaves no copy behind that a later import could take for a part of the backup", async () => {
  const folder = await backupOf("tidy");
  const versions = join(folder, "items/tidy/versions");
  await leavePartialVersion(folder, "tidy", 1, "forgotten");
  await leavePartialVersion(folder, "tidy", 2, "forgotten too");
  await mkdir(join(versions, "2.previous"));
  await writeFile(join(versions, "2.previous/version.json"), "{");
  // Both drafts are newer than the one of the server, which went back in time.
  await leavePartialDraft(folder, "tidy", "there");
  const draft = join(folder, "items/tidy/draft/draft.json");
  await writeFile(draft, JSON.stringify(await draftOf("tidy", 5, "tidy")));
  const older = await draftOf("tidy", 3, "older");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("tidy"),
    "GET /items/tidy": async () => ({
      id: "tidy",
      latestVersion: 1,
      draftRevision: 3,
      draftFingerprint: older.fingerprint,
      versions: [listed(await versionOf("tidy", "tidy"))],
    }),
    "GET /items/tidy/sharing": () => ({ sharing: sharingOf("tidy", 1) }),
    "GET /items/tidy/draft": () => older,
    "GET /items/tidy/draft/files/site/index.html": () => "older",
    "POST /backups": () => ({ ok: true }),
  });
  await exportCommand(api, { out: folder, json: true });
  const withoutTime = (names: string[]) => names.map((name) => name.replace(/\d{5,}$/, "")).sort();
  expect(withoutTime(await readdir(versions))).toEqual([
    "1",
    "1.replaced-",
    "2.replaced-",
    "2.replaced-",
  ]);
  expect(await readFile(join(versions, "1/site/index.html"), "utf8")).toBe("tidy");
  const names = await readdir(join(folder, "items/tidy"));
  expect(withoutTime(names)).toEqual([
    "draft",
    "draft.replaced-",
    "draft.replaced-",
    "sharing.json",
    "versions",
  ]);
  const aside = names.filter((name) => name.startsWith("draft.replaced-"));
  const revisions = aside.map(async (name) => {
    const record = await readFile(join(folder, "items/tidy", name, "draft.json"), "utf8");
    return JSON.parse(record).revision;
  });
  expect((await Promise.all(revisions)).sort()).toEqual([5, 6]);
});

it("does not count a copy that it knows is damaged as a backup, now or later", async () => {
  const folder = await backupOf("broken");
  const versions = join(folder, "items/broken/versions");
  await rename(join(versions, "1"), join(versions, "1.partial"));
  await writeFile(join(versions, "1.partial/site/index.html"), "br0ken"); // Of the same size.
  let isWorking = false;
  const version = await versionOf("broken", "broken");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("broken"),
    "GET /items/broken": async () => ({
      id: "broken",
      latestVersion: 1,
      draftRevision: 1,
      draftFingerprint: version.fingerprint,
      versions: [listed(version)],
    }),
    "GET /items/broken/sharing": () => ({ sharing: null }),
    "GET /items/broken/versions/1": () => version,
    "GET /items/broken/versions/1/files/site/index.html": () => (isWorking ? "broken" : undefined),
    "POST /backups": () => ({ ok: true }),
  });
  for (const _ of [1, 2]) {
    await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject({
      code: "BACKUP_INCOMPLETE",
    });
    // It may be the last one, and most of it may be fine.
    expect(await readdir(versions)).toContain("1.previous");
  }
  isWorking = true;
  await exportCommand(api, { out: folder, json: true });
  expect(await readdir(versions)).toEqual(["1"]);
  expect(await readFile(join(versions, "1/site/index.html"), "utf8")).toBe("broken");
});

it("restores the copy that it can read, and a withdrawal of a page never published", async () => {
  const folder = await backupOf("whole", "sketch");
  await leavePartialVersion(folder, "whole", 1, "whole");
  const unreadable = [
    join(folder, "items/whole/versions/1.partial/version.json"),
    join(folder, "items/whole/draft.partial"),
  ];
  await leavePartialDraft(folder, "whole", "there");
  for (const path of unreadable) await chmod(path, 0o000);
  await rm(join(folder, "items/sketch/versions"), { recursive: true });
  const withdrawn = sharingOf("sketch", 1, { visibility: "private", publicId: null });
  await writeFile(join(folder, "items/sketch/sharing.json"), JSON.stringify(withdrawn));
  const { api, calls } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": () => ({ ok: true }),
    "PUT /items/whole/draft": () => ({}),
    "PUT /items/sketch/draft": () => ({}),
  });
  await importCommand(api, folder, { json: true });
  const ofSketch = calls.filter((call) => /sketch.draft|records/.test(call));
  // Once before everything, and once more when there is something that it can apply to.
  const [records, draft] = ["POST /restore/records", "PUT /items/sketch/draft"];
  expect(ofSketch.toSorted()).toEqual([records, records, records, draft]);
  expect(ofSketch.at(-1)).toBe(records);
});

it("copies an item again when its latest version turns into another one with that number", async () => {
  const [first, second] = [await versionOf("reused", "one"), await versionOf("reused", "two")];
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("reused"),
    "GET /items/reused": (attempt) => ({
      id: "reused",
      latestVersion: 1,
      versions: [listed(attempt === 1 ? first : second)],
    }),
    "GET /items/reused/versions/1": () => second,
    "GET /items/reused/versions/1/files/site/index.html": () => "two",
    "GET /items/reused/sharing": () => ({ sharing: sharingOf("reused", 1) }),
    "POST /backups": () => ({ ok: true }),
  });
  const out = await newFolder();
  await exportCommand(api, { out, json: true });
  const page = join(out, "items/reused/versions/1/site/index.html");
  expect(await readFile(page, "utf8")).toBe("two");
});

/** What is left when an export is killed before it moves the draft that it has built into place. */
async function leavePartialDraft(folder: string, id: string, old: "there" | "removed") {
  const draft = join(folder, `items/${id}/draft`);
  await mkdir(`${draft}.partial/site`, { recursive: true });
  await writeFile(`${draft}.partial/site/index.html`, "newest");
  await writeFile(`${draft}.partial/draft.json`, JSON.stringify(await draftOf(id, 6, "newest")));
  if (old === "removed") await rm(draft, { recursive: true });
}

it.each(["there", "removed"] as const)(
  "restores the draft that a killed export had built, with the old one %s",
  async (old) => {
    const folder = await backupOf("sketch", "torn");
    await leavePartialDraft(folder, "sketch", old);
    // With a file that is not what its record says, it does not count more than the one there.
    await leavePartialDraft(folder, "torn", "there");
    await writeFile(join(folder, "items/torn/draft.partial/site/index.html"), "broken");
    await rename(
      join(folder, "items/torn/versions/1"),
      join(folder, "items/torn/versions/1.partial"),
    );
    const drafts: string[] = [];
    const save = (_: number, body: string) => {
      drafts.push(JSON.parse(body).content.files[0].sha256);
      return { ok: true };
    };
    const { api, calls } = await serveRoutes({
      "POST /blobs/missing": () => ({ missing: [] }),
      "POST /restore/records": () => ({ ok: true }),
      "POST /restore/withdrawals": () => ({ ok: true }),
      "PUT /items/sketch/draft": save,
      "PUT /items/torn/draft": save,
    });
    await importCommand(api, folder, { json: true });
    expect(drafts.sort()).toEqual([await sha256Hex("newest"), await sha256Hex("torn")].sort());
    expect(calls.filter((call) => call === "POST /restore/records")).toHaveLength(2);
  },
);

it.each(["there", "removed"] as const)(
  "sets aside what a killed export had built when the server went back, with the old one %s",
  async (old) => {
    const folder = await backupOf("sketch");
    await leavePartialDraft(folder, "sketch", old);
    const version = await versionOf("sketch", "sketch");
    await mkdir(join(folder, "items/sketch/versions/2.partial")); // Has nothing yet.
    const older = await draftOf("sketch", 3, "older");
    const { api } = await serveRoutes({
      "GET /deletions": () => ({ deletions: [] }),
      "GET /items": () => list("sketch"),
      "GET /items/sketch": () => ({
        id: "sketch",
        latestVersion: 1,
        draftRevision: 3,
        draftFingerprint: older.fingerprint,
        versions: [listed(version)],
      }),
      "GET /items/sketch/draft": () => older,
      "GET /items/sketch/draft/files/site/index.html": () => "older",
      "GET /items/sketch/sharing": () => ({ sharing: null }),
      "POST /backups": () => ({ ok: true }),
    });
    await exportCommand(api, { out: folder, json: true });
    const names = (await readdir(join(folder, "items/sketch"))).sort();
    expect(names).toEqual(["draft", expect.stringMatching(/^draft\.replaced-\d+$/), "versions"]);
    const kept = join(folder, "items/sketch", names[1] ?? "", "draft.json");
    expect(JSON.parse(await readFile(kept, "utf8")).revision).toBe(6);
  },
);

it("does not call a list complete that lacks the latest version", async () => {
  const first = await versionOf("quick", "quick");
  const second = { ...first, version: 2 };
  // Before this version, the server read the item and its versions one after the other.
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("quick"),
    "GET /items/quick": (attempt) => ({
      id: "quick",
      latestVersion: 2,
      versions: attempt === 1 ? [listed(first)] : [listed(second), listed(first)],
    }),
    "GET /items/quick/sharing": () => ({ sharing: null }),
    "GET /items/quick/versions/1": () => first,
    "GET /items/quick/versions/2": () => second,
    "GET /items/quick/versions/1/files/site/index.html": () => "quick",
    "GET /items/quick/versions/2/files/site/index.html": () => "quick",
    "POST /backups": () => ({ ok: true }),
  });
  const out = await newFolder();
  await exportCommand(api, { out, json: true });
  expect((await readdir(join(out, "items/quick/versions"))).sort()).toEqual(["1", "2"]);
});

it("does not take a damaged backup file for one that is not there", async () => {
  const folder = await backupOf("one");
  await writeFile(join(folder, "deletions.json"), "[{");
  const { api, calls } = await serveRoutes({ "GET /deletions": () => ({ deletions: [] }) });
  const damaged = { code: "INVALID_INPUT", message: expect.stringContaining("deletions.json") };
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject(damaged);
  await expect(importCommand(api, folder, { json: true })).rejects.toMatchObject(damaged);
  expect(await readFile(join(folder, "deletions.json"), "utf8")).toBe("[{");
  expect(calls).not.toContain("POST /backups");
});

const decision = (itemId: string, revision: number, more = {}) => ({
  schemaVersion: 1,
  type: "sharing",
  itemId,
  revision,
  visibility: "public",
  publicId: itemId,
  ...more,
});

it("keeps no sharing or draft of content that the server replaced", async () => {
  const folder = await backupOf("reused");
  const item = join(folder, "items/reused");
  await writeFile(join(item, "sharing.json"), JSON.stringify(decision("reused", 1)));
  const replacement = await versionOf("reused", "another");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("reused"),
    "GET /items/reused": () => ({
      id: "reused",
      latestVersion: 1,
      draftRevision: 0,
      versions: [listed(replacement)],
    }),
    "GET /items/reused/sharing": () => ({ sharing: null }),
    // The backup stops here, so what it leaves behind has to be safe already.
    "GET /items/reused/versions/1": () => new Answer(500, failure("INTERNAL")),
  });
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject({
    code: "BACKUP_INCOMPLETE",
  });
  const names = (await readdir(item)).map((name) => name.replace(/\d{5,}$/, "")).sort();
  expect(names).toEqual(["draft.replaced-", "sharing.json.replaced-", "versions"]);
});

it("copies an item again when a version is published and shared in between", async () => {
  const version = await versionOf("quick", "quick");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("quick"),
    "GET /items/quick": (attempt) => ({
      id: "quick",
      latestVersion: attempt === 1 ? 0 : 1,
      draftRevision: 0,
      versions: attempt === 1 ? [] : [listed(version)],
    }),
    "GET /items/quick/sharing": () => ({ sharing: decision("quick", 1, { latestVersion: 1 }) }),
    "GET /items/quick/versions/1": () => version,
    "GET /items/quick/versions/1/files/site/index.html": () => "quick",
    "POST /backups": () => ({ ok: true }),
  });
  const out = await newFolder();
  await exportCommand(api, { out, json: true });
  expect((await readdir(join(out, "items/quick"))).sort()).toEqual(["sharing.json", "versions"]);
});

it("goes on when the server fails for one item only, and stops when it is closed", async () => {
  // Between attempts the client waits up to seconds. Timers of `fetch` pass more arguments.
  const { setTimeout: original } = globalThis;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    ms: number,
    ...rest: []
  ) => original(run, rest.length === 0 ? 1 : ms, ...rest)) as typeof setTimeout);
  const item = (id: string) => ({ id, latestVersion: 0, draftRevision: 0, versions: [] });
  const closed = () => new Answer(503, failure("UNAVAILABLE"));
  const routes = {
    "GET /items": () => list("bad", "good"),
    "GET /items/bad": closed,
    "GET /items/good": () => item("good"),
    "GET /items/good/sharing": () => ({ sharing: null }),
  };
  const one = await serveRoutes({ ...routes, "GET /deletions": () => ({ deletions: [] }) });
  const out = await newFolder();
  await expect(exportCommand(one.api, { out, json: true })).rejects.toMatchObject({
    code: "BACKUP_INCOMPLETE",
    details: { items: 1, failed: [{ id: "bad" }] },
  });
  // Maintenance starts after the first request.
  const all = await serveRoutes({
    ...routes,
    "GET /deletions": (attempt) => (attempt === 1 ? { deletions: [] } : closed()),
  });
  await expect(exportCommand(all.api, { out, json: true })).rejects.toMatchObject({
    code: "UNAVAILABLE",
  });
});

it("restores nothing of an item whose folder it cannot read, or that is another item's", async () => {
  const folder = await backupOf("locked", "moved", "fine");
  for (const id of ["locked", "moved", "fine"]) {
    const about = decision(id === "moved" ? "fine" : id, 1);
    await writeFile(join(folder, `items/${id}/sharing.json`), JSON.stringify(about));
  }
  const versions = join(folder, "items/locked/versions");
  await chmod(versions, 0o000);
  cleanups.push(() => void chmod(versions, 0o700));
  const restored: string[] = [];
  const { api } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": (_, body) => {
      const { itemId, type } = JSON.parse(body);
      restored.push(`${itemId} ${type}`);
      return { ok: true };
    },
    "PUT /items/fine/draft": () => ({ ok: true }),
  });
  await expect(importCommand(api, folder, { json: true })).rejects.toMatchObject({
    code: "RESTORE_INCOMPLETE",
  });
  expect(restored.sort()).toEqual(["fine sharing", "fine version", "moved version"]);
});

it("makes a copy again that lacks a file, and reads all of them when asked to", async () => {
  const folder = await backupOf("holed");
  const page = join(folder, "items/holed/versions/1/site/index.html");
  const version = await versionOf("holed", "holed");
  const draft = await draftOf("holed", 1, "holed");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("holed"),
    "GET /items/holed": () => ({
      id: "holed",
      draftRevision: 1,
      draftFingerprint: draft.fingerprint,
      versions: [listed(version)],
    }),
    "GET /items/holed/sharing": () => ({ sharing: null }),
    "GET /items/holed/versions/1": () => version,
    "GET /items/holed/versions/1/files/site/index.html": () => "holed",
    "POST /backups": () => ({ ok: true }),
  });
  await rm(page);
  await exportCommand(api, { out: folder, json: true });
  expect(await readFile(page, "utf8")).toBe("holed");
  await writeFile(page, "h0led");
  await exportCommand(api, { out: folder, json: true });
  expect(await readFile(page, "utf8")).toBe("h0led");
  await exportCommand(api, { out: folder, json: true, verify: true });
  expect(await readFile(page, "utf8")).toBe("holed");
});

it("makes a copy again whose list of files is damaged, and trusts no such list of the server", async () => {
  const folder = await backupOf("listed");
  const item = join(folder, "items/listed");
  const [version, draft] = [
    await versionOf("listed", "listed"),
    await draftOf("listed", 1, "listed"),
  ];
  const served = { version: version as object };
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("listed"),
    "GET /items/listed": () => ({
      id: "listed",
      draftRevision: 1,
      draftFingerprint: draft.fingerprint,
      versions: [listed(version)],
    }),
    "GET /items/listed/sharing": () => ({ sharing: decision("listed", 1) }),
    "GET /items/listed/versions/1": () => served.version,
    "GET /items/listed/versions/1/files/site/index.html": () => "listed",
    "GET /items/listed/draft": () => draft,
    "GET /items/listed/draft/files/site/index.html": () => "listed",
    "POST /backups": () => ({ ok: true }),
  });
  const path = (name: string) => join(item, name);
  const damage = async () => {
    await writeFile(path("versions/1/version.json"), JSON.stringify({ ...version, files: [] }));
    await writeFile(path("draft/draft.json"), JSON.stringify({ ...draft, files: [] }));
    await writeFile(path("sharing.json"), "{");
  };
  await damage();
  await exportCommand(api, { out: folder, json: true });
  for (const name of ["versions/1/version.json", "draft/draft.json"]) {
    expect(JSON.parse(await readFile(path(name), "utf8")).files).toHaveLength(1);
  }
  expect(JSON.parse(await readFile(path("sharing.json"), "utf8")).revision).toBe(1);

  await damage();
  served.version = { ...version, files: [] };
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject({
    code: "BACKUP_INCOMPLETE",
  });
});

it.each([0, 10])("does not trust a complete answer with %i characters of JSON", async (length) => {
  let attempts = 0;
  const api = await serve((_request, response) => {
    attempts++;
    const page = JSON.stringify({ items: [], nextCursor: null });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(attempts === 1 ? page.slice(0, length) : page);
  });
  expect(await api.listItems({})).toEqual({ items: [], nextCursor: null });
  expect(attempts).toBe(2);
});

it("leaves the saved draft alone when the server does not say what its own is", async () => {
  const folder = await backupOf("kept");
  const before = await readdir(join(folder, "items/kept"));
  const { api, calls } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("kept"),
    "GET /items/kept": () => ({
      id: "kept",
      latestVersion: 0,
      draftRevision: 1,
      draftFingerprint: null,
      versions: [],
    }),
  });
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject({
    code: "BACKUP_INCOMPLETE",
    details: { failed: [{ id: "kept", message: expect.stringContaining("Update the server") }] },
  });
  expect(calls).not.toContain("GET /items/kept/sharing");
  expect(await readdir(join(folder, "items/kept"))).toEqual(before);
});

it("lets only one export at a time write to a folder", async () => {
  const folder = await backupOf("kept");
  let second: Promise<unknown> | undefined;
  const routes = {
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": async () => {
      second ??= exportCommand(api, { out: folder, json: true }).catch((error) => error);
      await second;
      return { items: [], nextCursor: null };
    },
    "POST /backups": () => ({ ok: true }),
  };
  const { api } = await serveRoutes(routes);
  await exportCommand(api, { out: folder, json: true });
  expect(await second).toMatchObject({ code: "UNAVAILABLE" });
  // Nothing is left behind, so the next one can start.
  await exportCommand(api, { out: folder, json: true });
  expect((await readdir(folder)).filter((name) => name.startsWith("."))).toEqual([]);
});

it("does not let an export change a backup while it is being restored", async () => {
  const folder = await backupOf("kept");
  let second: unknown;
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list(),
    "POST /backups": () => ({ ok: true }),
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": async () => {
      second = await exportCommand(api, { out: folder, json: true }).catch((error) => error);
      return { ok: true };
    },
    "PUT /items/kept/draft": () => ({}),
  });
  await importCommand(api, folder, { json: true });
  expect(second).toMatchObject({ code: "UNAVAILABLE" });
  expect((await readdir(folder)).sort()).toEqual(["backup.json", "deletions.json", "items"]);
});

it("restores a backup that it cannot write to", async () => {
  const folder = await backupOf("kept");
  await chmod(folder, 0o500);
  const { api, calls } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": () => ({ ok: true }),
    "PUT /items/kept/draft": () => ({}),
  });
  await importCommand(api, folder, { json: true });
  expect(calls).toContain("PUT /items/kept/draft");

  // Without a lock of its own, it still respects the one of an export on another computer.
  await chmod(folder, 0o700);
  const lock = ".in-use-1-elsewhere-00000000-0000-4000-8000-000000000000";
  await writeFile(join(folder, lock), "");
  await chmod(folder, 0o500);
  const refused = importCommand(api, folder, { json: true });
  await expect(refused).rejects.toMatchObject({ code: "UNAVAILABLE" });
});

it("goes on after an export that was killed, but not next to one on another computer", async () => {
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => ({ items: [], nextCursor: null }),
    "POST /backups": () => ({ ok: true }),
  });
  const folder = join(await newFolder(), "backup");
  await mkdir(folder);
  const id = "00000000-0000-4000-8000-000000000000";
  const { pid } = spawnSync(process.execPath, ["--version"]); // It has ended by now.
  await writeFile(join(folder, `.in-use-${pid}-${encodeURIComponent(hostname())}-${id}`), "");
  await exportCommand(api, { out: folder, json: true });
  expect((await readdir(folder)).sort()).toEqual(["backup.json", "deletions.json"]);

  const elsewhere = join(folder, `.in-use-${pid}-elsewhere-${id}`);
  await writeFile(elsewhere, "");
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject({
    code: "UNAVAILABLE",
    message: expect.stringContaining("elsewhere"),
  });
  const longAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
  await utimes(elsewhere, longAgo, longAgo);
  await exportCommand(api, { out: folder, json: true });
  expect((await readdir(folder)).sort()).toEqual(["backup.json", "deletions.json"]);
});

it("leaves a backup alone when the server is too old to compare it with", async () => {
  const folder = await backupOf("kept");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("kept"),
    "GET /items/kept": () => ({
      id: "kept",
      latestVersion: 1,
      draftRevision: 1,
      versions: [{ version: 1, publishedAt: time }],
    }),
  });
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject({
    code: "BACKUP_INCOMPLETE",
  });
  expect((await readdir(join(folder, "items/kept"))).sort()).toEqual(["draft", "versions"]);
  expect(await readdir(join(folder, "items/kept/versions"))).toEqual(["1"]);
});

it("replaces no draft by one that the server went back to in the meantime", async () => {
  const folder = await backupOf("moving");
  const newer = await draftOf("moving", 2, "newer");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("moving"),
    "GET /items/moving": async () => ({
      id: "moving",
      draftRevision: 2,
      draftFingerprint: newer.fingerprint,
      versions: [listed(await versionOf("moving", "moving"))],
    }),
    "GET /items/moving/sharing": () => ({ sharing: null }),
    "GET /items/moving/draft": () => draftOf("moving", 1, "older"),
    "GET /items/moving/draft/files/site/index.html": () => "older",
  });
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject({
    code: "BACKUP_INCOMPLETE",
  });
  const page = await readFile(join(folder, "items/moving/draft/site/index.html"), "utf8");
  expect(page).toBe("moving");
});

it("backs up an item whose sharing names a version that the server has lost", async () => {
  const version = await versionOf("lost", "lost");
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("lost"),
    "GET /items/lost": () => ({
      id: "lost",
      latestVersion: 1,
      draftRevision: 0,
      versions: [listed(version)],
    }),
    "GET /items/lost/sharing": () => ({ sharing: decision("lost", 1, { latestVersion: 2 }) }),
    "GET /items/lost/versions/1": () => version,
    "GET /items/lost/versions/1/files/site/index.html": () => "lost",
    "POST /backups": () => ({ ok: true }),
  });
  await exportCommand(api, { out: await newFolder(), json: true });
});

it("restores no draft that belongs to another item or was changed", async () => {
  const folder = await backupOf("one", "two");
  const draft = (id: string) => join(folder, `items/${id}/draft/draft.json`);
  await writeFile(draft("one"), JSON.stringify(await draftOf("two", 1, "two")));
  const changed = { ...(await draftOf("two", 1, "two")), title: "changed" };
  await writeFile(draft("two"), JSON.stringify(changed));
  const { api, calls } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": () => ({ ok: true }),
  });
  await expect(importCommand(api, folder, { json: true })).rejects.toMatchObject({
    code: "RESTORE_INCOMPLETE",
    details: {
      failed: expect.toSatisfy((failed: { id: string }[]) => {
        const ids = failed.map(({ id }) => id).sort(); // Two at a time, so either may be first.
        return ids.join() === "one,two";
      }),
    },
  });
  expect(calls.filter((call) => call.startsWith("PUT"))).toEqual([]);
});

it("repeats a request to share only if it makes the page private", async () => {
  const { api, calls } = await serveRoutes({
    "PUT /items/a/sharing": () => new Answer(503, failure("UNAVAILABLE")),
  });
  await expect(api.share("a", "public", 1)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(calls).toHaveLength(1);
  await expect(api.share("a", "private")).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(calls).toHaveLength(4);
});

/** Adds a version to a backup, as an export that had time to finish it. */
async function addVersion(folder: string, id: string, version: number, page: string) {
  const partial = await leavePartialVersion(folder, id, version, page);
  await rename(partial, partial.replace(".partial", ""));
}
const saveSharing = (folder: string, record: ReturnType<typeof sharingOf>) =>
  writeFile(join(folder, `items/${record.itemId}/sharing.json`), JSON.stringify(record));
const closed: Shown = { visibility: "private", publicId: null };

/** Imports a backup into an installation that has these items, and tells what it was asked to do. */
async function importInto(
  folder: string,
  items: Record<string, Route>,
  answers: Record<string, Answer> = {},
) {
  const asked: string[] = [];
  const routes = Object.entries(items).map(([id, item]) => [`GET /items/${id}`, item]);
  const { api } = await serveRoutes({
    ...Object.fromEntries(routes),
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": (_, body) => {
      const { type, version, revision, visibility } = JSON.parse(body);
      const name = type === "version" ? `v${version}` : `${visibility} ${revision}`;
      asked.push(name);
      return answers[name] ?? { ok: true };
    },
    "POST /restore/withdrawals": () => {
      asked.push("withdrawal");
      return { ok: true };
    },
    ...Object.fromEntries(Object.keys(items).map((id) => [`PUT /items/${id}/draft`, () => ({})])),
  });
  const result = await importCommand(api, folder, { json: true }).catch((error) => error);
  const output = vi.mocked(process.stdout.write).mock.calls.at(-1)?.[0];
  return { asked, result: result ?? JSON.parse(String(output)) };
}

it.each<[string, ReturnType<typeof sharingOf> | null, string[], boolean]>([
  // The backup of an export that was stopped before it got to the decision about version 2.
  ["nothing", null, ["v1"], false],
  [
    "one for fewer people",
    sharingOf("a", 1, { ...aLink, visibility: "link" }),
    ["v1", "link 1"],
    false,
  ],
  ["the same", sharingOf("a", 1), ["v1", "v2", "public 1"], true],
])(
  "adds to a shared page only what its readers may see, by a decision that is %s",
  async (...given) => {
    const [, sharing, expected, isRestored] = given;
    const folder = await backupOf("a");
    await addVersion(folder, "a", 2, "second");
    if (sharing) await saveSharing(folder, sharing);
    const versions = [listed(await versionOf("a", "a"))];
    const { asked, result } = await importInto(folder, {
      a: () => ({ id: "a", visibility: "public", latestVersion: 1, versions }),
    });
    expect(asked).toEqual(expected);
    const message = expect.stringContaining("Make it private first");
    if (isRestored) expect(result).toMatchObject({ ok: true });
    else expect(result.details.failed).toEqual([{ id: "a", message }]);
  },
);

it("makes a page private before it adds what came after that", async () => {
  const folder = await backupOf("a");
  await addVersion(folder, "a", 2, "second");
  await saveSharing(folder, sharingOf("a", 2, closed));
  const versions = [listed(await versionOf("a", "a"))];
  let isShared = true;
  const { asked, result } = await importInto(folder, {
    a: () => {
      const visibility = isShared ? "public" : "private";
      isShared = false;
      return { id: "a", visibility, latestVersion: 1, versions };
    },
  });
  expect(asked).toEqual(["v1", "private 2", "v2", "private 2"]);
  expect(result).toMatchObject({ ok: true });
});

it("does not share a page with versions that the backup does not know", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 1));
  const first = listed(await versionOf("a", "a"));
  const page = { id: "a", latestVersion: 2, versions: [first, { ...first, version: 2 }] };
  const { asked, result } = await importInto(folder, { a: () => page });
  // Otherwise a rebuild could apply the same decision from the journal.
  expect(asked).toEqual(["v1", "private 1"]);
  expect(result).toMatchObject({ ok: true, unshared: ["a"] });
});

it("does not ask to share again what everyone can see already", async () => {
  const folder = await backupOf("a");
  await leavePartialVersion(folder, "a", 2, "second");
  await saveSharing(folder, sharingOf("a", 1));
  const second = { ...(await versionOf("a", "second")), version: 2 };
  const versions = [listed(second), listed(await versionOf("a", "a"))];
  const { asked, result } = await importInto(folder, {
    a: () => ({ id: "a", visibility: "public", latestVersion: 2, versions }),
  });
  expect(asked).toEqual(["v1", "v2", "public 1"]);
  expect(result).not.toHaveProperty("unshared");
});

it("does not call an item restored of which there was nothing to restore", async () => {
  const folder = await backupOf("lost", "empty");
  await rm(join(folder, "items/lost/draft/draft.json"));
  await rm(join(folder, "items/lost/versions"), { recursive: true });
  await rm(join(folder, "items/empty"), { recursive: true });
  await mkdir(join(folder, "items/empty/versions/1.partial/site"), { recursive: true });
  const { result } = await importInto(folder, {});
  expect(result).toMatchObject({ code: "RESTORE_INCOMPLETE", details: { items: 0 } });
  expect(result.details.failed.map(({ message }: { message: string }) => message).sort()).toEqual([
    "The backup has neither a version nor a draft of it",
    "draft/draft.json is missing",
  ]);
});

/** Serves one item with this version and draft. Files that are not named cannot be downloaded. */
async function serveItem(
  {
    version,
    draft,
    sharing = null,
  }: Partial<Record<"version" | "draft" | "sharing", object | null>>,
  files: Record<string, string>,
  detail = version,
) {
  const latest = version as VersionDetail | undefined;
  const { revision = 0, fingerprint = null } = (draft ?? {}) as Partial<DraftDetail>;
  const downloads = Object.entries(files).map(([path, page]) => [
    `GET /items/a/${path}/files/site/index.html`,
    () => page,
  ]);
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("a"),
    "GET /items/a": () => ({
      id: "a",
      latestVersion: latest?.version ?? 0,
      draftRevision: revision,
      draftFingerprint: fingerprint,
      versions: latest ? [listed(latest)] : [],
    }),
    "GET /items/a/sharing": () => ({ sharing }),
    [`GET /items/a/versions/${latest?.version}`]: () => detail,
    "GET /items/a/draft": () => draft,
    ...Object.fromEntries(downloads),
    "POST /backups": () => ({ ok: true }),
  });
  return (out: string, verify = false) => exportCommand(api, { out, json: true, verify });
}
const incomplete = { code: "BACKUP_INCOMPLETE" };

it("records a withdrawal before the versions that came after it", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 1));
  const version = { ...(await versionOf("a", "second")), version: 2 };
  const runExport = await serveItem({ version, sharing: sharingOf("a", 2, closed) }, {});
  await expect(runExport(folder)).rejects.toMatchObject(incomplete);
  const saved = await readFile(join(folder, "items/a/sharing.json"), "utf8");
  expect(JSON.parse(saved)).toMatchObject({ revision: 2, visibility: "private" });
});

it("does not trust the size of a copy that was found to be damaged", async () => {
  const folder = await backupOf("a");
  const versions = join(folder, "items/a/versions");
  await writeFile(join(versions, "1/site/index.html"), "b"); // Of the same size.
  const parts = { version: await versionOf("a", "a"), draft: await draftOf("a", 1, "a") };
  const broken = await serveItem(parts, {});
  await expect(broken(folder, true)).rejects.toMatchObject(incomplete);
  await expect(broken(folder)).rejects.toMatchObject(incomplete);
  expect(await readFile(join(versions, "1.previous/site/index.html"), "utf8")).toBe("b");
  await (await serveItem(parts, { "versions/1": "a" }))(folder);
  expect(await readdir(versions)).toEqual(["1"]);
});

it.each([["partial"], ["previous"], ["partial", "previous"]])(
  "keeps what there is of the current draft until it has all of it: %s %s",
  async (...places) => {
    const folder = await backupOf("a");
    const draft = await draftOf("a", 2, "newer");
    for (const place of places) {
      const copy = join(folder, `items/a/draft.${place}`);
      await mkdir(join(copy, "site"), { recursive: true });
      await writeFile(join(copy, "draft.json"), JSON.stringify(draft));
      await writeFile(join(copy, "site/rest.html"), place);
    }
    const parts = { version: await versionOf("a", "a"), draft };
    const names = async () => (await readdir(join(folder, "items/a"))).sort();
    for (const _ of [1, 2]) {
      await expect((await serveItem(parts, {}))(folder)).rejects.toMatchObject(incomplete);
      const kept = (await names()).filter((name) => /^draft\.(previous|replaced)/.test(name));
      expect(kept).toHaveLength(places.length);
      expect(await readFile(join(folder, "items/a/draft/site/index.html"), "utf8")).toBe("a");
    }
    await (await serveItem(parts, { draft: "newer" }))(folder);
    expect(await readFile(join(folder, "items/a/draft/site/index.html"), "utf8")).toBe("newer");
    expect(await names()).not.toContain("draft.previous");
  },
);

it("puts a whole draft back into its place, and what is damaged out of it", async () => {
  const folder = await backupOf("a");
  const item = join(folder, "items/a");
  const draft = await draftOf("a", 2, "newer");
  await rename(join(item, "draft"), join(item, "draft.previous"));
  await mkdir(join(item, "draft/site"), { recursive: true });
  await writeFile(join(item, "draft/draft.json"), JSON.stringify(draft));
  await writeFile(join(item, "draft/site/index.html"), "n");
  const runExport = await serveItem({ version: await versionOf("a", "a"), draft }, {});
  await expect(runExport(folder)).rejects.toMatchObject(incomplete);
  expect(await readFile(join(item, "draft/site/index.html"), "utf8")).toBe("a");
  expect(await readFile(join(item, "draft.previous/site/index.html"), "utf8")).toBe("n");
});

it.each([{ itemId: "b" }, { version: 2 }, { publishedAt: "2026-02-02T03:04:05.000Z" }])(
  "does not save a version that is not the one of the list: %o",
  async (other) => {
    const version = await versionOf("a", "a");
    const parts = { version };
    const runExport = await serveItem(parts, { "versions/1": "a" }, { ...version, ...other });
    const out = await newFolder();
    await expect(runExport(out)).rejects.toMatchObject(incomplete);
    expect(await orEmpty(readdir(join(out, "items/a/versions")))).toEqual([]);
  },
);
const orEmpty = (names: Promise<string[]>) => names.catch(() => []);

it("goes on where the first export of a folder was killed while it was marking it", async () => {
  const out = await newFolder();
  await writeFile(join(out, "backup.json.partial"), "{");
  await (await serveItem({}, {}))(out);
  expect((await readdir(out)).sort()).toEqual(["backup.json", "deletions.json"]);
  await rm(join(out, "backup.json"));
  await writeFile(join(out, "backup.json.partial"), "{");
  await expect((await serveItem({}, {}))(out)).rejects.toMatchObject({ code: "INVALID_INPUT" });
});

it("understands an outage that somebody else reports as JSON", async () => {
  let attempts = 0;
  const api = await serve((_request, response) => {
    attempts++;
    response.writeHead(503, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "temporary outage" }));
  });
  await expect(api.listItems({})).rejects.toMatchObject({
    code: "UNAVAILABLE",
    message: expect.stringContaining("503"),
  });
  expect(attempts).toBe(3);
});

it("keeps what is behind a server that it cannot reach", async () => {
  const api = connect({ url: "http://localhost:1", token: "ks_test" });
  const error = await api.share("a", "public", 1).catch((error) => error);
  expect(error).toMatchObject({ code: "UNAVAILABLE", cause: { _tag: "HttpClientError" } });
});

it("records a withdrawal before anything can stop the versions that it is about", async () => {
  const folder = await backupOf("a");
  await addVersion(folder, "a", 2, "second");
  await writeFile(join(folder, "items/a/versions/2/version.json"), "{");
  await saveSharing(folder, sharingOf("a", 2, closed));
  const { asked, result } = await importInto(folder, {});
  // An older backup must not share what is there by then.
  expect(asked).toEqual(["private 2", "v1", "private 2"]);
  expect(result).toMatchObject({ code: "RESTORE_INCOMPLETE" });
});

it("lets only one import at a time add to an installation", async () => {
  const [first, second] = [await backupOf("a"), await backupOf("a")];
  let other: unknown;
  const { api } = await serveRoutes({
    "GET /items/a": async () => {
      other ??= await importCommand(api, second, { json: true }).catch((error) => error);
      return undefined;
    },
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": () => ({ ok: true }),
    "PUT /items/a/draft": () => ({}),
  });
  await importCommand(api, first, { json: true });
  expect(other).toMatchObject({ code: "UNAVAILABLE" });
  await importCommand(api, second, { json: true });
});

it("keeps what is left of a newer draft when the server has yet another one", async () => {
  const folder = await backupOf("a");
  const copy = join(folder, "items/a/draft.previous");
  await mkdir(join(copy, "site"), { recursive: true });
  await writeFile(join(copy, "draft.json"), JSON.stringify(await draftOf("a", 2, "newer")));
  await writeFile(join(copy, "site/rest.html"), "the only copy");
  const parts = { version: await versionOf("a", "a"), draft: await draftOf("a", 3, "newest") };
  await expect((await serveItem(parts, {}))(folder)).rejects.toMatchObject(incomplete);
  expect(await readFile(join(copy, "site/rest.html"), "utf8")).toBe("the only copy");
  await (await serveItem(parts, { draft: "newest" }))(folder);
  expect(await readdir(join(folder, "items/a"))).not.toContain("draft.previous");
});

it("does not call a backup empty whose first version is another one", async () => {
  const folder = await backupOf("a");
  await rm(join(folder, "items/a/draft"), { recursive: true });
  const { api } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [] }),
    "POST /restore/records": () => new Answer(409, failure("VERSION_CONFLICT")),
  });
  await importCommand(api, folder, { json: true });
  const output = vi.mocked(process.stdout.write).mock.calls.at(-1)?.[0];
  expect(JSON.parse(String(output))).toMatchObject({ ok: true, conflicts: ["a v1"] });
});

it("does not finish an export whose folder was taken over", async () => {
  const out = await newFolder();
  const { api, calls } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": async () => {
      for (const name of await readdir(out)) {
        if (name.startsWith(".in-use-")) await rm(join(out, name));
      }
      return list();
    },
    "POST /backups": () => ({ ok: true }),
  });
  const exporting = exportCommand(api, { out, json: true });
  await expect(exporting).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(calls).not.toContain("POST /backups");
  const marker = JSON.parse(await readFile(join(out, "backup.json"), "utf8"));
  expect(marker.completedAt).toBeNull();
});

it("uploads a file from another place with the same content if its own is lost", async () => {
  const folder = await newFolder();
  await writeFile(join(folder, "a.html"), "same");
  await writeFile(join(folder, "b.html"), "changed");
  const sha256 = await sha256Hex("same");
  const uploaded: string[] = [];
  const { api } = await serveRoutes({
    "POST /blobs/missing": () => ({ missing: [sha256] }),
    [`PUT /blobs/${sha256}`]: (_, body) => {
      uploaded.push(body);
      return new Answer(201, { ok: true });
    },
  });
  const files = ["a.html", "b.html", "gone.html"].map((path) => ({
    path,
    sha256,
    absolutePath: join(folder, path),
  }));
  await api.call(uploadMissing(files));
  expect(uploaded).toEqual(["same"]);
  await expect(api.call(uploadMissing(files.slice(1)))).rejects.toThrow();
});

it("saves no sharing that is about another item", async () => {
  const parts = { version: await versionOf("a", "a"), sharing: sharingOf("b", 1) };
  const out = await newFolder();
  const runExport = await serveItem(parts, { "versions/1": "a" });
  await expect(runExport(out)).rejects.toMatchObject(incomplete);
  expect(await orEmpty(readdir(join(out, "items/a")))).not.toContain("sharing.json");
});

it("asks again after an outage that looks like an answer of KeepStuff", async () => {
  let attempts = 0;
  const api = await serve((_request, response) => {
    attempts++;
    response.writeHead(503, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { code: "bad_gateway", message: "temporary" } }));
  });
  await expect(api.listItems({})).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(attempts).toBe(3);
});

it("repeats nothing of what it was sent or sends when a request fails", async () => {
  const api = connect({ url: "http://localhost:1", token: "ks_test\nks_secret" });
  const refused = await api.listItems({}).catch((error) => error);
  expect(refused).toMatchObject({ code: "UNAVAILABLE" });
  expect(refused.message).not.toContain("ks_");
  const broken = await serve((_request, response) => response.end("ks_secret"));
  const error = await broken.listItems({}).catch((error) => error);
  expect(error).toMatchObject({ code: "UNAVAILABLE" });
  expect(error.message).not.toContain("ks_");
});

it("shares a page only with those of the backup when a damaged version stops it", async () => {
  const folder = await backupOf("a");
  await addVersion(folder, "a", 2, "second");
  await addVersion(folder, "a", 3, "third");
  await writeFile(join(folder, "items/a/versions/3/version.json"), "{");
  await saveSharing(folder, sharingOf("a", 2, { ...aLink, visibility: "link" }));
  const restored = [
    listed({ ...(await versionOf("a", "second")), version: 2 }),
    listed(await versionOf("a", "a")),
  ];
  const { asked, result } = await importInto(folder, {
    a: (attempt) => (attempt === 1 ? undefined : { id: "a", versions: restored }),
  });
  // Otherwise a rebuild could apply an older decision that was for everyone.
  expect(asked).toEqual(["v1", "v2", "link 2"]);
  expect(result).toMatchObject({ code: "RESTORE_INCOMPLETE" });
});

it("shares nothing that a damaged version stopped if there is more than the backup agreed to", async () => {
  const folder = await backupOf("a");
  await leavePartialVersion(folder, "a", 2, "left over");
  await addVersion(folder, "a", 3, "third");
  await writeFile(join(folder, "items/a/versions/3/version.json"), "{");
  await saveSharing(folder, sharingOf("a", 1));
  expect((await importInto(folder, {})).asked).toEqual(["v1", "withdrawal", "v2"]);
});

it("notices a version between those of the backup that it does not know", async () => {
  const folder = await backupOf("a");
  await addVersion(folder, "a", 3, "third");
  await saveSharing(folder, sharingOf("a", 1));
  const other = { ...(await versionOf("a", "other")), version: 2 };
  const { asked, result } = await importInto(folder, {
    a: () => ({ id: "a", latestVersion: 3, versions: [listed(other)] }),
  });
  expect(asked).toEqual(["v1", "v3", "private 1"]);
  expect(result).toMatchObject({ unshared: ["a"] });
});

it("adds no version between those of a shared page without a decision about it", async () => {
  const folder = await backupOf("a");
  const third = { ...(await versionOf("a", "third")), version: 3 };
  const { asked, result } = await importInto(folder, {
    a: () => ({ id: "a", visibility: "public", latestVersion: 3, versions: [listed(third)] }),
  });
  expect(asked).toEqual([]);
  expect(result.details.failed[0].message).toContain("Make it private first");
});

it("does not call a page unshared whose link still works", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 1));
  const second = { ...(await versionOf("a", "second")), version: 2 };
  const versions = [listed(second), listed(await versionOf("a", "a"))];
  const { asked, result } = await importInto(folder, {
    a: () => ({ id: "a", visibility: "link", latestVersion: 2, versions }),
  });
  expect(asked).toEqual(["v1"]);
  expect(result).not.toHaveProperty("unshared");
});

it("imports nothing if it cannot keep out a second import", async () => {
  const home = join(await newFolder(), "file");
  await writeFile(home, "");
  vi.stubEnv("XDG_CONFIG_HOME", home);
  const { asked, result } = await importInto(await backupOf("a"), {});
  expect(asked).toEqual([]);
  expect(result).toBeInstanceOf(Error);
});

it("keeps files of a stopped download that the server does not have any more", async () => {
  const folder = await backupOf("a");
  const versions = join(folder, "items/a/versions");
  await mkdir(join(versions, "2.partial/site"), { recursive: true });
  await writeFile(join(versions, "2.partial/site/index.html"), "the only copy");
  await mkdir(join(versions, "3.partial"));
  const parts = { version: await versionOf("a", "a"), draft: await draftOf("a", 1, "a") };
  await (await serveItem(parts, {}))(folder);
  const names = (await readdir(versions)).sort();
  expect(names).toEqual(["1", expect.stringMatching(/^2\.replaced-\d+$/)]);
  const kept = await readFile(join(versions, names[1] ?? "", "site/index.html"), "utf8");
  expect(kept).toBe("the only copy");
});

it("moves nothing into a folder that another export has taken over", async () => {
  const out = await newFolder();
  const version = await versionOf("a", "a");
  const page = { id: "a", latestVersion: 1, versions: [listed(version)] };
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("a"),
    "GET /items/a": () => page,
    "GET /items/a/sharing": () => ({ sharing: sharingOf("a", 1) }),
    "GET /items/a/versions/1": () => version,
    "GET /items/a/versions/1/files/site/index.html": async () => {
      for (const name of await readdir(out)) {
        if (name.startsWith(".in-use-")) await rm(join(out, name));
      }
      return "a";
    },
  });
  await expect(exportCommand(api, { out, json: true })).rejects.toThrow();
  const names = await orEmpty(readdir(join(out, "items/a/versions"), { recursive: true }));
  expect(names.filter((name) => name === "1" || name.endsWith(".html"))).toEqual([]);
});

it("gives another link no access to a shared page that has something else as well", async () => {
  const folder = await backupOf("a");
  await addVersion(folder, "a", 2, "second");
  await saveSharing(folder, sharingOf("a", 3, { publicId: "b".repeat(43), visibility: "link" }));
  const pageWith = (...versions: VersionDetail[]) => ({
    id: "a",
    visibility: "link",
    shareUrl: `https://pages.test/s/a?sk=${"a".repeat(43)}`,
    latestVersion: 2,
    versions: versions.map(listed),
  });
  const other = { ...(await versionOf("a", "other")), version: 2 };
  const { asked, result } = await importInto(folder, { a: () => pageWith(other) });
  expect(asked).toEqual([]);
  expect(result.details.failed[0].message).toContain("Make it private first");
  // The backup knows all of this one, so its decision was about that, too.
  const same = { ...(await versionOf("a", "second")), version: 2 };
  expect((await importInto(folder, { a: () => pageWith(same) })).asked).toEqual(["link 3"]);
});

it("shares a page only with those of the backup when a later attempt is stopped as well", async () => {
  const folder = await backupOf("a");
  await addVersion(folder, "a", 2, "second");
  await addVersion(folder, "a", 3, "third");
  await writeFile(join(folder, "items/a/versions/3/version.json"), "{");
  await saveSharing(folder, sharingOf("a", 2, { ...aLink, visibility: "link" }));
  const versions = [listed(await versionOf("a", "a"))];
  const page = { id: "a", latestVersion: 1, versions };
  const { asked } = await importInto(folder, { a: () => page });
  expect(asked).toEqual(["v1", "v2", "link 2"]);
});

it("names an item that it made private also if the backup has no decision about it", async () => {
  const folder = await backupOf("a");
  const versions = join(folder, "items/a/versions");
  await rename(join(versions, "1"), join(versions, "1.partial"));
  await rm(join(folder, "items/a/draft"), { recursive: true });
  const { asked, result } = await importInto(folder, {});
  expect(asked).toEqual(["withdrawal", "v1"]);
  expect(result).toMatchObject({ ok: true, unshared: ["a"] });
});

it("keeps files of a stopped download next to the whole draft that the server went back to", async () => {
  const folder = await backupOf("a");
  const item = join(folder, "items/a");
  await mkdir(join(item, "draft.partial/site"), { recursive: true });
  await writeFile(join(item, "draft.partial/site/index.html"), "the only copy");
  const parts = { version: await versionOf("a", "a"), draft: await draftOf("a", 1, "a") };
  await (await serveItem(parts, {}))(folder);
  const kept = (await readdir(item)).filter((name) => name.startsWith("draft.replaced-"));
  expect(kept).toHaveLength(1);
  expect(await readFile(join(item, "draft/site/index.html"), "utf8")).toBe("a");
});

it.each([1, 2])(
  "changes nothing of a folder that was taken over during request %i",
  async (last) => {
    const out = await backupOf("a");
    const item = join(out, "items/a");
    await addVersion(out, "a", 2, "second");
    await leavePartialVersion(out, "a", 3, "third");
    await saveSharing(out, sharingOf("a", 3, closed));
    const listAll = async () => (await readdir(item, { recursive: true })).sort();
    const before = await listAll();
    const version = await versionOf("a", "a");
    let asked = 0;
    const { api } = await serveRoutes({
      "GET /deletions": () => ({ deletions: [] }),
      "GET /items": () => list("a"),
      "GET /items/a": async () => {
        asked++;
        for (const name of await readdir(out)) {
          if (asked === last && name.startsWith(".in-use-")) await rm(join(out, name));
        }
        return { id: "a", latestVersion: 1, versions: [listed(version)] };
      },
      "GET /items/a/sharing": () => ({ sharing: sharingOf("a", 1, closed) }),
    });
    await expect(exportCommand(api, { out, json: true })).rejects.toThrow();
    // The decision goes as soon as it is known to hold no more, which is before the second request.
    const sharing = last === 1 ? "sharing.json" : "sharing.json.outdated";
    const after = before.map((name) => (name === "sharing.json" ? sharing : name));
    expect(await listAll()).toEqual(after);
    expect(JSON.parse(await readFile(join(item, sharing), "utf8")).revision).toBe(3);
  },
);

it.each([
  ["the backup's own", "second", ["v1", "v2", "link 2"]],
  ["another", "other", ["v1", "v2"]],
])("never withdraws because an answer was lost, if the server has %s version", async (...given) => {
  const [, page, expected] = given;
  const folder = await backupOf("a");
  await addVersion(folder, "a", 2, "second");
  await saveSharing(folder, sharingOf("a", 2, { ...aLink, visibility: "link" }));
  const versions = [listed(await versionOf("a", "a"))];
  const second = { ...(await versionOf("a", page)), version: 2 };
  let times = 0;
  const { asked, result } = await importInto(
    folder,
    {
      a: () => {
        times++;
        return { id: "a", versions: times === 1 ? versions : [listed(second), ...versions] };
      },
    },
    { v2: new Answer(422, { ok: false, error: { code: "INVALID_INPUT", message: "Lost" } }) },
  );
  // A withdrawal with the number of the real decision would win over it in every later attempt.
  expect(asked).toEqual(expected);
  expect(result).toMatchObject({ code: "RESTORE_INCOMPLETE" });
});

it("names an item that it made private also if a later version has a conflict", async () => {
  const folder = await backupOf("a");
  const versions = join(folder, "items/a/versions");
  await rename(join(versions, "1"), join(versions, "1.partial"));
  await rm(join(folder, "items/a/draft"), { recursive: true });
  await addVersion(folder, "a", 2, "second");
  const conflict = { ok: false, error: { code: "VERSION_CONFLICT", message: "Another" } };
  const { result } = await importInto(folder, {}, { v2: new Answer(409, conflict) });
  expect(result).toMatchObject({ ok: true, conflicts: ["a v2"], unshared: ["a"] });
});

it.each([
  ["older", 3, 1],
  ["same", 2, 0],
])("keeps an unfinished draft unless the server has the %s one", async (_, revision, kept) => {
  const folder = await backupOf("a");
  const item = join(folder, "items/a");
  const unfinished = await draftOf("a", revision, revision === 2 ? "second" : "third");
  await mkdir(join(item, "draft.partial/site"), { recursive: true });
  await writeFile(join(item, "draft.partial/site/other.html"), "maybe the only copy");
  await writeFile(join(item, "draft.partial/download.json"), JSON.stringify(unfinished));
  const parts = { version: await versionOf("a", "a"), draft: await draftOf("a", 2, "second") };
  await (await serveItem(parts, { draft: "second" }))(folder);
  const names = await readdir(item);
  expect(names.filter((name) => name.startsWith("draft.replaced-"))).toHaveLength(kept);
  expect(names).not.toContain("draft.partial");
  expect((await readdir(join(item, "draft"))).sort()).toEqual(["draft.json", "site"]);
});

it("saves who may see an item before anything that can stop the export", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 1));
  const sharing = sharingOf("a", 2, { ...aLink, visibility: "link" });
  const parts = { version: { ...(await versionOf("a", "new")), version: 2 }, sharing };
  await expect((await serveItem(parts, {}))(folder)).rejects.toMatchObject(incomplete);
  // Without it, an import could not tell this from an item that nobody has ever shared.
  const saved = await readFile(join(folder, "items/a/sharing.json"), "utf8");
  expect(JSON.parse(saved)).toMatchObject({ revision: 2, visibility: "link" });
});

it("keeps an unfinished draft also if the server went back further than the saved one", async () => {
  const folder = await backupOf("a");
  const item = join(folder, "items/a");
  await writeFile(join(item, "draft/draft.json"), JSON.stringify(await draftOf("a", 2, "a")));
  await mkdir(join(item, "draft.partial/site"), { recursive: true });
  await writeFile(join(item, "draft.partial/site/index.html"), "the only copy");
  const parts = { version: await versionOf("a", "a"), draft: await draftOf("a", 1, "first") };
  await (await serveItem(parts, { draft: "first" }))(folder);
  const kept = (await readdir(item)).filter((name) => name.startsWith("draft.replaced-"));
  const pages = kept.map((name) => readFile(join(item, name, "site/index.html"), "utf8"));
  expect((await Promise.all(pages)).sort()).toEqual(["a", "the only copy"]);
});

it("decides nothing about an item before anything of it is restored", async () => {
  const lost = new Answer(422, { ok: false, error: { code: "INVALID_INPUT", message: "Lost" } });
  const page = { id: "a", latestVersion: 1, versions: [listed(await versionOf("a", "a"))] };
  const refused = await backupOf("a");
  await saveSharing(refused, sharingOf("a", 2));
  expect((await importInto(refused, { a: () => page }, { v1: lost })).asked).toEqual(["v1"]);

  // What an export leaves that could not download anything.
  const empty = await backupOf("a");
  await saveSharing(empty, sharingOf("a", 2));
  await rm(join(empty, "items/a/versions"), { recursive: true });
  await rm(join(empty, "items/a/draft"), { recursive: true });
  const { asked, result } = await importInto(empty, { a: () => page });
  expect(asked).toEqual([]);
  expect(result).toMatchObject({ code: "RESTORE_INCOMPLETE" });
});

it("keeps the decision about what is there until it has saved the next one", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 1));
  await rm(join(folder, "items/a/draft"), { recursive: true });
  await writeFile(join(folder, "items/a/draft.partial"), "This is no folder");
  const parts = { version: await versionOf("a", "a"), sharing: sharingOf("a", 2, aLink) };
  await expect((await serveItem(parts, {}))(folder)).rejects.toMatchObject(incomplete);
  const saved = await readFile(join(folder, "items/a/sharing.json"), "utf8");
  expect(JSON.parse(saved)).toMatchObject({ visibility: "public" });
});

it("never moves a version into place under a decision that was not about it", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 1));
  await leavePartialVersion(folder, "a", 2, "only by link");
  const second = { ...(await versionOf("a", "only by link")), version: 2 };
  const page = {
    id: "a",
    latestVersion: 2,
    versions: [listed(second), listed(await versionOf("a", "a"))],
  };
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("a"),
    "GET /items/a": () => page,
    "GET /items/a/sharing": () => ({
      sharing: sharingOf("a", 2, { ...aLink, visibility: "link" }),
    }),
  });
  await mkdir(join(folder, "items/a/sharing.json.partial")); // So the new decision is not saved.
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toMatchObject(incomplete);
  const { asked, result } = await importInto(folder, { a: (n) => (n === 1 ? undefined : page) });
  expect(asked).toEqual(["withdrawal", "v1", "v2"]);
  expect(result).toMatchObject({ ok: true, unshared: ["a"] });
});

it("withdraws nothing if it has restored no version", async () => {
  const folder = await newFolder();
  const draft = await draftOf("a", 1, "draft");
  await (await serveItem({ draft }, { draft: "draft" }))(folder);
  const version = await versionOf("a", "first");
  const sharing = sharingOf("a", 2, { ...aLink, visibility: "link" });
  const next = await serveItem({ version, draft, sharing }, {});
  await expect(next(folder)).rejects.toMatchObject(incomplete);
  const page = { id: "a", latestVersion: 1, versions: [listed(version)] };
  const { asked, result } = await importInto(folder, { a: () => page });
  expect(asked).toEqual([]);
  expect(result).toMatchObject({ ok: true, versions: 0, unshared: ["a"] });
});

const otherLink: Shown = { visibility: "link", publicId: "otherotherotherotherot" };
const link: Shown = { ...aLink, visibility: "link" };
const lost = () => new Answer(500, failure("INTERNAL"));

it.each<[string, Shown, Shown, "sharing" | "versions" | "item"]>([
  ["withdrawn, and that cannot be saved", aLink, closed, "sharing"],
  ["withdrawn, and the item cannot be read again", aLink, closed, "item"],
  ["withdrawn, and the versions cannot be listed", aLink, closed, "versions"],
  ["limited to a link, and that cannot be saved", aLink, link, "sharing"],
  ["limited to a link, and the versions cannot be listed", aLink, link, "versions"],
  ["shared by another link, and that cannot be saved", link, otherLink, "sharing"],
])("shares nothing from an export that failed after a page was %s", async (...given) => {
  const [, before, after, broken] = given;
  const folder = await backupOf("a");
  const item = join(folder, "items/a");
  await addVersion(folder, "a", 2, "second");
  await saveSharing(folder, sharingOf("a", 2, before));
  if (broken === "sharing") await mkdir(join(item, "sharing.json.partial"));
  if (broken === "versions") {
    await rename(join(item, "versions"), join(item, "kept"));
    await writeFile(join(item, "versions"), "This is no folder");
  }
  const first = await versionOf("a", "a");
  const second = { ...(await versionOf("a", "second")), version: 2 };
  const page = { id: "a", latestVersion: 2, versions: [listed(second), listed(first)] };
  const { api } = await serveRoutes({
    "GET /deletions": () => ({ deletions: [] }),
    "GET /items": () => list("a"),
    "GET /items/a": (n) => (broken === "item" && n > 1 ? lost() : page),
    "GET /items/a/sharing": () => ({ sharing: sharingOf("a", 4, after) }),
    "POST /backups": () => ({ ok: true }),
  });
  await expect(exportCommand(api, { out: folder, json: true })).rejects.toThrow();
  if (broken === "versions") {
    await rm(join(item, "versions"));
    await rename(join(item, "kept"), join(item, "versions"));
  }
  const { asked, result } = await importInto(folder, { a: (n) => (n === 1 ? undefined : page) });
  // A withdrawal, or a rebuild could apply an even older decision from the journal to version 2.
  const isSaved = broken === "versions" && after === closed; // It needs nothing else.
  const expected = isSaved ? ["private 4", "v1", "private 4", "v2"] : ["withdrawal", "v1", "v2"];
  expect(asked.slice(0, expected.length)).toEqual(expected);
  expect(asked.filter((name) => /^(public|link)/.test(name))).toEqual([]);
  expect(result).toMatchObject(isSaved ? { ok: true } : { ok: true, unshared: ["a"] });
});

it("leaves alone who can see a page if the backup lacks the last decision about it", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 1));
  const sharing = join(folder, "items/a/sharing.json");
  await rename(sharing, `${sharing}.outdated`);
  const versions = [listed(await versionOf("a", "a"))];
  const page = { id: "a", visibility: "public", latestVersion: 1, versions };
  const { asked, result } = await importInto(folder, { a: () => page });
  expect(asked).toEqual(["v1"]);
  expect(result).not.toHaveProperty("unshared");
});

it.each([
  ["removes", 1, 0],
  ["keeps", 3, 1],
])("%s what is left of an outdated decision once it has the next one", async (_, saved, kept) => {
  const folder = await backupOf("a");
  const item = join(folder, "items/a");
  await saveSharing(folder, sharingOf("a", saved));
  await rename(join(item, "sharing.json"), join(item, "sharing.json.outdated"));
  const version = await versionOf("a", "a");
  const draft = await draftOf("a", 1, "a");
  await (await serveItem({ version, draft, sharing: sharingOf("a", 2, link) }, {}))(folder);
  const names = await readdir(item);
  expect(names).toContain("sharing.json");
  expect(names).not.toContain("sharing.json.outdated");
  expect(names.filter((name) => name.startsWith("sharing.json.replaced-"))).toHaveLength(kept);
});

it.each(["private", "link"] as const)(
  "forgets a public decision once the page is %s, although the export fails",
  async (visibility) => {
    const folder = await backupOf("a");
    await saveSharing(folder, sharingOf("a", 1));
    await rm(join(folder, "items/a/versions"), { recursive: true });
    await writeFile(join(folder, "items/a/versions"), "This is no folder");
    const access = visibility === "private" ? { publicId: null } : aLink;
    const sharing = sharingOf("a", 2, { ...access, visibility });
    const parts = { version: await versionOf("a", "a"), sharing };
    await expect((await serveItem(parts, {}))(folder)).rejects.toMatchObject(incomplete);
    const saved = await readFile(join(folder, "items/a/sharing.json"), "utf8").catch(() => "{}");
    expect(JSON.parse(saved).visibility).not.toBe("public");
  },
);

it("takes a decision back also if one before it was left", async () => {
  const folder = await backupOf("a");
  const item = join(folder, "items/a");
  await saveSharing(folder, sharingOf("a", 1));
  await rename(join(item, "sharing.json"), join(item, "sharing.json.outdated"));
  await saveSharing(folder, sharingOf("a", 2, link));
  await mkdir(join(item, "sharing.json.partial")); // So the withdrawal is not saved.
  const parts = { version: await versionOf("a", "a"), sharing: sharingOf("a", 3, closed) };
  await expect((await serveItem(parts, {}))(folder)).rejects.toMatchObject(incomplete);
  expect(await readdir(item)).not.toContain("sharing.json");
  await rm(join(folder, "items/a/draft"), { recursive: true });
  const { asked, result } = await importInto(folder, {});
  expect(asked).toEqual(["withdrawal", "v1"]);
  expect(result).toMatchObject({ ok: true, unshared: ["a"] });
});

it("shares nothing that the server had forgotten to be shared", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 1));
  const parts = { version: await versionOf("a", "a"), draft: await draftOf("a", 1, "a") };
  await (await serveItem(parts, {}))(folder);
  await rm(join(folder, "items/a/draft"), { recursive: true });
  const { asked, result } = await importInto(folder, {});
  expect(asked).toEqual(["withdrawal", "v1"]);
  expect(result).toMatchObject({ ok: true, unshared: ["a"] });
});

it.each(["sharing.json", "sharing.json.outdated"])(
  "does not discard the decision about another item in %s",
  async (name) => {
    const folder = await backupOf("a");
    const item = join(folder, "items/a");
    await writeFile(join(item, name), JSON.stringify(sharingOf("b", 1)));
    const version = await versionOf("a", "a");
    const draft = await draftOf("a", 1, "a");
    await (await serveItem({ version, draft, sharing: sharingOf("a", 2, link) }, {}))(folder);
    const kept = (await readdir(item)).filter((one) => one.startsWith("sharing.json.replaced-"));
    expect(kept).toHaveLength(1);
    expect(JSON.parse(await readFile(join(item, String(kept[0])), "utf8")).itemId).toBe("b");
  },
);

it("reports a damaged decision also if a version has a conflict", async () => {
  const folder = await backupOf("a");
  await addVersion(folder, "a", 2, "second");
  await writeFile(join(folder, "items/a/sharing.json"), "{");
  const conflict = { ok: false, error: { code: "VERSION_CONFLICT", message: "Another" } };
  const { result } = await importInto(folder, {}, { v2: new Answer(409, conflict) });
  expect(result).toMatchObject({
    code: "RESTORE_INCOMPLETE",
    details: { conflicts: ["a v2"], failed: [{ id: "a", message: "sharing.json is damaged" }] },
  });
});

it("names an item that stays private because of a later decision", async () => {
  const folder = await backupOf("a");
  await saveSharing(folder, sharingOf("a", 2, link));
  const versions = [listed(await versionOf("a", "a"))];
  const page = (visibility: Visibility) => ({ id: "a", latestVersion: 1, visibility, versions });
  const { result } = await importInto(folder, { a: () => page("private") });
  expect(result).toMatchObject({ ok: true, unshared: ["a"] });
  const shared = await importInto(folder, { a: (n) => page(n < 3 ? "private" : "link") });
  expect(shared.result).not.toHaveProperty("unshared");
});
