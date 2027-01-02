import {
  applyD1Migrations,
  createExecutionContext,
  createScheduledController,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { verifyPreviewToken } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as JoseError from "effect/jose/JoseError";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import type { AccessKeys } from "../src/auth/access.ts";
import worker from "../src/index.ts";
import {
  accessToken,
  type Client,
  client,
  contentOf,
  keySet,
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

describe("signing in", () => {
  const withToken = (token: string, path = "/admin/api/items", overrides = {}) =>
    send(path, { headers: { "Cf-Access-Jwt-Assertion": token } }, overrides);

  it("admits only the owner's valid Access token", async () => {
    expect((await withToken(await accessToken())).status).toBe(200);
    expect((await withToken(await accessToken({ email: "OWNER@example.com" }))).status).toBe(200);
    const rejected = await Promise.all([
      accessToken({ forged: true }),
      accessToken({ audience: "another-app" }),
      accessToken({ issuer: "https://evil.cloudflareaccess.com" }),
      accessToken({ expires: "-1m" }),
    ]);
    for (const token of [...rejected, "nonsense", ""]) {
      expect((await withToken(token)).status).toBe(401);
    }
    expect((await withToken(await accessToken({ email: "other@example.com" }))).status).toBe(403);
  });

  it("tells the website who is signed in, and stays closed when Access is not configured", async () => {
    const session = async (overrides = {}) =>
      (await withToken(await accessToken(), "/admin/api/session", overrides)).status;
    expect(await session()).toBe(200);
    expect((await send("/admin/api/session")).status).toBe(401);
    expect(await session({ ACCESS_AUD: "" })).toBe(401);
  });

  it("has nothing but the two APIs, whoever asks", async () => {
    for (const path of [
      "/",
      "/a/x-1/",
      "/explore/",
      "/api",
      "/api/v2/items",
      "/admin",
      "/Api/v1",
    ]) {
      expect((await withToken(await accessToken(), path)).status, path).toBe(404);
    }
  });

  it("answers plain HTTP only with a redirect", async () => {
    const plain = ORIGIN.replace("https:", "http:");
    for (const path of ["/", "/a/x-1/v/1/", "/api/v1/items?limit=1"]) {
      const response = await send(plain + path, { redirect: "manual" });
      expect(response.status).toBe(308);
      expect(response.headers.get("Location")).toBe(ORIGIN + path);
    }
    expect((await send("/api/v1/items")).headers.get("Strict-Transport-Security")).toMatch(
      /max-age/,
    );
  });

  it("reports an outage of the sign-in keys as one, and still lets nobody in", async () => {
    const token = await accessToken();
    const attempt = (reason: JoseError.JoseErrorReason) => {
      const keys: AccessKeys = () => ({
        resolve: () => Effect.fail(new JoseError.JoseError({ reason })),
      });
      return createApp({ accessKeys: keys }).fetch(
        new Request(`${ORIGIN}/admin/api/items`, { headers: { "Cf-Access-Jwt-Assertion": token } }),
        env,
        createExecutionContext(),
      );
    };
    const outage = await attempt(new JoseError.KeySetUnavailable({ description: "fetch failed" }));
    expect(outage.status).toBe(503);
    expect(outage.headers.get("Retry-After")).toBe("2");
    expect((await attempt(new JoseError.KeyNotFound())).status).toBe(401);
  });

  it("fetches Cloudflare's keys, shares them, and recovers from an outage", async () => {
    const team = "https://other-team.cloudflareaccess.com";
    const token = await accessToken({ issuer: team });
    const app = createApp();
    const attempt = async (assertion = token) => {
      const headers = { "Cf-Access-Jwt-Assertion": assertion };
      const request = new Request(`${ORIGIN}/admin/api/items`, { headers });
      const bindings = { ...env, ACCESS_TEAM_DOMAIN: team };
      return (await app.fetch(request, bindings, createExecutionContext())).status;
    };
    const answers: (() => Promise<Response>)[] = [];
    const from = (url: string, response: Response) =>
      Object.defineProperty(response, "url", { value: url });
    const fetching = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const response = await (answers.shift() ?? (() => Promise.reject(new Error("no answer"))))();
      return from(String(url), response);
    });
    try {
      answers.push(
        () => Promise.reject(new TypeError("fetch failed")),
        async () => new Response("Bad gateway", { status: 502 }),
        async () => new Response(null, { status: 302, headers: { Location: "https://evil.test" } }),
        async () => new Response("<html>"),
      );
      for (let i = 0; i < 4; i++) expect(await attempt()).toBe(503);

      answers.push(async () => Response.json(keySet));
      expect(await attempt()).toBe(200);
      expect(fetching).toHaveBeenCalledTimes(5);
      expect(fetching.mock.calls[4]?.[0]).toMatchObject(new URL(`${team}/cdn-cgi/access/certs`));
      // The keys are here now, so nobody has to fetch them again, not even for a forged token.
      expect(await Promise.all([attempt(), attempt()])).toEqual([200, 200]);
      expect(await attempt(await accessToken({ issuer: team, forged: true }))).toBe(401);
      expect(fetching).toHaveBeenCalledTimes(5);
    } finally {
      fetching.mockRestore();
    }
  });

  it("keeps the newer keys when an earlier fetch takes longer", async () => {
    const team = "https://racing-team.cloudflareaccess.com";
    const answers: ((keys: object) => void)[] = [];
    const fetching = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const keys = await new Promise<object>((resolve) => answers.push(resolve));
      return Object.defineProperty(Response.json(keys), "url", { value: String(url) });
    });
    try {
      const token = await accessToken({ issuer: team });
      const signIn = async () => {
        const headers = { "Cf-Access-Jwt-Assertion": token };
        const request = new Request(`${ORIGIN}/admin/api/items`, { headers });
        const bindings = { ...env, ACCESS_TEAM_DOMAIN: team };
        return (await createApp().fetch(request, bindings, createExecutionContext())).status;
      };
      const [slow, fast] = [signIn(), signIn()];
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1]?.(keySet);
      expect(await fast).toBe(200);
      const retired = keySet.keys.map((key: object) => ({ ...key, kid: "retired" }));
      answers[0]?.({ keys: retired });
      expect(await slow).toBe(200);
      expect(await signIn()).toBe(200);
      expect(fetching).toHaveBeenCalledTimes(2);
    } finally {
      fetching.mockRestore();
    }
  });

  it("honours the development sign-in on localhost only", async () => {
    const dev = { DEV_USER_EMAIL: "owner@example.com" } as Partial<Env>;
    expect((await send("http://localhost:8788/admin/api/items", {}, dev)).status).toBe(200);
    expect((await send("/admin/api/items", {}, dev)).status).toBe(401);
    expect((await send("http://localhost.evil.example/admin/api/items", {}, dev)).status).toBe(401);
  });

  it("refuses writes started by another site", async () => {
    const token = await accessToken();
    const attempt = (headers: Record<string, string>) =>
      send("/admin/api/tokens", {
        method: "POST",
        headers: { "Cf-Access-Jwt-Assertion": token, ...headers },
        body: JSON.stringify({ name: "x", scopes: ["read"] }),
      });
    expect((await attempt({ Origin: ORIGIN, "X-KeepStuff": "1" })).status).toBe(201);
    expect((await attempt({ Origin: "https://evil.example", "X-KeepStuff": "1" })).status).toBe(
      403,
    );
    expect((await attempt({ Origin: ORIGIN })).status).toBe(403);
    expect((await attempt({ "X-KeepStuff": "1" })).status).toBe(403);
  });
});

describe("managing items", () => {
  it("previews a private version and a draft", async () => {
    await publish(agent, "previewed", 0, "one");
    const preview = (type: string, number: number) =>
      owner("POST", "/items/previewed/previews", { type, number });
    expect((await preview("draft", 1)).status).toBe(404);
    const content = await contentOf(agent, "draft");
    await agent.call("PUT", "/items/previewed/draft", { expectedRevision: 0, content });
    for (const type of ["version", "draft"] as const) {
      const { body } = await owner<{ url: string }>("POST", "/items/previewed/previews", {
        type,
        number: 1,
      });
      const token = /^https:\/\/pages\.example\/p\/([^/]+)\/$/.exec(body.url)?.[1] ?? "";
      const claims = await Effect.runPromise(
        verifyPreviewToken(token, "test-key", Date.now() / 1000),
      );
      expect(claims).toMatchObject({ itemId: "previewed", target: { type, number: 1 } });
    }
    expect((await preview("version", 5)).status).toBe(404);
    expect(await preview("draft", 2)).toMatchObject({
      status: 409,
      body: { error: { code: "DRAFT_CONFLICT", details: { currentRevision: 1 } } },
    });
  });

  it("restores an old version", async () => {
    await publish(agent, "restorable", 0, "one");
    await publish(agent, "restorable", 1, "two");
    const { body } = await owner("POST", "/items/restorable/versions/1/restore", {
      expectedVersion: 2,
    });
    expect(body).toMatchObject({ version: 3 });
    const versions = [{ version: 3 }, { version: 2 }, { version: 1 }];
    expect(body).toMatchObject({ item: { title: "one", latestVersion: 3, versions } });
    expect((await owner("GET", "/items/restorable")).body).toMatchObject({
      title: "one",
      latestVersion: 3,
    });
  });

  it("changes the tags, but not over a change that the owner has not seen", async () => {
    await publish(agent, "tagged", 0, "one");
    const set = (tags: string[], expectedTags: string[], env = {}) =>
      owner("PUT", "/items/tagged/tags", { tags, expectedTags }, env);
    const { status, body } = await set([" css ", "ai", "css"], []);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      journalPending: false,
      item: { latestVersion: 1, tags: ["ai", "css"], tagsRecord: { version: 1 } },
    });
    expect((await set(["html"], [])).status).toBe(409);
    expect((await set([""], ["ai", "css"])).status).toBe(422);
    expect((await set(["html"], ["ai", "css"], { MAINTENANCE: "true" })).status).toBe(503);
    expect((await owner("PUT", "/items/unknown/tags", { tags: [], expectedTags: [] })).status).toBe(
      404,
    );
    // The CLI reads the tags to publish the next version with.
    expect((await agent.call("GET", "/items/tagged")).body).toMatchObject({ tags: ["ai", "css"] });
    expect((await agent.call("PUT", "/items/tagged/tags", {})).status).toBe(404);
  });

  it("renames a tag on all pages, and tells how to undo it", async () => {
    await publish(agent, "first", 0, "one");
    await publish(agent, "second", 0, "two");
    await owner("PUT", "/items/first/tags", { tags: ["Old", "old"], expectedTags: [] });
    await owner("PUT", "/items/second/tags", { tags: ["Old"], expectedTags: [] });
    const names = { from: "Old", to: "old" };
    const rename = (change: object, env = {}) => {
      const input = { ...names, pages: ["first", "second"], publicPages: [], merges: true };
      return owner("POST", "/tags/rename", { ...input, ...change }, env);
    };
    expect((await rename({ to: " Old " })).status).toBe(422);
    expect((await rename({ to: " " })).status).toBe(422);
    expect((await rename({ pages: ["first"] })).status).toBe(409);
    expect((await rename({ merges: false })).status).toBe(409);
    expect((await rename({ publicPages: ["first"] })).status).toBe(409);
    expect((await rename({}, { MAINTENANCE: "true" })).status).toBe(503);
    expect((await agent.call("POST", "/tags/rename", {})).status).toBe(404);

    const { status, body } = await rename({});
    expect(status).toBe(200);
    const { ok, journalPending, ...receipt } = body as Record<string, unknown>;
    expect({ ok, journalPending }).toEqual({ ok: true, journalPending: false });
    expect(receipt).toEqual({
      renamedAt: expect.any(String),
      pages: [
        { id: "first", version: 1, draftRevision: 0, isPublic: false, tags: "merged" },
        { id: "second", version: 1, draftRevision: 0, isPublic: false, tags: "renamed" },
      ],
    });
    expect((await agent.call("GET", "/items/second")).body).toMatchObject({ tags: ["old"] });
    const undone = await owner("POST", "/tags/rename/undo", { ...names, ...receipt });
    expect(undone.body).toEqual({ ok: true, pages: ["first", "second"], journalPending: false });
    expect((await agent.call("GET", "/items/first")).body).toMatchObject({ tags: ["Old", "old"] });
  });

  it("deletes only what the owner saw", async () => {
    await publish(agent, "deletable", 0, "one");
    await publish(agent, "deletable", 1, "two");
    const stale = { expectedVersion: 1, expectedDraftRevision: 0 };
    expect((await owner("DELETE", "/items/deletable", stale)).status).toBe(409);
    const current = { expectedVersion: 2, expectedDraftRevision: 0 };
    expect((await owner("DELETE", "/items/deletable", current)).status).toBe(200);
    expect((await owner("GET", "/items/deletable")).status).toBe(410);
    const preview = (type: string) =>
      owner("POST", "/items/deletable/previews", { type, number: 1 });
    expect((await preview("version")).status).toBe(404);
    expect((await preview("draft")).status).toBe(410);
    expect((await publish(agent, "deletable", 2, "three")).status).toBe(410);
    const { body } = await agent.call<{ deletions: unknown[] }>("GET", "/deletions");
    expect(body.deletions).toMatchObject([{ record: { itemId: "deletable" }, purgedAt: null }]);
  });
});

describe("the system", () => {
  it("rebuilds only during maintenance, when only a restore may write", async () => {
    const closed = { MAINTENANCE: "true" };
    expect((await owner("POST", "/system/rebuild")).status).toBe(403);
    const deletion = { expectedVersion: 1, expectedDraftRevision: 0 };
    // Not even an item that is named like a part of the API that stays open.
    for (const id of ["some-item", "tokens", "rebuild"]) {
      expect((await owner("DELETE", `/items/${id}`, deletion, closed)).status, id).toBe(503);
    }
    // What a restore brought back can be hidden before anyone sees it, but not shared.
    const share = { visibility: "public", expectedVersion: 1 };
    expect((await owner("PUT", "/items/some-item/sharing", share, closed)).status).toBe(503);
    const hide = { visibility: "private" };
    expect((await owner("PUT", "/items/some-item/sharing", hide, closed)).status).toBe(404);
    // Importing a backup needs a token, which an empty database does not have yet.
    const tokenInput = { name: "restore", scopes: ["restore"] };
    expect((await owner("POST", "/tokens", tokenInput, closed)).status).toBe(201);
    let cursor: string | null = null;
    const phases = new Set<string>();
    do {
      const query: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const step: { status: number; body: { phase: string; nextCursor: string | null } } =
        await owner("POST", `/system/rebuild${query}`, undefined, closed);
      expect(step.status).toBe(200);
      phases.add(step.body.phase);
      cursor = step.body.nextCursor;
    } while (cursor);
    const expected = ["revocations", "deletions", "versions", "tags", "sharing", "files"];
    expect([...phases]).toEqual(expected);
  });

  it("takes the first one of a repeated parameter in a write as well", async () => {
    const closed = { MAINTENANCE: "true" };
    const { body } = await owner("POST", "/system/rebuild", undefined, closed);
    const cursor = encodeURIComponent(String(body.nextCursor));
    const path = `/system/rebuild?cursor=${cursor}&cursor=nonsense`;
    expect((await owner("POST", path, undefined, closed)).status).toBe(200);
  });

  it("names a damaged journal record to the owner and in the log", async () => {
    const closed = { MAINTENANCE: "true" };
    const key = "journal/deletions/damaged.json";
    await env.BUCKET.put(key, "{");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const rebuild = (query: string) =>
        owner("POST", `/system/rebuild${query}`, undefined, closed);
      // The first step handles the revoked tokens, and the second one the deletions.
      const { nextCursor } = (await rebuild("")).body;
      const { status, body } = await rebuild(`?cursor=${encodeURIComponent(String(nextCursor))}`);
      const message = `Journal record ${key} is not readable`;
      expect([status, body]).toEqual([500, { ok: false, error: { code: "INTERNAL", message } }]);
      expect(log).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: "INTERNAL", error: expect.stringContaining(message) }),
      );
    } finally {
      log.mockRestore();
      await env.BUCKET.delete(key);
    }
  });

  it("reports status, backups and scheduled work", async () => {
    await agent.call("POST", "/backups");
    const { body } = await owner("GET", "/system");
    expect(body).toMatchObject({ maintenance: false, pendingRecords: 0 });
    expect(body.lastBackupAt).toMatch(/Z$/);
    // Only a cleanup that succeeds takes this back.
    await env.DB.prepare(
      "INSERT INTO system_state (key, value) VALUES ('cleanup_problem', 'FAILED')",
    ).run();
    for (const cron of ["0 * * * *", "30 19 * * *"]) {
      const controller = createScheduledController({ cron, scheduledTime: new Date() });
      await worker.scheduled(controller, env);
    }
    const after = await owner("GET", "/system");
    expect(after.body).toMatchObject({ cleanupProblem: null, missingFiles: 0 });
    expect(after.body.lastMaintenanceAt).toMatch(/Z$/);
  });

  describe("when R2 fails during the daily cleanup", () => {
    /** R2 as it is while `fails` says so, for the listing of the versions in the journal. */
    const cleanUpWith = async (message: string, fails: (attempt: number) => boolean) => {
      let attempts = 0;
      const list: R2Bucket["list"] = async (options) => {
        if (options?.prefix === "journal/versions/" && fails(++attempts)) throw new Error(message);
        return env.BUCKET.list(options);
      };
      const BUCKET = new Proxy(env.BUCKET, {
        get(target, property) {
          if (property === "list") return list;
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const cron = "30 19 * * *";
      const controller = createScheduledController({ cron, scheduledTime: new Date() });
      const log = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const error = await worker.scheduled(controller, { ...env, BUCKET }).then(
          () => null,
          (reason: unknown) => String(reason),
        );
        const { cleanupProblem } = (await owner("GET", "/system")).body;
        return { attempts, error, cleanupProblem, warnings: log.mock.calls.flat() };
      } finally {
        log.mockRestore();
      }
    };
    const OUTAGE = "list: We encountered an internal error. Please try again. (10001)";

    it("starts over, and has nothing to report once that works", async () => {
      const result = await cleanUpWith(OUTAGE, (attempt) => attempt === 1);
      expect(result).toMatchObject({ error: null, cleanupProblem: null });
      expect(result.attempts).toBeGreaterThan(1);
      expect(result.warnings).toEqual([
        { event: "storage_unavailable", error: expect.stringContaining("(10001)") },
      ]);
    });

    it("does not repeat what would fail again, and reports it until a cleanup succeeds", async () => {
      const result = await cleanUpWith("list: Access denied. (10003)", () => true);
      expect(result).toMatchObject({ attempts: 1, cleanupProblem: "FAILED", warnings: [] });
      expect(result.error).toContain("(10003)");
      expect(await cleanUpWith(OUTAGE, () => false)).toMatchObject({ cleanupProblem: null });
    });

    it("gives up after three more attempts", { timeout: 40_000 }, async () => {
      const result = await cleanUpWith(OUTAGE, () => true);
      expect(result).toMatchObject({ attempts: 4, cleanupProblem: "FAILED" });
      expect(result.error).toContain("(10001)");
      expect(await cleanUpWith(OUTAGE, () => false)).toMatchObject({ cleanupProblem: null });
    });
  });

  it("marks every API answer as not cacheable", async () => {
    const signedIn = { headers: { "Cf-Access-Jwt-Assertion": await accessToken() } };
    for (const [path, init, status] of [
      ["/api/v1/items", {}, 401],
      ["/admin/api/items", {}, 401],
      ["/admin/api/items", signedIn, 200],
    ] as const) {
      const response = await send(path, init);
      expect(response.status).toBe(status);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
  });
});
