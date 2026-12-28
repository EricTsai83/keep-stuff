import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SCOPES, type Scope } from "@keepstuff/core";
import { beforeAll, describe, expect, it } from "vitest";
import { type Client, client, contentOf, owner, publish, send } from "./helpers.ts";

let agent: Client;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  agent = await client("read", "write", "publish");
});

describe("publishing through the API", () => {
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
    const huge = await send("/api/v1/blobs/missing", {
      method: "POST",
      headers,
      body: "x".repeat(1_000_001),
    });
    expect(huge.status).toBe(422);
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
    const record = {
      ...base,
      type: "version",
      version: 1,
      title: "T",
      summary: "",
      tags: [],
      fingerprint: "c".repeat(64),
      publishedAt: "2026-01-02T03:04:05.000Z",
      publishedBy: "owner",
      files: [{ kind: "site", path: "index.html", sha256, size: 13, mediaType: "text/html" }],
    };
    expect((await restorer.call("POST", "/restore/records", record)).status).toBe(403);
    expect((await restorer.call("POST", "/restore/records", record, closed)).status).toBe(200);
    const { body } = await agent.call("GET", "/items/restored");
    expect(body).toMatchObject({ latestVersion: 1, publishedAt: "2026-01-02T03:04:05.000Z" });
  });
});
