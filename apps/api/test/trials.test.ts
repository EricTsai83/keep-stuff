import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { sha256Hex, TRIAL, type TrialsStatus, verifyPreviewToken } from "@keepstuff/core";
import {
  cleanUpGuests,
  GUEST_THUMBNAILS_PER_DAY,
  startGuestCleanup,
  startTrial,
  type ThumbnailJob,
} from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { google, type Person, PICTURE, signIn, useGoogle, WEBSITE } from "./google.ts";
import { accessToken, client, inStore, publish as ownerPublish, send } from "./helpers.ts";

useGoogle();

/** Lets everything through unless a test says otherwise, and remembers who asked. */
let limited: (key: string) => boolean;
let asked: string[];
const TRIAL_RATE = {
  limit: async ({ key }: { key: string }) => {
    asked.push(key);
    return { success: !limited(key) };
  },
} as unknown as RateLimit;
const site = { ...google, TRIAL_RATE } as Partial<Env>;
const db = env.DB;

const TABLES = ["version_files", "versions", "draft_files", "drafts", "items", "blobs"];
const keys = async (prefix = "") =>
  (await env.BUCKET.list({ prefix })).objects.map(({ key }) => key);

beforeEach(async () => {
  limited = () => false;
  asked = [];
  for (const table of [...TABLES, "api_tokens", "past_trials", "system_state"]) {
    await db.prepare(`DELETE FROM ${table}`).run();
  }
  // The accounts were erased before, and the guests with them.
  await db.prepare("DELETE FROM workspaces WHERE id <> 'default'").run();
  await env.BUCKET.delete(await keys());
});

type Answer<T = Record<string, unknown>> = { status: number; body: T };
type Failure = { error: { code: string; message: string; details?: { limit?: string } } };

async function visit<T = Record<string, unknown>>(
  headers: Record<string, string>,
  method: string,
  path: string,
  body?: unknown,
  overrides = site,
): Promise<Answer<T>> {
  const init = { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) };
  const response = await send(path, init, overrides);
  return { status: response.status, body: await response.json<T>() };
}

const asOwner = async <T = TrialsStatus>(method: string, path: string, body?: unknown) =>
  visit<T>(
    { "Cf-Access-Jwt-Assertion": await accessToken(), ...WEBSITE },
    method,
    `/admin/api${path}`,
    body,
  );
const open = (seats: number = TRIAL.seats) => asOwner("PUT", "/trials", { isOpen: true, seats });

const ANN: Person = { sub: "g-ann", email: "ann@example.com", name: "Ann Example" };
const BOB: Person = { sub: "g-bob", email: "bob@example.com" };

const errorOf = ({ back }: { back: Response }) =>
  new URL(String(back.headers.get("Location")), "https://manage.example").searchParams.get("error");

/** Somebody who has started a trial, in the browser and with a token for the CLI. */
async function guest(who: Person) {
  const { back, cookie } = await signIn(who, site);
  expect(back.headers.get("Location")).not.toContain("error=");
  const web = <T = Record<string, unknown>>(method: string, path: string, body?: unknown) =>
    visit<T>({ Cookie: cookie, ...WEBSITE }, method, `/admin/api${path}`, body);
  const session = await web<{ guest: { id: string; endsAt: string } }>("GET", "/session");
  const scopes = ["read", "write", "publish"];
  const made = await web<{ token: string }>("POST", "/tokens", { name: "laptop", scopes });
  expect(made.status).toBe(201);
  const headers = { Authorization: `Bearer ${made.body.token}` };
  const cli = <T = Record<string, unknown>>(method: string, path: string, body?: unknown) =>
    visit<T>(headers, method, `/api/v1${path}`, body);
  const upload = async (text: string) => {
    const bytes = new TextEncoder().encode(text);
    const sha256 = await Effect.runPromise(sha256Hex(bytes));
    const init = {
      method: "PUT",
      headers: { ...headers, "Content-Length": String(bytes.length) },
      body: bytes,
    };
    const response = await send(`/api/v1/blobs/${sha256}`, init, site);
    return { sha256, status: response.status, body: await response.json<Failure>() };
  };
  const contentOf = async (html: string) => ({
    title: html.slice(0, 20),
    files: [{ kind: "site", path: "index.html", sha256: (await upload(html)).sha256 }],
  });
  const publish = async (id: string, expectedVersion: number, html: string) =>
    cli<Failure & { version: number; journalPending: boolean }>("POST", `/items/${id}/versions`, {
      expectedVersion,
      content: await contentOf(html),
    });
  const ids = async () =>
    (await web<{ items: { id: string }[] }>("GET", "/items")).body.items.map(({ id }) => id);
  const { id } = session.body.guest;
  /** As if their day had passed a while ago. Returns when it did. */
  const expire = async () => {
    const end = new Date(Date.now() - 40 * 60_000).toISOString();
    await db.prepare("UPDATE guests SET ends_at = ?2 WHERE workspace_id = ?1").bind(id, end).run();
    return end;
  };
  return { id, cookie, headers, session, web, cli, upload, contentOf, publish, ids, expire };
}

const refusal = ({ status, body }: Answer<unknown>) => ({
  status,
  limit: (body as Failure).error?.details?.limit,
});

const cleanUp = () =>
  inStore(
    Effect.flatMap(startGuestCleanup, (cleanup) =>
      cleanUpGuests(cleanup, { ownerEmail: env.OWNER_EMAIL, isCurrent: true }),
    ),
  );
/** What Cloudflare starts every hour. */
const everyHour = (overrides: Partial<Env> = site) =>
  worker.scheduled(createScheduledController({ cron: "0 * * * *", scheduledTime: new Date() }), {
    ...env,
    ...overrides,
  });
const count = async (table: string, where = "true") =>
  (await db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where}`).first<{ n: number }>())
    ?.n;
/** All that belongs to the owner, in the database and in the bucket. */
async function belongings() {
  const rows = async (query: string) => (await db.prepare(query).all()).results;
  const mine = "(SELECT id FROM items WHERE workspace_id = 'default')";
  return [
    await rows("SELECT * FROM items WHERE workspace_id = 'default' ORDER BY id"),
    await rows(`SELECT * FROM versions WHERE item_id IN ${mine} ORDER BY item_id, version`),
    await rows(`SELECT * FROM version_files WHERE item_id IN ${mine} ORDER BY item_id, version`),
    await rows("SELECT * FROM blobs WHERE r2_key GLOB 'blobs/*' ORDER BY sha256"),
    await keys("blobs/"),
    await keys("journal/"),
  ];
}

describe("coming in", () => {
  it("is for nobody but the owner until the owner opens it", async () => {
    expect(errorOf(await signIn(ANN))).toBe("not_allowed");
    expect(errorOf(await signIn(ANN, site))).toBe("not_allowed");
    expect(await count("user")).toBe(0);
    expect(await count("guests")).toBe(0);
    expect((await asOwner("GET", "/trials")).body).toMatchObject({
      isAvailable: true,
      isOpen: false,
      trials: [],
    });

    await open();
    await guest(ANN);
    await asOwner("PUT", "/trials", { isOpen: false, seats: 200 });
    expect(errorOf(await signIn(BOB, site))).toBe("not_allowed");
    // Whoever has started may still come back.
    await signIn(ANN, site).then((again) => expect(errorOf(again)).toBeNull());
  });

  it("does not exist without a limit on what others ask for", async () => {
    const headers = { "Cf-Access-Jwt-Assertion": await accessToken(), ...WEBSITE };
    const { body } = await visit(headers, "GET", "/admin/api/trials", undefined, google);
    expect(body).toMatchObject({ isAvailable: false, isOpen: false });
    const input = { isOpen: true, seats: 5 };
    expect((await visit(headers, "PUT", "/admin/api/trials", input, google)).status).toBe(404);
    const notice = await send("/api/auth/trial", {}, google);
    expect(await notice.json()).toEqual({ state: "closed" });
  });

  it("starts a day that signing in again does not make longer", async () => {
    await open();
    const ann = await guest(ANN);
    const { id, endsAt } = ann.session.body.guest;
    const hours = (Date.parse(endsAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);

    const again = await signIn(ANN, site);
    const { body } = await visit({ Cookie: again.cookie }, "GET", "/admin/api/session");
    const known = { email: "ann@example.com", name: "Ann Example" };
    expect(body).toEqual({
      ok: true,
      signIn: "google",
      ...known,
      picture: PICTURE,
      guest: { id, endsAt },
    });
    expect(await count("guests")).toBe(1);

    // The address and the name are in one place only, which is where the sign-ins are.
    await ann.publish("lesson", 0, "one");
    const elsewhere = await Promise.all(
      [...TABLES, "api_tokens", "workspaces", "guests"].map(
        async (table) => (await db.prepare(`SELECT * FROM ${table}`).all()).results,
      ),
    );
    expect(JSON.stringify(elsewhere)).not.toContain("ann@");
    expect(JSON.stringify(elsewhere)).not.toContain("Ann Example");
    expect(JSON.stringify(elsewhere)).not.toContain("g-ann");
    expect((await asOwner("GET", "/trials")).body.trials).toMatchObject([
      { id, ...known, pages: 1, endsAt },
    ]);
  });

  it("leaves the owner the owner", async () => {
    await open();
    const { cookie } = await signIn({}, site);
    const { body } = await visit({ Cookie: cookie }, "GET", "/admin/api/session");
    expect(body).toMatchObject({ signIn: "google", email: "owner@example.com" });
    expect(body).not.toHaveProperty("guest");
    expect(await count("guests")).toBe(0);
  });

  it("is refused once all places are taken, also for those who come together", async () => {
    await open(2);
    const people = ["1", "2", "3", "4"].map((n) => ({ sub: `g-${n}`, email: `p${n}@example.com` }));
    const signUp = db.prepare(`INSERT INTO "user" VALUES (?1, '', ?2, 1, NULL, ?3, ?3)`);
    const now = new Date().toISOString();
    await db.batch(people.map(({ sub, email }) => signUp.bind(sub, email, now)));
    await Promise.all(people.map(({ sub }) => inStore(startTrial(`person ${sub}`, sub))));
    expect(await count("guests")).toBe(2);
    expect(await count("workspaces")).toBe(3); // With the one of every new database.
    expect(errorOf(await signIn(ANN, site))).toBe("trial_full");
    expect(await count("user")).toBe(4);
    const notice = await send("/api/auth/trial", {}, site);
    expect(await notice.json()).toEqual({ state: "full" });
  });

  it("is over after a day, and cannot start again for thirty more", async () => {
    await open();
    const ann = await guest(ANN);
    await ann.publish("lesson", 0, "one");
    await ann.expire();
    expect((await ann.web("GET", "/session")).status).toBe(401);
    expect((await ann.web("GET", "/items/lesson")).status).toBe(401);
    expect((await ann.cli("GET", "/items/lesson")).status).toBe(401);
    expect((await ann.publish("lesson", 1, "two")).status).toBe(401);
    expect(errorOf(await signIn(ANN, site))).toBe("trial_over");

    await cleanUp();
    expect(errorOf(await signIn(ANN, site))).toBe("trial_over");
    await db.prepare("UPDATE past_trials SET ended_at = '2020-01-01T00:00:00.000Z'").run();
    await cleanUp();
    await guest(ANN);
  });

  it("remembers people when the key of the sign-ins is replaced, for thirty days", async () => {
    await open();
    const [ann, bob] = [await guest(ANN), await guest(BOB)];
    const end = await ann.expire();
    await cleanUp();
    await asOwner("PUT", "/trials", { isOpen: false });
    // As `pnpm run google` does.
    const renewed = { ...site, SIGN_IN_SECRET: "another-secret-0123456789-0123456789-abcdef" };
    expect(errorOf(await signIn(ANN, renewed))).toBe("trial_over");
    const { cookie } = await signIn(BOB, renewed);
    const { body } = await visit(
      { Cookie: cookie },
      "GET",
      "/admin/api/session",
      undefined,
      renewed,
    );
    expect(body).toMatchObject({ guest: bob.session.body.guest });

    // Counted from the end of the trial, and not from when it was erased.
    await asOwner("PUT", "/trials", { isOpen: true });
    const past = () => db.prepare("SELECT ended_at FROM past_trials").first("ended_at");
    expect(await past()).toBe(end);
    const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    const ended = (at: string) => db.prepare("UPDATE past_trials SET ended_at = ?1").bind(at).run();
    await ended(days(29.9));
    expect(errorOf(await signIn(ANN, site))).toBe("trial_over");
    await ended(days(30));
    expect(errorOf(await signIn(ANN, site))).toBeNull();
  });

  it("changes only the setting that was changed", async () => {
    await open(50);
    await asOwner("PUT", "/trials", { isOpen: false });
    const { body } = await asOwner("PUT", "/trials", { seats: 25 });
    expect(body).toMatchObject({ isOpen: false, seats: 25 });
    expect((await asOwner("PUT", "/trials", { isOpen: true })).body).toMatchObject({ seats: 25 });
  });

  it("lets the owner in when the limit is reached or broken, and nobody else", async () => {
    await open();
    const down = () => {
      throw new Error("down");
    };
    for (const state of [() => true, down]) {
      limited = state;
      const { cookie } = await signIn({}, site);
      const { body } = await visit({ Cookie: cookie }, "GET", "/admin/api/session");
      expect(body).toMatchObject({ signIn: "google", email: "owner@example.com" });
      expect(body).not.toHaveProperty("guest");
      expect(errorOf(await signIn(ANN, site))).toBe("unavailable");
    }
    expect(await count("user")).toBe(1);
    expect(await count("guests")).toBe(0);
  });

  it("limits how often one address may try, and one trial may ask", async () => {
    await open();
    const ann = await guest(ANN);
    expect(asked).toContain(`guest ${ann.id}`);
    limited = (key) => key === `guest ${ann.id}`;
    expect((await ann.web("GET", "/items")).status).toBe(503);
    expect((await ann.cli("GET", "/items")).status).toBe(503);
    expect((await asOwner("GET", "/session")).status).toBe(200);

    limited = (key) => key.startsWith("address");
    expect(errorOf(await signIn(BOB, site))).toBe("unavailable");
  });

  it("keeps guests out as soon as nothing limits them", async () => {
    await open();
    const ann = await guest(ANN);
    const cookie = { Cookie: ann.cookie, ...WEBSITE };
    expect((await visit(cookie, "GET", "/admin/api/items", undefined, google)).status).toBe(401);
    expect((await visit(ann.headers, "GET", "/api/v1/items", undefined, google)).status).toBe(401);
  });

  it("is closed during maintenance", async () => {
    await open();
    const ann = await guest(ANN);
    const closed = { ...site, MAINTENANCE: "true" } as Partial<Env>;
    const cookie = { Cookie: ann.cookie, ...WEBSITE };
    expect((await visit(cookie, "GET", "/admin/api/items", undefined, closed)).status).toBe(503);
    expect((await visit(ann.headers, "GET", "/api/v1/items", undefined, closed)).status).toBe(401);
    expect(errorOf(await signIn(BOB, closed))).toBe("not_allowed");
  });
});

describe("apart from everybody else", () => {
  it("keeps the pages of the owner and of each trial to themselves", async () => {
    const agent = await client("read", "write", "publish", "share");
    expect((await ownerPublish(agent, "lesson", 0, "the owner's")).status).toBe(201);
    expect((await ownerPublish(agent, "secret", 0, "nobody else's")).status).toBe(201);
    const before = await belongings();

    await open();
    const [ann, bob] = [await guest(ANN), await guest(BOB)];
    expect(await ann.ids()).toEqual([]);
    for (const path of ["/items/secret", "/items/secret/versions/1"]) {
      expect((await ann.web("GET", path)).status).toBe(404);
      expect((await ann.cli("GET", path)).status).toBe(404);
    }
    const file = "/api/v1/items/secret/versions/1/files/site/index.html";
    expect((await send(file, { headers: ann.headers }, site)).status).toBe(404);

    // All of them share their IDs.
    expect((await ann.publish("lesson", 0, "Ann's")).status).toBe(403);
    expect(await ann.publish("hers", 0, "Ann's")).toMatchObject({
      status: 201,
      body: { version: 1, journalPending: false },
    });
    expect(await ann.ids()).toEqual(["hers"]);
    expect((await ownerPublish(agent, "hers", 1, "the owner's")).status).toBe(403);
    expect(await bob.ids()).toEqual([]);
    expect((await bob.web("GET", "/items/hers")).status).toBe(404);
    expect((await bob.publish("hers", 1, "Bob's")).status).toBe(403);
    const seen = { expectedVersion: 1, expectedDraftRevision: 0 };
    for (const id of ["hers", "lesson"]) {
      expect((await bob.web("DELETE", `/items/${id}`, seen)).status).toBe(404);
    }
    expect((await ann.web("DELETE", "/items/hers", seen)).status).toBe(200);
    const mine = await asOwner<{ items: { id: string }[] }>("GET", "/items");
    expect(mine.body.items.map(({ id }) => id).sort()).toEqual(["lesson", "secret"]);

    expect(await belongings()).toEqual(before);
    const [{ email } = {}] = (await asOwner("GET", "/trials")).body.trials;
    expect(email).toBeTruthy();
  });

  it("offers no way to share, and nothing that is about the installation", async () => {
    await open();
    const ann = await guest(ANN);
    await ann.publish("lesson", 0, "one");
    const share = { visibility: "public", expectedVersion: 1 };
    for (const [method, path, body] of [
      ["PUT", "/items/lesson/sharing", share],
      ["PUT", "/items/lesson/sharing", { visibility: "private" }],
      ["POST", "/tags/rename", {}],
      ["POST", "/tags/rename/undo", {}],
      ["GET", "/system"],
      ["POST", "/system/rebuild", {}],
      ["GET", "/trials"],
      ["PUT", "/trials", { isOpen: true, seats: 500 }],
      ["POST", "/trials/end", { ids: [ann.id] }],
    ] as const) {
      expect(refusal(await ann.web(method, path, body)), path).toEqual({
        status: 403,
        limit: "guest",
      });
    }
    // Says that it is for the owner, and not that another token would do.
    expect(refusal(await ann.cli("PUT", "/items/lesson/sharing", share))).toEqual({
      status: 403,
      limit: "guest",
    });
    const all = ["read", "write", "publish", "share", "restore"];
    const made = await ann.web("POST", "/tokens", { name: "more", scopes: all });
    expect(refusal(made)).toEqual({ status: 403, limit: "guest" });
    // Also with a token that somehow has more.
    await db.prepare("UPDATE api_tokens SET scopes = ?1").bind(JSON.stringify(all)).run();
    for (const [method, path, body] of [
      ["PUT", "/items/lesson/sharing", share],
      ["GET", "/items/lesson/sharing"],
      ["GET", "/deletions"],
      ["POST", "/backups", {}],
      ["POST", "/restore/records", {}],
      ["POST", "/restore/withdrawals", { itemId: "lesson" }],
    ] as const) {
      expect(refusal(await ann.cli(method, path, body)), path).toEqual({
        status: 403,
        limit: "guest",
      });
    }
  });

  it("gives addresses for previews that end with the trial", async () => {
    await open();
    const ann = await guest(ANN);
    await ann.publish("lesson", 0, "one");
    const draft = { expectedRevision: 0, content: await ann.contentOf("Ann’s draft") };
    expect((await ann.cli("PUT", "/items/lesson/draft", draft)).status).toBe(200);
    const bob = await guest(BOB);
    for (const type of ["version", "draft"]) {
      const result = await bob.web("POST", "/items/lesson/previews", { type, number: 1 });
      expect(result.status).toBe(404);
    }
    const soon = new Date(Date.now() + 5 * 60_000).toISOString();
    await db.prepare("UPDATE guests SET ends_at = ?1").bind(soon).run();
    const target = { type: "version", number: 1 };
    const { status, body } = await ann.web<{ url: string; expiresAt: string }>(
      "POST",
      "/items/lesson/previews",
      target,
    );
    expect(status).toBe(200);
    expect(body.url).toContain("/p/guest.");
    expect(Date.parse(body.expiresAt)).toBeLessThanOrEqual(Date.parse(soon));
  });
});

it("lets nobody use a file only because they know its hash", async () => {
  await open();
  const [ann, bob] = [await guest(ANN), await guest(BOB)];
  const { sha256 } = await ann.upload("Ann's secret");
  await ann.publish("hers", 0, "Ann's secret");
  const content = { title: "x", files: [{ kind: "site", path: "index.html", sha256 }] };
  const missing = () => bob.cli("POST", "/blobs/missing", { sha256: [sha256] });
  expect((await missing()).body).toEqual({ missing: [sha256] });
  const publish = () => bob.cli("POST", "/items/his/versions", { expectedVersion: 0, content });
  expect((await publish()).status).toBe(409);
  // Whoever has the file itself can, and it is still stored only once.
  expect((await bob.upload("Ann's secret")).status).toBe(201);
  expect((await missing()).body).toEqual({ missing: [] });
  expect((await publish()).status).toBe(201);
  expect(await keys("guest-blobs/")).toHaveLength(1);
});

it("has pictures that only their guest can see, and that go with the trial", async () => {
  await open();
  const [ann, bob] = [await guest(ANN), await guest(BOB)];
  await ann.publish("drawn", 0, "one");
  const urls: string[] = [];
  const BROWSER = {
    quickAction: async (_: string, { url }: { url: string }) => {
      urls.push(url);
      return new Response("picture");
    },
  } as unknown as BrowserRun;
  const take = async (number: number) => {
    const body = { itemId: "drawn", type: "version", number };
    const message = { body, attempts: 1, ack: () => {}, retry: () => {} };
    const batch = { queue: "", messages: [message] } as unknown as MessageBatch<ThumbnailJob>;
    await worker.queue(batch, { ...env, ...site, BROWSER });
  };
  await take(1);
  const [, token = ""] = /\/p\/([^/]+)\//.exec(urls[0] ?? "") ?? [];
  const claims = await Effect.runPromise(verifyPreviewToken(token, "test-key", 0));
  expect(claims).toMatchObject({ itemId: "drawn", guest: ann.id });

  type Listed = { items: { thumbnailUrl: string }[] };
  const url = (await ann.web<Listed>("GET", "/items")).body.items[0]?.thumbnailUrl ?? "";
  const seenBy = async (cookie: string) =>
    (await send(url, { headers: { Cookie: cookie } }, site)).status;
  expect(await seenBy(ann.cookie)).toBe(200);
  expect(await seenBy(bob.cookie)).toBe(404);

  // All guests together can only have so many in a day.
  const today = new Date().toISOString().slice(0, 10);
  await db
    .prepare("UPDATE system_state SET value = ?1 WHERE key = 'guest_thumbnails'")
    .bind(`${today} ${GUEST_THUMBNAILS_PER_DAY}`)
    .run();
  await ann.publish("drawn", 1, "two");
  await take(2);
  expect(urls).toHaveLength(1);

  await ann.expire();
  await everyHour();
  expect(await count("thumbnails")).toBe(0);
  expect(await keys("thumbnails/")).toEqual([]);
});

describe("the limits", () => {
  it("allows three pages of five versions", async () => {
    await open();
    const ann = await guest(ANN);
    const made = await Promise.all(
      ["a", "b", "c", "d", "e", "f"].map((id) => ann.publish(id, 0, `page ${id}`)),
    );
    expect(made.filter(({ status }) => status === 201)).toHaveLength(3);
    for (const one of made.filter(({ status }) => status !== 201)) {
      expect(refusal(one)).toEqual({ status: 403, limit: "pages" });
    }
    const [id = ""] = await ann.ids();
    const draft = { expectedRevision: 0, content: await ann.contentOf("a draft") };
    expect(refusal(await ann.cli("PUT", "/items/z/draft", draft))).toEqual({
      status: 403,
      limit: "pages",
    });
    expect((await ann.cli("PUT", `/items/${id}/draft`, draft)).status).toBe(200);

    for (const version of [1, 2, 3, 4]) {
      expect((await ann.publish(id, version, `v${version + 1}`)).status).toBe(201);
    }
    expect(refusal(await ann.publish(id, 5, "v6"))).toEqual({ status: 403, limit: "versions" });
    // Sending the last one again is no new version.
    expect(await ann.publish(id, 4, "v5")).toMatchObject({
      status: 201,
      body: { version: 5, journalPending: false },
    });
    const restored = await ann.web("POST", `/items/${id}/versions/1/restore`, {
      expectedVersion: 5,
    });
    expect(refusal(restored)).toEqual({ status: 403, limit: "versions" });
  });

  it("allows a megabyte and twenty files a version", async () => {
    await open();
    const ann = await guest(ANN);
    const big = await ann.upload("x".repeat(TRIAL.versionBytes + 1));
    expect(refusal(big)).toEqual({ status: 422, limit: "bytes" });
    // Neither that nor asking for too many files uses anything up.
    const hashes = Array.from({ length: TRIAL.filesPerVersion + 1 }, (_, i) =>
      String(i).padStart(64, "0"),
    );
    const missing = await ann.cli("POST", "/blobs/missing", { sha256: hashes });
    expect(refusal(missing)).toEqual({ status: 422, limit: "files" });
    const used = await db.prepare("SELECT uploads, uploaded_bytes FROM guests").first();
    expect(used).toEqual({ uploads: 0, uploaded_bytes: 0 });
    const [one, two] = [
      await ann.upload("1".repeat(600_000)),
      await ann.upload("2".repeat(600_000)),
    ];
    const files = [
      { kind: "site", path: "index.html", sha256: one.sha256 },
      { kind: "site", path: "more.html", sha256: two.sha256 },
    ];
    const publish = (list: typeof files) =>
      ann.cli("POST", "/items/big/versions", {
        expectedVersion: 0,
        content: { title: "Big", files: list },
      });
    expect(refusal(await publish(files))).toEqual({ status: 422, limit: "bytes" });
    const small = await ann.upload("small");
    const many = Array.from({ length: TRIAL.filesPerVersion + 1 }, (_, i) => ({
      kind: "site",
      path: i ? `${i}.html` : "index.html",
      sha256: small.sha256,
    }));
    expect(refusal(await publish(many))).toEqual({ status: 422, limit: "files" });
    expect((await publish(many.slice(1).with(0, many[0] as (typeof many)[0]))).status).toBe(201);
  });

  it("ends uploads, changes and tokens, whatever is deleted in between", async () => {
    await open();
    const ann = await guest(ANN);
    const set = (column: string, value: number) =>
      db.prepare(`UPDATE guests SET ${column} = ?1`).bind(value).run();

    await set("uploads", TRIAL.uploads - 2);
    const uploads = await Promise.all(["1", "2", "3", "4"].map(ann.upload));
    expect(uploads.filter(({ status }) => status === 201)).toHaveLength(2);
    expect(refusal(await ann.upload("5"))).toEqual({ status: 403, limit: "uploads" });
    await set("uploads", 0);
    await set("uploaded_bytes", TRIAL.uploadedBytes - 3);
    expect((await ann.upload("1234")).status).toBe(403);
    expect((await ann.upload("123")).status).toBe(201);

    for (let n = 1; n < TRIAL.tokens; n++) {
      const token = { name: `t${n}`, scopes: ["read"] };
      const { body } = await ann.web<{ summary: { id: string } }>("POST", "/tokens", token);
      await ann.web("DELETE", `/tokens/${body.summary.id}`);
    }
    const token = { name: "last", scopes: ["read"] };
    expect(refusal(await ann.web("POST", "/tokens", token))).toEqual({
      status: 403,
      limit: "tokens",
    });

    await set("changes", TRIAL.changes);
    const last = await ann.web("POST", "/tokens", token);
    expect(refusal(last)).toEqual({ status: 403, limit: "changes" });
    // Looking is still possible.
    expect(await ann.ids()).toEqual([]);
    expect((await ann.cli("POST", "/blobs/missing", { sha256: [] })).status).toBe(200);
  });
});

describe("the end", () => {
  it("erases what somebody deletes at once, and keeps its ID", async () => {
    await open();
    const ann = await guest(ANN);
    await ann.publish("lesson", 0, "one");
    const seen = { expectedVersion: 1, expectedDraftRevision: 0 };
    expect((await ann.web("DELETE", "/items/lesson", seen)).status).toBe(200);
    expect(await count("versions")).toBe(0);
    expect(await count("version_files")).toBe(0);
    expect((await ann.publish("lesson", 0, "again")).status).toBe(410);
    expect((await ann.publish("other", 0, "one")).status).toBe(201);
  });

  it("leaves nothing of a trial that is over, and everything of the others", async () => {
    const agent = await client("read", "write", "publish");
    await ownerPublish(agent, "lesson", 0, "the same page");
    await signIn({}, site);
    await open();
    const [ann, bob] = [await guest(ANN), await guest(BOB)];
    await ann.publish("hers", 0, "the same page");
    await bob.publish("other", 0, "Bob's page");
    await ann.publish("hers", 1, "Bob's page");
    await ann.publish("hers", 2, "only Ann's");
    const draft = { expectedRevision: 0, content: await ann.contentOf("Ann's draft") };
    await ann.cli("PUT", "/items/hers/draft", draft);
    await db.prepare(`UPDATE "user" SET "createdAt" = '2020-01-01T00:00:00.000Z'`).run();
    const before = await belongings();

    await everyHour();
    expect(await count("user")).toBe(3);
    expect(await keys("guest-blobs/")).toHaveLength(3);
    await ann.expire();
    await everyHour();

    expect(await belongings()).toEqual(before);
    const users = await db.prepare(`SELECT "email" FROM "user" ORDER BY "email"`).all();
    expect(users.results).toEqual([{ email: "bob@example.com" }, { email: "owner@example.com" }]);
    expect(await count("session")).toBe(2);
    expect(await count("account")).toBe(2);
    expect(await bob.ids()).toEqual(["other"]);
    const file = "/api/v1/items/other/versions/1/files/site/index.html";
    const response = await send(file, { headers: bob.headers }, site);
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe("Bob's page");
    expect(await keys("guest-blobs/")).toHaveLength(1);
    const theirs = "workspace_id <> 'default'";
    for (const table of ["items", "versions", "guests", "api_tokens", "guest_files"]) {
      expect(await count(table, theirs), table).toBe(1);
    }
    for (const table of ["drafts", "draft_files"]) expect(await count(table)).toBe(0);
    // All that is left of Ann does not say who she is.
    const { results } = await db.prepare("SELECT * FROM past_trials").all();
    expect(results).toEqual([
      { person: expect.stringMatching(/^[0-9a-f]{64}$/), ended_at: expect.any(String) },
    ]);
  });

  it("comes at once when the owner says so, also during maintenance", async () => {
    await open();
    const [ann, bob] = [await guest(ANN), await guest(BOB)];
    await ann.publish("lesson", 0, "one");
    const headers = { "Cf-Access-Jwt-Assertion": await accessToken(), ...WEBSITE };
    const closed = { ...site, MAINTENANCE: "true" } as Partial<Env>;
    const { status, body } = await visit<TrialsStatus>(
      headers,
      "POST",
      "/admin/api/trials/end",
      { ids: [ann.id, "default"] },
      closed,
    );
    expect(status).toBe(200);
    expect(body.trials.map(({ id }) => id)).toEqual([bob.id]);
    expect((await ann.web("GET", "/session")).status).toBe(401);
    expect((await ann.cli("GET", "/items")).status).toBe(401);
    // Not even what they did a moment ago is left.
    expect(await count("items")).toBe(0);
    expect(await keys()).toEqual([]);
    const { results } = await db.prepare(`SELECT "email" FROM "user"`).all();
    expect(results).toEqual([{ email: "bob@example.com" }]);
    expect(errorOf(await signIn(ANN, site))).toBe("trial_over");
    expect((await bob.web("GET", "/session")).status).toBe(200);
  });

  it("comes also where nobody can try anything any more", async () => {
    await open();
    const ann = await guest(ANN);
    await ann.publish("lesson", 0, "one");
    await ann.expire();
    await everyHour({ TRIAL_RATE: undefined } as Partial<Env>);
    expect(await count("guests")).toBe(0);
    expect(await count("user")).toBe(0);
    expect(await keys()).toEqual([]);
  });

  it("comes also while something of the owner's has to be repaired", async () => {
    await env.BUCKET.put("journal/unknown/x.json", "{}");
    await open();
    const [ann, bob] = [await guest(ANN), await guest(BOB)];
    await ann.publish("lesson", 0, "one");
    await ann.expire();
    await everyHour();
    expect((await asOwner<{ cleanupProblem: string }>("GET", "/system")).body.cleanupProblem).toBe(
      "DATABASE_BEHIND",
    );
    expect(await count("items")).toBe(0);
    expect((await bob.web("GET", "/session")).status).toBe(200);
  });

  it("waits during maintenance, when the database may be half restored", async () => {
    await open();
    const ann = await guest(ANN);
    await ann.expire();
    await everyHour({ ...site, MAINTENANCE: "true" } as Partial<Env>);
    expect(await count("guests")).toBe(1);
    await everyHour();
    expect(await count("guests")).toBe(0);
  });
});

it("lets a member stay, who still is not the owner", async () => {
  await open();
  const ann = await guest(ANN);
  await ann.publish("one", 0, "first");
  await ann.expire();
  // All that the owner has to do. See docs/operations.md.
  await db
    .prepare(
      `UPDATE guests SET role = 'member'
       WHERE user_id = (SELECT "id" FROM "user" WHERE "email" = 'ann@example.com')`,
    )
    .run();
  await asOwner("PUT", "/trials", { isOpen: false });
  await everyHour();
  expect((await ann.web("GET", "/session")).body).toEqual({
    ok: true,
    signIn: "google",
    email: "ann@example.com",
    name: "Ann Example",
    picture: PICTURE,
    guest: { id: ann.id, endsAt: null },
  });
  for (const id of ["two", "three", "four"]) {
    expect((await ann.publish(id, 0, id)).status).toBe(201);
  }
  expect((await ann.upload("x".repeat(TRIAL.versionBytes + 1))).status).toBe(201);
  const target = { type: "version", number: 1 };
  expect((await ann.web("POST", "/items/one/previews", target)).status).toBe(200);
  expect(errorOf(await signIn(ANN, site))).toBeNull();

  // There is still an end to what they can use up, but only for that day.
  const today = "counted_on = date('now')";
  await db.prepare(`UPDATE guests SET changes = 1000, ${today}`).run();
  expect((await ann.upload("more")).body).toMatchObject({
    error: { message: "This account can make 1000 changes a day. Go on tomorrow" },
  });
  await db.prepare("UPDATE guests SET changes = 500, uploads = 500").run();
  expect((await ann.upload("more")).body).toMatchObject({
    error: { message: expect.stringContaining("at most 500 MB") },
  });
  await db.prepare("UPDATE guests SET counted_on = '2020-01-01'").run();
  expect((await ann.publish("one", 1, "second")).status).toBe(201);

  const share = { visibility: "public", expectedVersion: 1 };
  expect(refusal(await ann.web("PUT", "/items/one/sharing", share))).toEqual({
    status: 403,
    limit: "guest",
  });
  expect((await ann.web("GET", "/system")).status).toBe(403);
  expect((await asOwner("GET", "/trials")).body.trials).toEqual([]);
  expect((await asOwner("GET", "/items")).body).toMatchObject({ items: [] });
});
