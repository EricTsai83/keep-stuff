import { applyD1Migrations, createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { verifyPreviewToken } from "@keepstuff/core";
import type { ThumbnailJob } from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { beforeAll, beforeEach, expect, it, type MockInstance, vi } from "vitest";
import worker from "../src/index.ts";
import { accessToken, type Client, client, contentOf, owner, publish, send } from "./helpers.ts";

type Sent = { body: ThumbnailJob; delaySeconds?: number };
let sent: Sent[];
/** The options of every picture that was taken. */
let taken: BrowserRunScreenshotOptions[];
let answer: () => Response;
let errors: MockInstance;
const THUMBNAILS = {
  send: async (body: ThumbnailJob, { delaySeconds }: QueueSendOptions = {}) => {
    sent.push({ body, delaySeconds });
  },
  sendBatch: async (messages: Iterable<MessageSendRequest<ThumbnailJob>>) => {
    for (const { body, delaySeconds } of messages) sent.push({ body, delaySeconds });
  },
} as unknown as Queue;
const BROWSER = {
  quickAction: async (_: string, options: BrowserRunScreenshotOptions) => {
    taken.push(options);
    return answer();
  },
} as unknown as BrowserRun;
const withPictures = { THUMBNAILS, BROWSER } as Partial<Env>;

let agent: Client;
beforeAll(async () => {
  await applyD1Migrations(env.DB, env.MIGRATIONS);
  agent = await client("read", "write", "publish");
});
beforeEach(() => {
  sent = [];
  taken = [];
  answer = () => new Response("picture", { headers: { "Content-Type": "image/webp" } });
  vi.spyOn(console, "log").mockImplementation(() => {});
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  errors.mockClear();
});

/** Hands a message to the Worker, and says what it did with it. */
async function deliver(
  body: ThumbnailJob,
  { attempts = 1, ...overrides }: { attempts?: number } & Partial<Record<keyof Env, unknown>> = {},
) {
  const message = { id: "1", timestamp: new Date(), body, attempts, ack: vi.fn(), retry: vi.fn() };
  const batch = { queue: "keepstuff-thumbnails", messages: [message] };
  await worker.queue(
    batch as unknown as MessageBatch<ThumbnailJob>,
    {
      ...env,
      ...withPictures,
      ...overrides,
    } as Env,
  );
  const [retried] = message.retry.mock.calls;
  expect(message.ack.mock.calls.length + message.retry.mock.calls.length).toBe(1);
  return retried ? retried[0] : "done";
}

type Listed = { items: { id: string; thumbnailUrl?: string }[] };
const urlOf = async (id: string) =>
  (await owner<Listed>("GET", "/items?limit=100")).body.items.find((item) => item.id === id)
    ?.thumbnailUrl;
const look = async (url: string, headers?: Record<string, string>) =>
  send(url, { headers: headers ?? { "Cf-Access-Jwt-Assertion": await accessToken() } });
const version = (itemId: string, number: number): ThumbnailJob => ({
  itemId,
  type: "version",
  number,
});

it("asks for a picture of what was saved, and for that of a draft only later", async () => {
  const content = await contentOf(agent, "one");
  const draft = { expectedRevision: 0, content };
  await agent.call("PUT", "/items/asked/draft", draft, withPictures);
  await agent.call("POST", "/items/asked/versions", { expectedVersion: 0, content }, withPictures);
  expect(sent).toEqual([
    { body: { itemId: "asked", type: "draft", number: 1 }, delaySeconds: 300 },
    { body: version("asked", 1), delaySeconds: 0 },
  ]);
  // The list shows the version now.
  const next = { expectedRevision: 1, baseVersion: 1, content: await contentOf(agent, "two") };
  const saved = await agent.call("PUT", "/items/asked/draft", next, withPictures);
  expect(saved.status).toBe(200);
  expect(sent).toHaveLength(2);

  const restore = { expectedVersion: 1, expectedSharing: { revision: 0, visibility: "private" } };
  await owner("POST", "/items/asked/versions/1/restore", restore, withPictures);
  expect(sent[2]?.body).toEqual(version("asked", 2));
});

it("saves all the same if nobody can be asked for a picture", async () => {
  const content = await contentOf(agent, "one");
  const broken = { send: () => Promise.reject(new Error("The queue is gone")) };
  for (const [id, overrides] of [
    ["unasked", {}],
    ["failing", { THUMBNAILS: broken as unknown as Queue }],
  ] as const) {
    const input = { expectedVersion: 0, content };
    const { status } = await agent.call("POST", `/items/${id}/versions`, input, overrides);
    expect(status).toBe(201);
  }
});

it("takes the picture with an address of its own, and shows it to the owner alone", async () => {
  await publish(agent, "pictured", 0, "one");
  expect(await urlOf("pictured")).toBeUndefined();
  expect(await deliver(version("pictured", 1))).toBe("done");

  const { url = "" } = taken[0] as { url?: string };
  const [, token = ""] = /^https:\/\/pages\.example\/still\/p\/([^/]+)\/$/.exec(url) ?? [];
  const now = Date.now() / 1000;
  const claims = await Effect.runPromise(verifyPreviewToken(token, "test-key", now));
  expect(claims).toMatchObject({
    itemId: "pictured",
    target: { type: "version", number: 1 },
  });
  expect(claims?.guest).toBeUndefined();

  const own = (await urlOf("pictured")) ?? "";
  expect(own).toMatch(
    /^https:\/\/manage\.example\/admin\/api\/items\/pictured\/thumbnails\/.+\.webp$/,
  );
  const response = await look(own);
  expect(await response.text()).toBe("picture");
  expect(response.headers.get("Content-Type")).toBe("image/webp");
  expect(response.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");

  expect((await look(own, {})).status).toBe(401);
  const unknown = await look(own.replace(/[^/]+$/, "unknown.webp"));
  expect(unknown.status).toBe(404);
  expect(unknown.headers.get("Cache-Control")).toBe("no-store");
  // What the CLI prints stays as it was.
  const listed = await agent.call("GET", "/items?limit=100");
  expect(JSON.stringify(listed.body)).not.toContain("humbnail");
  expect(JSON.stringify((await agent.call("GET", "/items/pictured")).body)).not.toContain(
    "humbnail",
  );
});

it("opens no browser for what is not needed any more, or during maintenance", async () => {
  await publish(agent, "moved-on", 0, "one");
  await publish(agent, "moved-on", 1, "two");
  expect(await deliver(version("moved-on", 1))).toBe("done");
  expect(await deliver(version("nothing", 1))).toBe("done");
  const closed = { MAINTENANCE: "true" };
  expect(await deliver(version("moved-on", 2), closed)).toBe("done");
  expect(await deliver(version("moved-on", 2), { BROWSER: undefined })).toBe("done");
  expect(taken).toEqual([]);
  // It is still missing.
  await deliver(version("moved-on", 2));
  expect(taken).toHaveLength(1);
});

it("tries again, and gives up after the fourth time", async () => {
  await publish(agent, "broken", 0, "one");
  answer = () => Response.json({ success: false }, { status: 422 });
  const delays = [];
  for (const attempts of [1, 2, 3, 4]) {
    delays.push(await deliver(version("broken", 1), { attempts }));
  }
  expect(delays).toEqual([
    { delaySeconds: 60 },
    { delaySeconds: 120 },
    { delaySeconds: 180 },
    "done",
  ]);
  await deliver(version("broken", 1));
  expect(taken).toHaveLength(4);
  expect(await urlOf("broken")).toBeUndefined();
});

it("does not hold it against a page that Cloudflare is busy", async () => {
  await publish(agent, "waiting", 0, "one");
  answer = () => new Response("{}", { status: 429, headers: { "Retry-After": "7" } });
  expect(await deliver(version("waiting", 1))).toEqual({ delaySeconds: 7 });
  expect(await deliver(version("waiting", 1), { attempts: 4 })).toBe("done");
  answer = () => new Response("picture");
  await deliver(version("waiting", 1));
  expect(await urlOf("waiting")).toBeDefined();
});

it("keeps the address of a page out of the log", async () => {
  await publish(agent, "quiet", 0, "one");
  answer = () => new Response(`No answer from ${JSON.stringify(taken.at(-1))}`, { status: 500 });
  await deliver(version("quiet", 1));
  const logged = JSON.stringify(errors.mock.calls);
  expect(logged).toContain("thumbnail_failed");
  const [, token = "none"] = /\/p\/([^/]+)\//.exec(JSON.stringify(taken)) ?? [];
  expect(logged).not.toContain(token);
});

it("asks every hour for what is missing, one after the other", async () => {
  await publish(agent, "forgotten", 0, "one");
  await publish(agent, "forgotten-too", 0, "two");
  await env.DB.prepare(
    `UPDATE versions SET published_at = CASE item_id WHEN 'forgotten' THEN '2026-01-02T00:00:00.000Z'
       ELSE '2026-01-01T00:00:00.000Z' END WHERE item_id LIKE 'forgotten%'`,
  ).run();
  const controller = createScheduledController({
    cron: "0 * * * *",
    scheduledTime: new Date(),
  });
  await worker.scheduled(controller, { ...env, ...withPictures });
  // All at once, the free plan of Cloudflare would turn away most of them.
  expect(sent).toEqual([
    { body: version("forgotten", 1), delaySeconds: 0 },
    { body: version("forgotten-too", 1), delaySeconds: 15 },
  ]);
});
