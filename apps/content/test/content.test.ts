import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { sha256Hex, signPreviewToken } from "@keepstuff/core";
import {
  asGuest,
  deleteItem,
  publishVersion,
  putBlob,
  type Store,
  saveDraft,
  saveThumbnail,
  setSharing,
  storeLayer,
} from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { warmUp } from "../src/warm-up.ts";

const ORIGIN = "https://pages.example";
const SITE = "https://site.example";
const actor = { workspaceId: "default", name: "eric" };

const fetchFrom = (origin: string) => (path: string, init?: RequestInit) =>
  exports.default.fetch(new Request(origin + path, { redirect: "manual", ...init }));
const inStore = <A, E>(operation: Effect.Effect<A, E, Store>) =>
  Effect.runPromise(Effect.provide(operation, storeLayer(env)));
/** The content host, with author-made pages. */
const get = fetchFrom(ORIGIN);
/** The site, as the website passes it on. */
const getSite = fetchFrom(SITE);

async function upload(text: string) {
  const bytes = new TextEncoder().encode(text);
  const hash = await Effect.runPromise(sha256Hex(bytes));
  await inStore(putBlob(hash, new Response(bytes).body as ReadableStream, bytes.length));
  return hash;
}

async function contentOf(files: Record<string, string>, title = "標題") {
  const refs = [];
  for (const [path, text] of Object.entries(files)) {
    const source = path.startsWith("source:");
    refs.push({
      kind: source ? ("source" as const) : ("site" as const),
      path: path.replace("source:", ""),
      sha256: await upload(text),
    });
  }
  return { title, summary: "摘要", tags: ["標籤"], files: refs };
}

async function publish(
  id: string,
  expectedVersion: number,
  files: Record<string, string>,
  title?: string,
) {
  const content = await contentOf(files, title);
  await inStore(publishVersion(actor, id, { expectedVersion, content }));
}

const share = (id: string, visibility: "link" | "public", expectedVersion = 1) =>
  inStore(setSharing(actor, id, { visibility, expectedVersion })).then((s) => s.shareKey ?? "");

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  await publish("lesson", 0, {
    "index.html": "<h1>v1</h1>",
    "assets/app.js": "export const n = 1",
    "sub/index.html": "sub",
    "圖 片.txt": "0123456789",
    "empty.txt": "",
    "source:App.tsx": "secret",
  });
  await share("lesson", "public");
});

describe("fixed versions", () => {
  it("serves files with their type, policy and validator", async () => {
    const response = await get("/a/lesson/v/1/");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<h1>v1</h1>");
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
    const policy = response.headers.get("Content-Security-Policy") ?? "";
    expect(policy).toContain(`connect-src ${ORIGIN}/a/lesson/v/1/;`);
    expect(policy).toContain(`frame-ancestors ${SITE} https:`);
    expect(policy).toMatch(/sandbox allow-scripts(?!.*allow-same-origin)/);

    const script = await get("/a/lesson/v/1/assets/app.js");
    expect(script.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("keeps a page next to others from taking the focus, and changes nothing else in it", async () => {
    const whole = `<!doctype html><title>x</title>${"字".repeat(2000)}`;
    const files = {
      "index.html": whole,
      "bare.html": "<header>x</header>",
      "bom.html": `\uFEFF<!-- a --> ${whole}`,
      "head.html": `<!--${"a".repeat(5000)}--><!doctype html>\n<html lang="en"><!-- b --><head data-a="x > y"><!-- c --><title>x</title>`,
    };
    // Nothing goes into a page whose start says too little. It would look different.
    const left = {
      "long.html": `<!--${"a".repeat(20_000)}--><!doctype html><title>x</title>`,
      "odd.html": '<html data-a="><p>some text',
    };
    await publish("calm", 0, { ...files, ...left, "a.css": "x" });
    const own = `/a/${await share("calm", "link")}/v/1/`;
    const read = async (path: string, use = "iframe") =>
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await (await get(path, { headers: { "Sec-Fetch-Dest": use } })).arrayBuffer(),
      );
    const script = /<script>.*?<\/script>/;
    for (const [path, content] of Object.entries(files)) {
      const page = await read(`/calm${own}${path}`);
      expect(page.replace(script, ""), path).toBe(content);
      expect(page.search(script), path).toBe(Math.max(content.indexOf("<title>"), 0));
    }
    for (const [path, content] of Object.entries(left)) {
      expect(await read(`/still${own}${path}`), path).toBe(content);
    }
    expect(await read(own)).toBe(whole);
    expect(await read(`/calm${own}`, "empty")).toBe(whole); // Fetched by the page itself.
    expect(await read(`/calm${own}a.css`)).toBe("x");
    const etags = await Promise.all(
      ["", "/calm", "/still"].map(async (way) =>
        (await get(way + own, { headers: { Accept: "text/html" } })).headers.get("ETag"),
      ),
    );
    expect(new Set(etags).size).toBe(3);
    // What the page leads to, and what it may load, is there too.
    const folder = await get(`/calm${own.slice(0, -1)}`, { redirect: "manual" });
    expect(folder.headers.get("Location")).toBe(`/calm${own}`);
    const policy = (await get(`/calm${own}`)).headers.get("Content-Security-Policy");
    expect(policy).toContain(`img-src ${ORIGIN}/calm${own} `);
    const indexed = `/a/${await share("calm", "public")}/v/1/manifest.json`;
    for (const [way, tag] of Object.entries({
      "": null,
      "/calm": "noindex",
      "/still": "noindex",
    })) {
      expect((await get(way + indexed)).headers.get("X-Robots-Tag"), way).toBe(tag);
    }
  });

  it("resolves folders and encoded names", async () => {
    expect(await (await get("/a/lesson/v/1/sub/")).text()).toBe("sub");
    expect(await (await get(`/a/lesson/v/1/${encodeURIComponent("圖 片.txt")}`)).text()).toBe(
      "0123456789",
    );
  });

  it("sends nothing again that a browser still has", async () => {
    const etag = (await get("/a/lesson/v/1/")).headers.get("ETag") ?? "";
    for (const value of [etag, `W/${etag}`, `"x", ${etag}`]) {
      const response = await get("/a/lesson/v/1/", { headers: { "If-None-Match": value } });
      expect(response.status).toBe(304);
    }
    expect((await get("/a/lesson/v/1/", { headers: { "If-None-Match": '"x"' } })).status).toBe(200);
  });

  it.each([
    ["bytes=2-4", 206, "234", "bytes 2-4/10"],
    ["bytes=7-", 206, "789", "bytes 7-9/10"],
    ["bytes=-2", 206, "89", "bytes 8-9/10"],
    ["bytes=5-100", 206, "56789", "bytes 5-9/10"],
    ["bytes=10-", 416, "", "bytes */10"],
    ["bytes=4-2", 200, "0123456789", null],
    ["bytes=0-1,3-4", 200, "0123456789", null],
  ])("answers Range %s", async (range, status, body, contentRange) => {
    const path = `/a/lesson/v/1/${encodeURIComponent("圖 片.txt")}`;
    const response = await get(path, { headers: { Range: range } });
    expect(response.status).toBe(status);
    expect(await response.text()).toBe(body);
    expect(response.headers.get("Content-Range")).toBe(contentRange);
  });

  it("answers HEAD without a body, also when there is nothing to see", async () => {
    for (const [url, status, overrides] of [
      [`${SITE}/explore/index.json`, 200, {}],
      [`${ORIGIN}/a/nothing/v/1/`, 404, {}],
      [`${ORIGIN}/a/lesson/v/1/`, 503, { MAINTENANCE: "true" }],
    ] as const) {
      const request = new Request(url, { method: "HEAD" }) as Parameters<typeof worker.fetch>[0];
      const environment = { ...env, ...overrides } as Env;
      const response = await worker.fetch(request, environment, createExecutionContext());
      expect([url, response.status, response.body]).toEqual([url, status, null]);
    }
  });

  it("answers HEAD and serves empty files", async () => {
    const head = await get("/a/lesson/v/1/", { method: "HEAD" });
    expect(head.headers.get("Content-Length")).toBe("11");
    expect(await head.text()).toBe("");
    expect((await get("/a/lesson/v/1/empty.txt")).status).toBe(200);
  });
});

describe("share links", () => {
  it("says what the latest version is, and lists all of them", async () => {
    await publish("moving", 0, { "index.html": "one" }, "第一版");
    const key = await share("moving", "link");
    await publish("moving", 1, { "index.html": "two" }, "第二版");
    const response = await getSite(`/a/moving/latest.json?sk=${key}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(await response.json()).toMatchObject({
      id: "moving",
      visibility: "link",
      version: 2,
      title: "第二版",
      publishedAt: expect.stringMatching(/Z$/),
      shareUrl: `https://site.example/a/moving?sk=${key}`,
      versionUrl: `${ORIGIN}/a/${key}/v/2/`,
      manifestUrl: `${ORIGIN}/a/${key}/v/2/manifest.json`,
    });

    const { latestVersion, versions } = await (
      await getSite(`/a/moving/versions.json?sk=${key}`)
    ).json<{
      latestVersion: number;
      versions: { version: number; publishedAt: string; url: string }[];
    }>();
    expect(latestVersion).toBe(2);
    expect(versions[1]).toMatchObject({ version: 1, url: `${ORIGIN}/a/${key}/v/1/` });
    expect(versions[0]?.publishedAt).toMatch(/Z$/);
    expect(await (await get(`/a/${key}/v/1/`)).text()).toBe("one");
  });

  it("asks for the key, and never says that only the key is missing", async () => {
    await publish("locked", 0, { "index.html": "x" });
    const key = await share("locked", "link");
    expect((await getSite(`/a/locked/latest.json?sk=${key}&utm_source=chat`)).status).toBe(200);
    const unknown = await (await getSite("/a/unknown/latest.json")).text();
    for (const query of ["", "?sk=", "?sk=wrong"]) {
      const path = `/a/locked/latest.json${query}`;
      const response = await getSite(path);
      expect(response.status, path).toBe(404);
      expect(await response.text(), path).toBe(unknown);
    }
  });

  it("also knows links from before the key was in the query", async () => {
    await publish("older", 0, { "index.html": "x" });
    const key = await share("older", "link");
    const latest = await (await getSite(`/a/${key}/latest.json`)).json();
    expect(latest).toMatchObject({ shareUrl: `https://site.example/a/older?sk=${key}` });
    // Tabs that were open before the change keep asking here.
    expect((await getSite(`/a/${key}/versions.json`)).status).toBe(200);
  });

  it("adds the trailing slash relative links depend on", async () => {
    expect((await get("/a/lesson/v/1")).headers.get("Location")).toBe("/a/lesson/v/1/");
  });
});

describe("lists", () => {
  it("contains public items only", async () => {
    await publish("hidden-link", 0, { "index.html": "x" });
    const key = await share("hidden-link", "link");
    await publish("hidden-private", 0, { "index.html": "x" });
    const text = await (await getSite("/explore/index.json")).text();
    expect(JSON.parse(text).items.map((item: { id: string }) => item.id)).toContain("lesson");
    expect(text).not.toContain(key);
    expect(text).not.toContain("hidden-");
  });

  it("has a picture for everyone only while the page is public", async () => {
    const list = async () => {
      const { items } = await (await getSite("/explore/index.json")).json<{
        items: { id: string; thumbnailUrl?: string }[];
      }>();
      return items.find(({ id }) => id === "pictured");
    };
    await publish("pictured", 0, { "index.html": "x" });
    await share("pictured", "public");
    expect(await list()).not.toHaveProperty("thumbnailUrl");
    const job = { itemId: "pictured", type: "version", number: 1 } as const;
    await inStore(saveThumbnail(job, new TextEncoder().encode("picture").buffer as ArrayBuffer));
    const url = (await list())?.thumbnailUrl ?? "";
    expect(url).toMatch(/^https:\/\/pages\.example\/t\/pictured\/[\w-]+\.webp$/);

    const path = url.slice(ORIGIN.length);
    const response = await get(path);
    expect(await response.text()).toBe("picture");
    expect(response.headers.get("Content-Type")).toBe("image/webp");
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
    const headers = { "If-None-Match": response.headers.get("ETag") ?? "" };
    expect((await get(path, { headers })).status).toBe(304);
    expect((await getSite(path)).status).toBe(404);
    expect((await get("/t/pictured/other.webp")).status).toBe(404);

    await share("pictured", "link");
    expect((await get(path, { headers })).status).toBe(404);
  });

  it("describes a version without its source files", async () => {
    const response = await get("/a/lesson/v/1/manifest.json");
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({ id: "lesson", version: 1, tags: ["標籤"] });
    expect(text).not.toContain("App.tsx");
    const etag = response.headers.get("ETag") ?? "";
    const again = await get("/a/lesson/v/1/manifest.json", { headers: { "If-None-Match": etag } });
    expect(again.status).toBe(304);
  });
});

describe("what readers cannot see", () => {
  it("answers identically for unknown, private, withdrawn and deleted pages", async () => {
    await publish("private-one", 0, { "index.html": "x" });
    await publish("deleted-one", 0, { "index.html": "x" });
    await share("deleted-one", "public");
    await inStore(
      deleteItem(actor, "deleted-one", { expectedVersion: 1, expectedDraftRevision: 0 }),
    );
    await publish("stopped-one", 0, { "index.html": "x" });
    await share("stopped-one", "public");
    const etag = (await get("/a/stopped-one/v/1/")).headers.get("ETag") ?? "";
    await inStore(setSharing(actor, "stopped-one", { visibility: "private" }));
    // A browser that cached the page asks again and must be refused.
    const cached = await get("/a/stopped-one/v/1/", { headers: { "If-None-Match": etag } });
    expect(cached.status).toBe(404);

    const bodies = new Set<string>();
    for (const id of ["unknown", "private-one", "deleted-one", "stopped-one"]) {
      for (const [from, rest] of [
        [getSite, "latest.json"],
        [getSite, "versions.json"],
        [get, "v/1/"],
        [get, "v/1/manifest.json"],
      ] as const) {
        const response = await from(`/a/${id}/${rest}`);
        expect(response.status).toBe(404);
        bodies.add(await response.text());
      }
    }
    expect(bodies.size).toBe(1);
  });

  it.each([
    "/a/lesson/v/1/App.tsx",
    "/a/lesson/v/2/",
    "/a/lesson/v/0/",
    "/a/lesson/v/1/%E0%A4%A",
    "/a/lesson/v/1/..%2f..%2fsecret",
    "/a/LESSON/v/1/",
    "/journal/versions/lesson/00000001.json",
    "/blobs/x",
    "/admin",
  ])("does not serve %s", async (path) => {
    expect((await get(path)).status).toBe(404);
  });

  it("never serves author-made files from the site, where the owner is signed in", async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 60;
    const target = { type: "version" as const, number: 1 };
    const token = await Effect.runPromise(
      signPreviewToken({ itemId: "lesson", target, expiresAt }, "test-key"),
    );
    for (const path of [`/a/lesson/v/1/`, `/a/lesson/v/1/assets/app.js`, `/p/${token}/`]) {
      expect((await get(path)).status, path).toBe(200);
      expect((await getSite(path)).status, path).toBe(404);
    }
    for (const path of [
      "/a/lesson/latest.json",
      "/a/lesson/versions.json",
      "/explore/index.json",
    ]) {
      expect((await getSite(path)).status, path).toBe(200);
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it("accepts only reads", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await get("/a/lesson/v/1/", { method })).status).toBe(405);
    }
  });
});

describe("author previews", () => {
  const later = Math.floor(Date.now() / 1000) + 60;
  const sign = (itemId: string, type: "draft" | "version", number: number, expiresAt = later) =>
    Effect.runPromise(
      signPreviewToken({ itemId, target: { type, number }, expiresAt }, "test-key"),
    );

  it("shows private versions and drafts, framed only by the management UI", async () => {
    await publish("peek", 0, { "index.html": "private page", "a.css": "x" });
    const response = await get(`/p/${await sign("peek", "version", 1)}/`);
    expect(await response.text()).toBe("private page");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
    const policy = response.headers.get("Content-Security-Policy");
    expect(policy).toContain(`frame-ancestors ${SITE}`);
    expect(policy).not.toContain("https:;");

    const content = await contentOf({ "index.html": "draft page" });
    await inStore(saveDraft(actor, "peek", { expectedRevision: 0, baseVersion: 1, content }));
    const draft = `/p/${await sign("peek", "draft", 1)}/`;
    expect(await (await get(draft)).text()).toBe("draft page");
    // A part that was never there is not a reason to look for another draft.
    expect(await (await get(`${draft}none.html`)).text()).not.toContain("replaced.js");

    await inStore(saveDraft(actor, "peek", { expectedRevision: 1, baseVersion: 1, content }));
    const replaced = await get(draft);
    expect(replaced.status).toBe(404);
    expect(replaced.headers.get("Cache-Control")).toBe("no-store");
    const text = await replaced.text();
    expect(text).toContain("This draft has been replaced");
    expect(text).toContain("replaced.js");
  });

  it("refuses expired, forged and mismatched tokens", async () => {
    const forged = await Effect.runPromise(
      signPreviewToken(
        { itemId: "lesson", target: { type: "version", number: 1 }, expiresAt: later },
        "another-key",
      ),
    );
    const tokens = [
      await sign("lesson", "version", 1, 1),
      await sign("lesson", "version", 9),
      await sign("lesson", "draft", 1),
      forged,
      "x.y",
    ];
    for (const token of tokens) expect((await get(`/p/${token}/`)).status).toBe(404);
    expect((await get(`/p/${await sign("lesson", "version", 1)}/App.tsx`)).status).toBe(404);
  });
});

const open = async (url: string, bindings: Env) => {
  const context = createExecutionContext();
  const request = new Request(url, { redirect: "manual" }) as Parameters<typeof worker.fetch>[0];
  const response = await worker.fetch(request, bindings, context);
  await waitOnExecutionContext(context);
  return response;
};

describe("previews of a guest", () => {
  const HOUR = 3_600_000;

  /** Somebody whose trial ends in so many hours, with one page. */
  async function guest(id: string, itemId: string, text: string, hours = 1) {
    const at = (offset: number) => new Date(Date.now() + offset * HOUR).toISOString();
    const [start, end] = [at(hours - 24), at(hours)];
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO "user" VALUES (?1, '', ?1, 1, NULL, ?2, ?2)`).bind(id, start),
      env.DB.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?1, 'Guest', ?2)").bind(
        id,
        start,
      ),
      env.DB.prepare(
        "INSERT INTO guests (workspace_id, user_id, person, started_at, ends_at) VALUES (?1, ?1, ?1, ?2, ?3)",
      ).bind(id, start, end),
    ]);
    const as = <A, E>(operation: Effect.Effect<A, E, Store>) =>
      inStore(asGuest({ id, endsAt: end })(operation));
    const bytes = new TextEncoder().encode(text);
    const sha256 = await Effect.runPromise(sha256Hex(bytes));
    await as(putBlob(sha256, new Response(bytes).body as ReadableStream, bytes.length));
    const files = [{ kind: "site" as const, path: "index.html", sha256 }];
    const content = { title: "Theirs", summary: "", tags: [], files };
    await as(
      publishVersion({ workspaceId: id, name: "guest" }, itemId, { expectedVersion: 0, content }),
    );
  }
  const sign = (itemId: string, guest?: string) =>
    Effect.runPromise(
      signPreviewToken(
        {
          itemId,
          target: { type: "version", number: 1 },
          expiresAt: Math.floor(Date.now() / 1000) + 60,
          ...(guest && { guest }),
        },
        "test-key",
      ),
    );

  it("open with their own address, and with no other", async () => {
    await guest("ann", "sketch", "<p>made in a trial</p>");
    const response = await get(`/p/${await sign("sketch", "ann")}/`);
    expect(await response.text()).toBe("<p>made in a trial</p>");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Security-Policy")).toContain(`frame-ancestors ${SITE};`);
    expect((await get(`/p/${await sign("sketch")}/`)).status).toBe(404);
    expect((await get("/a/sketch/v/1/")).status).toBe(404);
    // Not even if it somehow were shared.
    await env.DB.prepare(
      "UPDATE items SET visibility = 'public', public_id = 'key-of-ann' WHERE id = 'sketch'",
    ).run();
    for (const name of ["sketch", "key-of-ann"]) {
      expect((await get(`/a/${name}/v/1/`)).status).toBe(404);
    }
  });

  it("never show what the owner or somebody else has", async () => {
    await publish("of-the-owner", 0, { "index.html": "of the owner" });
    await guest("bob", "bobs", "of Bob");
    await guest("cat", "cats", "of Cat");
    for (const [id, as] of [
      ["of-the-owner", "bob"],
      ["cats", "bob"],
      ["bobs", "cat"],
      ["bobs", undefined],
    ] as const) {
      expect((await get(`/p/${await sign(id, as)}/`)).status, `${id} as ${as}`).toBe(404);
    }
    const text = async (id: string, as?: string) => (await get(`/p/${await sign(id, as)}/`)).text();
    expect(await text("of-the-owner")).toBe("of the owner");
    expect(await text("cats", "cat")).toBe("of Cat");
  });

  it("stop with the trial, even before anything is deleted, but not for a member", async () => {
    await guest("dan", "late", "still there", 1);
    const path = `/p/${await sign("late", "dan")}/`;
    expect((await get(path)).status).toBe(200);
    const past = new Date(Date.now() - 1000).toISOString();
    const set = (column: string, value: string) =>
      env.DB.prepare(`UPDATE guests SET ${column} = ? WHERE workspace_id = 'dan'`)
        .bind(value)
        .run();
    await set("ends_at", past);
    // Not from a copy near the reader either.
    expect((await get(path)).status).toBe(404);
    await set("role", "member");
    expect((await get(path)).status).toBe(200);
  });

  it("are limited, and not there without a limit", async () => {
    await guest("eve", "busy", "busy");
    const url = `${ORIGIN}/p/${await sign("busy", "eve")}/`;
    const asked: string[] = [];
    const limit = async ({ key }: { key: string }) => {
      asked.push(key);
      return { success: false };
    };
    const full = await open(url, { ...env, TRIAL_RATE: { limit } as unknown as RateLimit });
    expect(full.status).toBe(503);
    expect(asked).toEqual(["eve"]);
    const none = { ...env, TRIAL_RATE: undefined } as unknown as Env;
    expect((await open(url, none)).status).toBe(404);
  });
});

describe("outages", () => {
  it("says unavailable, never not found, when storage fails", async () => {
    const brokenDb = {
      ...env,
      DB: {
        prepare: () => {
          throw new Error("down");
        },
      } as never,
    };
    const brokenBucket = { ...env, BUCKET: { get: async () => null } as never };
    await publish("not-cached", 0, { "index.html": "never opened before" });
    await share("not-cached", "public");
    for (const broken of [brokenDb, brokenBucket]) {
      const response = await open(`${ORIGIN}/a/not-cached/v/1/`, broken);
      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("30");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("stops serving during maintenance", async () => {
    const closed = { ...env, MAINTENANCE: "true" };
    const response = await open(`${ORIGIN}/a/lesson/v/1/`, closed);
    expect(response.status).toBe(503);
    expect(response.headers.get("X-KeepStuff-Maintenance")).toBe("true"); // For release.ts.
  });

  it("reads a file from storage once, but asks the database every time", async () => {
    let reads = 0;
    const bucket = {
      get: (key: string, options?: R2GetOptions) => {
        reads++;
        return env.BUCKET.get(key, options as never);
      },
    };
    const counting = { ...env, BUCKET: bucket as never };
    await publish("cached", 0, { "index.html": "cache me", "big.txt": "x".repeat(1_000_001) });
    await share("cached", "public");
    const url = `${ORIGIN}/a/cached/v/1/`;
    for (let i = 0; i < 3; i++) {
      const response = await open(url, counting);
      expect(await response.text()).toBe("cache me");
      expect(response.headers.get("Content-Length")).toBe("8");
      expect(response.headers.get("Cache-Control")).toBe("no-cache");
      expect(response.headers.get("Content-Security-Policy")).toContain(url);
    }
    expect(reads).toBe(1);

    // Large files and ranges are streamed from storage every time.
    for (let i = 0; i < 2; i++) await (await open(`${url}big.txt`, counting)).arrayBuffer();
    expect(reads).toBe(3);

    await inStore(setSharing(actor, "cached", { visibility: "private" }));
    expect((await open(url, counting)).status).toBe(404);
  });
});

describe("addresses", () => {
  it("moves plain HTTP to HTTPS and answers nothing on other names", async () => {
    const plain = await fetchFrom("http://pages.example")("/a/lesson/v/1/?x=1");
    expect(plain.status).toBe(302);
    expect(plain.headers.get("Location")).toBe(`${ORIGIN}/a/lesson/v/1/?x=1`);
    // The site's own name over HTTP used to count as "not the site", and got author-made files.
    for (const origin of ["http://site.example", "https://other.example"]) {
      for (const path of ["/a/lesson/v/1/", "/a/lesson/latest.json", "/explore/index.json"]) {
        expect((await fetchFrom(origin)(path)).status, origin + path).toBe(404);
      }
    }
  });
});

describe("starting", () => {
  it("warms up with requests that get a real answer, without touching storage", async () => {
    type Incoming = Parameters<typeof worker.fetch>[0];
    const statuses = await warmUp((request, ...rest) => worker.fetch(request as Incoming, ...rest));
    expect(statuses).toEqual([304, 304]);
  });
});
