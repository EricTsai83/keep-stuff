import {
  applyD1Migrations,
  createExecutionContext,
  createScheduledController,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { verifyPreviewToken } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as JoseError from "effect/jose/JoseError";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { type AccessKeys, remoteAccessKeys } from "../src/auth/access.ts";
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

  it("protects the UI itself and stays closed when Access is not configured", async () => {
    expect((await send("/")).status).toBe(401);
    const page = await withToken(await accessToken(), "/artifact/lesson");
    expect(page.status).toBe(200);
    expect(page.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("Content-Security-Policy")).toContain(
      "frame-src https://pages.example",
    );
    const unset = { ACCESS_AUD: "" };
    expect((await withToken(await accessToken(), "/", unset)).status).toBe(401);
  });

  it("opens only the public pages to everyone", async () => {
    for (const path of ["/a/x-1/", "/a/x-1/versions.json", "/explore/", "/_keepstuff/site.css"]) {
      expect(await (await send(path)).text()).toBe(`public ${path}`);
    }
    // Everything else needs a sign-in, however close it looks.
    for (const path of [
      "/",
      "/ab/x",
      "/explorer",
      "/A/x/",
      "/items/x",
      "/artifact/x",
      "/assets/index.js",
    ]) {
      expect((await send(path)).status, path).toBe(401);
    }
    expect((await send("/a/x-1/", { method: "POST" })).status).toBe(401);
  });

  it("answers plain HTTP only with a redirect", async () => {
    const plain = ORIGIN.replace("https:", "http:");
    for (const path of ["/", "/a/x-1/v/1/", "/api/v1/items?limit=1"]) {
      const response = await send(plain + path, { redirect: "manual" });
      expect(response.status).toBe(308);
      expect(response.headers.get("Location")).toBe(ORIGIN + path);
    }
    expect((await send("/explore/")).headers.get("Strict-Transport-Security")).toMatch(/max-age/);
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

  // Not the same as a reader who leaves: the Worker does not end the program of a request then.
  it("stops fetching Cloudflare's keys when the program that needs them is interrupted", async () => {
    let signal: AbortSignal | null | undefined;
    const fetching = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      signal = init?.signal;
      return new Promise(() => {});
    });
    try {
      const keys = remoteAccessKeys("https://slow-team.cloudflareaccess.com");
      const waiting = Effect.runFork(keys.resolve({ algorithm: "RS256" }));
      await vi.waitFor(() => expect(signal).toBeDefined());
      await Effect.runPromise(Fiber.interrupt(waiting));
      expect(signal?.aborted).toBe(true);
    } finally {
      fetching.mockRestore();
    }
  });

  it("lets browsers keep hashed assets, but never the fallback page under their name", async () => {
    const token = await accessToken();
    const open = async (path: string, type: string) => {
      const answer = async () => new Response("x", { headers: { "Content-Type": type } });
      const assets = { ASSETS: { fetch: answer } as never };
      const response = await withToken(token, path, assets);
      return response.headers.get("Cache-Control") ?? "";
    };
    expect(await open("/assets/index-a1b2.js", "text/javascript")).toContain("immutable");
    expect(await open("/assets/index-gone.js", "text/html; charset=utf-8")).not.toContain("immu");
    expect(await open("/", "text/html")).not.toContain("immutable");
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
    const missing = { type: "version", number: 5 };
    expect((await owner("POST", "/items/previewed/previews", missing)).status).toBe(404);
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

  it("deletes only what the owner saw", async () => {
    await publish(agent, "deletable", 0, "one");
    await publish(agent, "deletable", 1, "two");
    const stale = { expectedVersion: 1, expectedDraftRevision: 0 };
    expect((await owner("DELETE", "/items/deletable", stale)).status).toBe(409);
    const current = { expectedVersion: 2, expectedDraftRevision: 0 };
    expect((await owner("DELETE", "/items/deletable", current)).status).toBe(200);
    expect((await owner("GET", "/items/deletable")).status).toBe(410);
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
    expect([...phases]).toEqual(["revocations", "deletions", "versions", "sharing", "files"]);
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
    for (const cron of ["0 * * * *", "30 19 * * *"]) {
      const controller = createScheduledController({ cron, scheduledTime: new Date() });
      await worker.scheduled(controller, env);
    }
    const after = await owner("GET", "/system");
    expect(after.body).toMatchObject({ cleanupProblem: null, missingFiles: 0 });
    expect(after.body.lastMaintenanceAt).toMatch(/Z$/);
  });

  it("marks every API answer as not cacheable", async () => {
    for (const path of ["/api/v1/items", "/admin/api/items"]) {
      const response = await send(path);
      expect(response.status).toBe(401);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }
  });
});
