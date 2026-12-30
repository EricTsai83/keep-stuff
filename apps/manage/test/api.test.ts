import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { fingerprint, SCOPES, type Scope, sha256Hex } from "@keepstuff/core";
import { revokeToken } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import {
  accessToken,
  type Client,
  client,
  contentOf,
  inStore,
  ORIGIN,
  owner,
  publish,
  send,
} from "./helpers.ts";

let agent: Client;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  agent = await client("read", "write", "publish");
});

describe("publishing through the API", () => {
  it("finishes a write whose caller hangs up, and only a write", async () => {
    const keptAlive = async (method: string, path: string) => {
      const waiting: Promise<unknown>[] = [];
      const context = { waitUntil: (work: Promise<unknown>) => void waiting.push(work) };
      const request = new Request(ORIGIN + path, { method, headers: agent.headers });
      await createApp().fetch(request, env, context as unknown as ExecutionContext);
      return (await Promise.all(waiting)).filter((result) => result instanceof Response).length;
    };
    expect(await keptAlive("POST", "/api/v1/items/unfinished/versions")).toBe(1);
    expect(await keptAlive("GET", "/api/v1/items")).toBe(0);
  });

  it("uploads what is missing, publishes privately and reads it back", async () => {
    const content = await contentOf(agent, "<p>hello</p>", "source code");
    const missing = await agent.call("POST", "/blobs/missing", {
      sha256: [...content.files.map((file) => file.sha256), "a".repeat(64)],
    });
    expect(missing.body).toEqual({ missing: ["a".repeat(64)] });

    const result = await agent.call("POST", "/items/lesson/versions", {
      expectedVersion: 0,
      content,
    });
    expect(result.status).toBe(201);
    expect(result.body).toMatchObject({
      ok: true,
      version: 1,
      visibility: "private",
      shareUrl: null,
      versionUrl: null,
      manageUrl: "https://manage.example/artifact/lesson",
      journalPending: false,
    });
    expect(result.body.publishedAt).toMatch(/Z$/);

    const { headers } = agent;
    const file = await send("/api/v1/items/lesson/versions/1/files/source/src/App.tsx", {
      headers,
    });
    expect(await file.text()).toBe("source code");
    expect(file.headers.get("Content-Disposition")).toBe("attachment");
    expect(file.headers.get("Content-Type")).toBe("application/octet-stream");
  });

  it("returns links after the owner shares, and a history with times", async () => {
    await publish(agent, "shared", 0, "one");
    const shared = await owner("PUT", "/items/shared/sharing", {
      visibility: "link",
      expectedVersion: 1,
    });
    const shareUrl = String(shared.body.shareUrl);
    expect(shareUrl).toMatch(/^https:\/\/manage\.example\/a\/shared\?sk=\w{16}$/);
    const { body } = await publish(agent, "shared", 1, "two");
    expect(body.shareUrl).toBe(shareUrl);
    const key = new URL(shareUrl).searchParams.get("sk");
    expect(body.versionUrl).toBe(`https://pages.example/a/${key}/v/2/`);

    const detail = await agent.call<{ versions: { version: number; publishedAt: string }[] }>(
      "GET",
      "/items/shared",
    );
    expect(detail.body.versions.map((v) => v.version)).toEqual([2, 1]);
    for (const version of detail.body.versions) expect(version.publishedAt).toMatch(/Z$/);
  });

  it("saves a draft and publishes the reviewed revision", async () => {
    const content = await contentOf(agent, "draft");
    const saved = await agent.call("PUT", "/items/drafted/draft", { expectedRevision: 0, content });
    expect(saved.body).toMatchObject({ ok: true, revision: 1 });
    expect((await agent.call("GET", "/items/drafted/draft")).body).toMatchObject({
      title: "draft",
    });
    const { status } = await agent.call("POST", "/items/drafted/versions", {
      expectedVersion: 0,
      draftRevision: 1,
    });
    expect(status).toBe(201);
  });

  it("explains failures with a code an agent can act on", async () => {
    await publish(agent, "errors", 0, "one");
    const conflict = await publish(agent, "errors", 0, "different");
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({
      ok: false,
      error: { code: "VERSION_CONFLICT", details: { currentVersion: 1 } },
    });
    const cases: [string, string, unknown, number, string][] = [
      ["POST", "/items/Bad_ID/versions", {}, 422, "INVALID_INPUT"],
      ["POST", "/items/errors/versions", {}, 422, "INVALID_INPUT"],
      ["GET", "/items/nothing", undefined, 404, "NOT_FOUND"],
      ["GET", "/items/errors/versions/9", undefined, 404, "NOT_FOUND"],
      ["GET", "/items/errors/versions/x", undefined, 422, "INVALID_INPUT"],
      ["GET", "/items/errors/draft", undefined, 404, "NOT_FOUND"],
      ["GET", "/nowhere", undefined, 404, "NOT_FOUND"],
      ["GET", "/items/", undefined, 404, "NOT_FOUND"],
      ["GET", "/items//draft", undefined, 404, "NOT_FOUND"],
    ];
    for (const [method, path, body, status, code] of cases) {
      const response = await agent.call(method, path, body);
      expect([path, response.status, response.body]).toMatchObject([
        path,
        status,
        { error: { code } },
      ]);
    }
    const { headers } = agent;
    const notJson = await send("/api/v1/blobs/missing", { method: "POST", headers, body: "{" });
    expect(notJson.status).toBe(422);
    for (const path of ["/api", "/api/v2/items"]) {
      const unknown = await send(path);
      expect([unknown.status, unknown.headers.get("Cache-Control")]).toEqual([404, "no-store"]);
    }
    const huge = await send("/api/v1/blobs/missing", {
      method: "POST",
      headers,
      body: "x".repeat(1_000_001),
    });
    expect(huge.status).toBe(422);
    expect(await huge.json()).toMatchObject({ error: { message: "The request is too large" } });
  });

  it("reads JSON whatever its content type says, also where there is nothing to read", async () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "nonsense"]) {
      const headers = { ...agent.headers, "Content-Type": type };
      const ask = (body?: string) =>
        send("/api/v1/blobs/missing", { method: "POST", headers, body: body ?? null });
      expect((await ask('{"sha256":[]}')).status, type).toBe(200);
      const nothing = await ask();
      expect(nothing.status, type).toBe(422);
      expect(await nothing.json()).toMatchObject({ error: { code: "INVALID_INPUT" } });
      const upload = {
        method: "PUT",
        headers: { ...headers, "Content-Length": "1" },
        body: new Uint8Array([97]),
      };
      const sha256 = "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb";
      expect((await send(`/api/v1/blobs/${sha256}`, upload)).status, type).toBe(201);
    }
  });

  it("takes the first one of a repeated parameter", async () => {
    await publish(agent, "repeated", 0, "repeated");
    const { status, body } = await agent.call<{ items: { id: string }[] }>(
      "GET",
      "/items?query=repeated&query=nothing&limit=1&limit=nonsense",
    );
    expect(status).toBe(200);
    expect(body.items.map(({ id }) => id)).toEqual(["repeated"]);
  });

  it("gives back a file whatever its name holds", async () => {
    const { sha256 } = await agent.upload("odd");
    const content = await contentOf(agent, "page");
    const path = "a\u2028b/c\u2029d #%?.txt";
    const files = [...content.files, { kind: "source", path, sha256 }];
    const input = { expectedVersion: 0, content: { ...content, files } };
    expect((await agent.call("POST", "/items/odd/versions", input)).status).toBe(201);
    const url = `/api/v1/items/odd/versions/1/files/source/${encodeURIComponent(path)}`;
    const file = await send(url, { headers: agent.headers });
    expect([file.status, await file.text()]).toEqual([200, "odd"]);
  });

  it("takes a semicolon in a path for a part of the name", async () => {
    const { sha256 } = await agent.upload("semicolon");
    const content = await contentOf(agent, "page");
    const files = [...content.files, { kind: "source", path: "a;b/c;d.txt", sha256 }];
    const input = { expectedVersion: 0, content: { ...content, files } };
    expect((await agent.call("POST", "/items/semicolon/versions", input)).status).toBe(201);
    const { headers } = agent;
    const folder = "/api/v1/items/semicolon/versions/1/files/source";
    for (const path of ["a;b/c;d.txt", "a%3Bb%2Fc%3Bd.txt"]) {
      const file = await send(`${folder}/${path}`, { headers });
      expect([path, file.status, await file.text()]).toEqual([path, 200, "semicolon"]);
    }
    expect((await send(`${folder}/a;b/c`, { headers })).status).toBe(404);
    expect((await agent.call("GET", "/items/semicolon;x=1")).status).toBe(422);
  });

  it("finds what is encoded without need, and asks for a token all the same", async () => {
    const { sha256 } = await agent.upload("encoded");
    const content = await contentOf(agent, "page");
    const files = [...content.files, { kind: "source", path: "a/b-c.txt", sha256 }];
    const input = { expectedVersion: 0, content: { ...content, files } };
    expect((await agent.call("POST", "/items/encoded/versions", input)).status).toBe(201);
    const { headers } = agent;
    for (const url of [
      "/api/v1/items/encoded/versions/1/%66iles/source/a/b-c.txt",
      "/api/v1/%69tems/%65ncoded/versions/%31/files/source/a%2Fb%2Dc%2etxt",
    ]) {
      const file = await send(url, { headers });
      expect([url, file.status, await file.text()]).toEqual([url, 200, "encoded"]);
      expect((await send(url, {})).status).toBe(401);
    }
    // A slash that is encoded still separates nothing.
    expect((await send("/api/v1/items%2Fencoded", { headers })).status).toBe(404);
    const bytes = new TextEncoder().encode("needless");
    const upload = await send(`/api/v1/%62lobs/${await Effect.runPromise(sha256Hex(bytes))}`, {
      method: "PUT",
      headers: { ...headers, "Content-Length": String(bytes.length) },
      body: bytes,
    });
    expect(upload.status).toBe(201);
  });

  it("answers HEAD without a body, also when it refuses", async () => {
    const { headers } = agent;
    for (const [url, init, status] of [
      ["/api/v1/items", { headers }, 200],
      ["/api/v1/items", {}, 401],
      ["/api/v1/nothing", { headers }, 404],
      ["/api/nothing", {}, 404],
    ] as const) {
      const response = await send(url, { ...init, method: "HEAD" });
      expect([url, response.status, response.body]).toEqual([url, status, null]);
    }
  });

  it("does not take null for a field that was left out", async () => {
    const content = await contentOf(agent, "page");
    const { summary: _, tags: __, ...required } = content;
    const publishing = (fields: object) => ({
      expectedVersion: 0,
      content: { ...required, ...fields },
    });
    const drafting = { expectedRevision: 0, baseVersion: null, content };
    const refused = [
      await agent.call("POST", "/items/nulls/versions", publishing({ summary: null })),
      await agent.call("POST", "/items/nulls/versions", publishing({ tags: null })),
      await agent.call("PUT", "/items/nulls/draft", drafting),
    ];
    for (const { status, body } of refused) {
      expect([status, body]).toMatchObject([422, { error: { code: "INVALID_INPUT" } }]);
    }
    const accepted = await agent.call("POST", "/items/nulls/versions", publishing({}));
    expect(accepted.status).toBe(201);
  });

  it("calls a request too large only if it is", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const body = new ReadableStream({
        pull: (controller) => controller.error(new Error("Network connection lost.")),
      });
      const init = { method: "POST", headers: agent.headers, body, duplex: "half" };
      const response = await send("/api/v1/blobs/missing", init);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: "UNAVAILABLE" } });
    } finally {
      log.mockRestore();
    }
  });

  it("rejects an upload whose bytes do not match", async () => {
    const response = await send(`/api/v1/blobs/${"b".repeat(64)}`, {
      method: "PUT",
      headers: { ...agent.headers, "Content-Length": "3" },
      body: "abc",
    });
    expect(response.status).toBe(422);
  });

  it("accepts an empty file", async () => {
    expect((await agent.upload("")).status).toBe(201);
  });
});

describe("outages and logs", () => {
  const failing = (message: string) => ({
    BUCKET: {
      put: () => Promise.reject(new Error(message)),
    } as never,
  });

  it("asks for a retry when storage is briefly away, and not when KeepStuff is at fault", async () => {
    const { headers } = agent;
    const upload = (message: string) =>
      send(
        `/api/v1/blobs/${"d".repeat(64)}`,
        { method: "PUT", headers: { ...headers, "Content-Length": "1" }, body: "x" },
        failing(message),
      );
    const outage = await upload("put: Service is temporarily unavailable. (10043)");
    expect(outage.status).toBe(503);
    expect(outage.headers.get("Retry-After")).toBe("2");
    expect(await outage.json()).toMatchObject({ error: { code: "UNAVAILABLE" } });
    expect((await upload("undefined is not a function")).status).toBe(500);
  });

  it("gives readers a 503 when the content Worker cannot be reached", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const error = new TypeError("Could not fetch https://keepstuff.example/a/x-1/");
      const unreachable = { fetch: () => Promise.reject(error) };
      const response = await send("/a/x-1/", {}, { PUBLIC_PAGES: unreachable as never });
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(log.mock.calls).toEqual([
        [{ event: "public_pages_failed", error: "TypeError", isTransient: expect.any(Boolean) }],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("keeps uploads out of the log, however their address is written", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const headers = { ...agent.headers, "Content-Length": "1" };
      for (const name of ["blobs", "%62lobs", "bl%6Fbs"]) {
        const url = `/api/v1/${name}/${await Effect.runPromise(sha256Hex("x"))}`;
        expect((await send(url, { method: "PUT", headers, body: "x" })).status).toBe(201);
      }
      expect(log.mock.calls.filter(([entry]) => entry?.event === "write")).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  it("logs who changed what, without personal data, content or strangers", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await publish(agent, "logged", 0, "secret words");
      await owner("PUT", "/items/logged/sharing", { visibility: "public", expectedVersion: 1 });
      await send("/api/v1/items/logged/versions", { method: "POST", body: "{}" });
      const foreign = {
        "Cf-Access-Jwt-Assertion": await accessToken(),
        Origin: "https://evil.example",
        "X-KeepStuff": "1",
      };
      await send("/admin/api/items/logged", { method: "DELETE", headers: foreign, body: "{}" });
      const writes = log.mock.calls.map(([entry]) => entry).filter((e) => e?.event === "write");
      expect(writes).toMatchObject([
        {
          by: expect.stringMatching(/^token:read-write-publish /),
          path: "/api/v1/items/logged/versions",
          status: 201,
        },
        { by: "owner", method: "PUT", path: "/admin/api/items/logged/sharing", status: 200 },
        { by: "owner", method: "DELETE", path: "/admin/api/items/logged", status: 403 },
      ]);
      expect(JSON.stringify(writes)).not.toMatch(/example\.com|secret words|ks_/);
    } finally {
      log.mockRestore();
    }
  });
});

describe("token permissions", () => {
  const body = { expectedVersion: 0, content: null };
  const attempts: [Scope[], string, string, unknown][] = [
    [["read"], "GET", "/items", undefined],
    [["read"], "GET", "/deletions", undefined],
    [["write"], "PUT", "/items/x/draft", {}],
    [["publish"], "POST", "/items/x/versions", body],
    [["share"], "PUT", "/items/x/sharing", { visibility: "private" }],
    [["write", "publish", "restore"], "POST", "/blobs/missing", { sha256: [] }],
    [["restore"], "POST", "/restore/records", {}],
    [["restore"], "POST", "/restore/withdrawals", {}],
  ];

  it.each(attempts)("only %s may %s %s", async (allowed, method, path, payload) => {
    const others = SCOPES.filter((scope) => !allowed.includes(scope));
    const denied = await (await client(...others)).call(method, path, payload);
    expect(denied.body).toMatchObject({
      error: { code: "FORBIDDEN", details: { required: allowed } },
    });
    for (const scope of allowed) {
      const { body: result } = await (await client(scope)).call(method, path, payload);
      expect(result).not.toMatchObject({ error: { details: { required: allowed } } });
    }
  });

  it("rejects missing, malformed and revoked tokens", async () => {
    const temporary = await client("read");
    expect((await temporary.call("GET", "/items")).status).toBe(200);
    await owner("DELETE", `/tokens/${temporary.tokenId}`);
    expect((await temporary.call("GET", "/items")).status).toBe(401);
    for (const Authorization of ["", "Bearer x", `Bearer ks_${"a".repeat(43)}`]) {
      expect((await send("/api/v1/items", { headers: { Authorization } })).status).toBe(401);
    }
  });

  it("offers no way to delete, preview or manage tokens", async () => {
    const all = await client(...SCOPES);
    await publish(all, "undeletable", 0, "one");
    for (const [method, path] of [
      ["DELETE", "/items/undeletable"],
      ["POST", "/items/undeletable/previews"],
      ["POST", "/tokens"],
      ["GET", "/tokens"],
    ] as const) {
      expect((await all.call(method, path, method === "GET" ? undefined : {})).status).toBe(404);
    }
    const crossed = await send("/admin/api/tokens", { headers: all.headers });
    expect(crossed.status).toBe(401);
  });
});

describe("maintenance mode", () => {
  const closed = { MAINTENANCE: "true" };
  const base = { schemaVersion: 1, itemId: "restored" };

  it("lets only a restore write", async () => {
    const content = await contentOf(agent, "x");
    const input = { expectedVersion: 0, content };
    expect((await agent.call("POST", "/items/m/versions", input, closed)).status).toBe(503);
    expect((await agent.upload("y", closed)).status).toBe(503);
    expect((await agent.call("GET", "/items", undefined, closed)).status).toBe(200);

    const restorer = await client("restore");
    const { sha256, status } = await restorer.upload("restored page", closed);
    expect(status).toBe(201);
    const file = { kind: "site" as const, path: "index.html", sha256 };
    const record = {
      ...base,
      type: "version",
      version: 1,
      title: "T",
      summary: "",
      tags: [],
      fingerprint: await Effect.runPromise(
        fingerprint({ title: "T", summary: "", tags: [], files: [file] }),
      ),
      publishedAt: "2026-01-02T03:04:05.000Z",
      publishedBy: "owner",
      files: [{ ...file, size: 13, mediaType: "text/html" }],
    };
    expect((await restorer.call("POST", "/restore/records", record)).status).toBe(403);
    expect((await restorer.call("POST", "/restore/records", record, closed)).status).toBe(200);
    const { body } = await agent.call("GET", "/items/restored");
    expect(body).toMatchObject({ latestVersion: 1, publishedAt: "2026-01-02T03:04:05.000Z" });
  });

  it("does not accept sharing decisions as backup records", async () => {
    const restorer = await client("restore");
    await publish(agent, base.itemId, 0, "private");
    for (const visibility of ["link", "public", "private"]) {
      const record = { ...base, type: "sharing", visibility, publicId: "old", revision: 100 };
      const response = await restorer.call("POST", "/restore/records", record, closed);
      expect(response).toMatchObject({ status: 422, body: { error: { code: "INVALID_INPUT" } } });
    }
    expect((await agent.call("GET", "/items/restored")).body.visibility).toBe("private");
  });

  it("withdraws for a draft-only import even when only the journal remembers the share", async () => {
    const restorer = await client("restore", "write");
    await publish(agent, "draft-restore", 0, "published");
    const path = "/items/draft-restore";
    const sharing = { visibility: "public", expectedVersion: 1 };
    expect((await owner("PUT", `${path}/sharing`, sharing)).status).toBe(200);
    const draft = { expectedRevision: 0, content: await contentOf(agent, "saved") };
    expect((await agent.call("PUT", `${path}/draft`, draft)).status).toBe(200);
    expect((await agent.call("GET", path)).body.visibility).toBe("public");
    await env.DB.exec(
      "UPDATE items SET visibility = 'private', public_id = NULL, sharing_revision = 0, sharing_journaled = 0 WHERE id = 'draft-restore'",
    );
    expect((await restorer.call("PUT", `${path}/draft`, draft, closed)).status).toBe(200);
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const step = await owner<{ nextCursor: string | null }>(
        "POST",
        `/system/rebuild${query}`,
        undefined,
        closed,
      );
      expect(step.status).toBe(200);
      cursor = step.body.nextCursor;
    } while (cursor);
    expect((await agent.call("GET", path)).body).toMatchObject({
      visibility: "private",
      shareUrl: null,
      draftRevision: 1,
    });
  });

  it("believes only an import that a draft was saved long ago", async () => {
    const restorer = await client("restore", "write");
    await publish(agent, "long-ago", 0, "published");
    const savedAt = "2020-01-02T03:04:05.678Z";
    const draft = { expectedRevision: 0, content: await contentOf(agent, "older"), savedAt };
    const save = (body: object, overrides?: typeof closed) =>
      restorer.call("PUT", "/items/long-ago/draft", body, overrides);
    expect((await save(draft, closed)).status).toBe(200);
    const imported = (await agent.call("GET", "/items/long-ago")).body;
    expect(imported).toMatchObject({ draftUpdatedAt: savedAt, hasUnpublishedChanges: false });
    expect(imported.updatedAt).toBe(imported.publishedAt);
    // The same import again is fine, but not the same content from another time.
    expect((await save(draft, closed)).status).toBe(200);
    const later = { ...draft, savedAt: "2021-01-02T03:04:05.678Z" };
    expect((await save(later, closed)).body).toMatchObject({ error: { code: "DRAFT_CONFLICT" } });

    const content = await contentOf(agent, "newer");
    expect((await save({ ...draft, expectedRevision: 1, content })).status).toBe(200);
    const saved = (await agent.call("GET", "/items/long-ago")).body;
    expect(saved.hasUnpublishedChanges).toBe(true);
    expect(saved.draftUpdatedAt).not.toBe(savedAt);
  });

  it("withdraws an item for a restore, and only then", async () => {
    await publish(agent, "withdrawn", 0, "one");
    const sharing = { visibility: "public", expectedVersion: 1 };
    expect((await owner("PUT", "/items/withdrawn/sharing", sharing)).status).toBe(200);
    const restorer = await client("restore");
    const withdraw = (overrides?: Partial<Env>) =>
      restorer.call("POST", "/restore/withdrawals", { itemId: "withdrawn" }, overrides);
    expect((await withdraw()).status).toBe(403);
    expect((await agent.call("GET", "/items/withdrawn")).body.visibility).toBe("public");
    expect(await withdraw(closed)).toMatchObject({ status: 200, body: { ok: true } });
    expect((await agent.call("GET", "/items/withdrawn")).body.visibility).toBe("private");
  });

  it("says that it is closed even to strangers, because a release waits for that", async () => {
    const isMarked = async (overrides?: Partial<Env>) =>
      (await send("/api/v1/items", {}, overrides)).headers.has("X-KeepStuff-Maintenance");
    expect(await isMarked(closed)).toBe(true);
    expect(await isMarked()).toBe(false);

    // The other Worker may still be open, and then this one must not speak for it.
    const pages = { fetch: async () => new Response("open") } as never;
    const passedOn = await send("/explore/", {}, { ...closed, PUBLIC_PAGES: pages });
    expect(passedOn.headers.has("X-KeepStuff-Maintenance")).toBe(false);
  });

  it("lets nobody back up a database that is being restored", async () => {
    expect((await agent.call("GET", "/deletions", undefined, closed)).status).toBe(503);
    expect((await agent.call("GET", "/items/any/sharing", undefined, closed)).status).toBe(503);
    expect((await agent.call("POST", "/backups", {}, closed)).status).toBe(503);
  });

  it("does not let a restore publish or share, whatever else its token may do", async () => {
    const everything = await client("restore", "read", "write", "publish", "share");
    const input = { expectedVersion: 0, content: await contentOf(everything, "x") };
    const publishing = await everything.call("POST", "/items/m/versions", input, closed);
    expect(publishing.status).toBe(503);
    const sharing = { visibility: "private" };
    expect((await everything.call("PUT", "/items/m/sharing", sharing, closed)).status).toBe(503);
  });

  it("refuses a revoked token that an older database would let in again", async () => {
    const revoked = await client("read");
    await inStore(revokeToken({ workspaceId: "default", name: "owner" }, revoked.tokenId));
    await env.DB.prepare("UPDATE api_tokens SET revoked_at = NULL WHERE id = ?1")
      .bind(revoked.tokenId)
      .run();
    expect((await revoked.call("GET", "/items", undefined, closed)).status).toBe(401);
  });
});
