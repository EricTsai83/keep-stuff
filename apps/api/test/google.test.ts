import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { runHourlyMaintenance } from "@keepstuff/store";
import { getMigrations } from "better-auth/db/migration";
import { SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { optionsFor } from "../src/auth/better-auth.ts";
import { accessToken, inStore, ORIGIN, send } from "./helpers.ts";

const google = {
  GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "client-secret",
  SIGN_IN_SECRET: "a-secret-of-this-installation-0123456789-abcdef",
} as Partial<Env>;
const WEBSITE = { Origin: ORIGIN, "X-KeepStuff": "1" };
const TOKEN_ADDRESS = "https://oauth2.googleapis.com/token";

type Person = { sub?: string; email?: string; email_verified?: boolean };
/** Who chooses an account at Google next. */
let person: Person;
let exchanged: URLSearchParams[];

beforeAll(() => applyD1Migrations(env.DB, env.MIGRATIONS));
beforeEach(async () => {
  person = {};
  exchanged = [];
  await env.DB.batch(
    ["session", "account", "user"].map((t) => env.DB.prepare(`DELETE FROM "${t}"`)),
  );
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url !== TOKEN_ADDRESS) throw new Error(`Asked ${request.url}`);
    exchanged.push(new URLSearchParams(await request.text()));
    const { sub = "g-1", email = "Owner@example.com", email_verified = true } = person;
    const claims = {
      sub,
      email,
      email_verified,
      name: "Olivia Owner",
      picture: "https://x.example/p",
    };
    const idToken = await new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer("https://accounts.google.com")
      .setAudience("client.apps.googleusercontent.com")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("not checked, as it came from Google itself"));
    return Response.json({
      access_token: "google-access-token",
      refresh_token: "google-refresh-token",
      id_token: idToken,
      expires_in: 3600,
      token_type: "Bearer",
      scope: "openid email",
    });
  });
});
afterEach(() => vi.restoreAllMocks());

/** Every cookie that a response sets, the way a browser would send it back. */
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => !/max-age=0/i.test(cookie))
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const start = (to: unknown = "/settings?x=1", headers: HeadersInit = WEBSITE, overrides = google) =>
  send("/api/auth/google", { method: "POST", headers, body: JSON.stringify({ to }) }, overrides);

async function signIn(who: Person = {}, overrides = google) {
  person = who;
  const started = await start("/settings?x=1", WEBSITE, overrides);
  expect(started.status).toBe(200);
  const { url } = await started.json<{ url: string }>();
  const state = new URL(url).searchParams.get("state");
  const back = await send(
    `/api/auth/callback/google?${new URLSearchParams({ code: "code", state: String(state) })}`,
    { headers: { Cookie: cookiesOf(started) }, redirect: "manual" },
    overrides,
  );
  return { back, url: new URL(url), cookie: cookiesOf(back), started };
}

const session = (headers: HeadersInit, overrides: Partial<Env> = google) =>
  send("/admin/api/session", { headers }, overrides);
const rows = async (table: string) =>
  (await env.DB.prepare(`SELECT * FROM "${table}"`).all()).results;

it("signs the owner in with Google, and keeps no more about them than it needs", async () => {
  const { back, url, cookie, started } = await signIn();
  expect(url.origin).toBe("https://accounts.google.com");
  expect(url.searchParams.get("scope")).toBe("openid email");
  expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(exchanged[0]?.get("code_verifier")).toBeTruthy();

  expect(back.status).toBe(302);
  expect(back.headers.get("Location")).toBe(`${ORIGIN}/settings?x=1`);
  for (const response of [started, back]) {
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    for (const set of response.headers.getSetCookie()) {
      expect(set).toMatch(/^__Host-keepstuff\./);
      expect(set).toMatch(/; Path=\/(;|$)/);
      expect(set).toMatch(/HttpOnly/);
      expect(set).toMatch(/Secure/);
      expect(set).toMatch(/SameSite=Lax/i);
      expect(set).not.toMatch(/Domain/i);
    }
  }

  const answer = await session({ Cookie: cookie });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ ok: true, signIn: "google" });

  expect(await rows("user")).toMatchObject([
    { email: "owner@example.com", name: "", image: null, emailVerified: 1 },
  ]);
  expect(await rows("account")).toMatchObject([
    { accountId: "g-1", accessToken: null, refreshToken: null, idToken: null },
  ]);
  expect(await rows("session")).toMatchObject([{ ipAddress: null, userAgent: null }]);
  expect(await rows("verification")).toEqual([]);
});

it("knows the owner again, also with another Google account of the same address", async () => {
  await signIn();
  const again = await signIn();
  const other = await signIn({ sub: "g-2" });
  for (const { cookie } of [again, other]) {
    expect((await session({ Cookie: cookie })).status).toBe(200);
  }
  expect(await rows("user")).toHaveLength(1);
  expect(await rows("account")).toHaveLength(2);
  expect(JSON.stringify(await rows("account"))).not.toContain("google-");
});

it("lets nobody be the first one but the owner, with an address that Google has checked", async () => {
  for (const who of [
    { email: "other@example.com" },
    { email: "owner@example.com", email_verified: false },
  ]) {
    const { back, cookie } = await signIn(who);
    expect(back.headers.get("Location")).toContain("error=not_allowed");
    expect(cookie).not.toContain("session_token");
  }
  for (const table of ["user", "account", "session", "verification"]) {
    expect(await rows(table), table).toEqual([]);
  }
});

it("goes on with the owner's Google account when both get a new address", async () => {
  await signIn();
  const moved = { ...google, OWNER_EMAIL: "new@example.com" };
  const { cookie } = await signIn({ email: "new@example.com" }, moved);
  expect((await session({ Cookie: cookie }, moved)).status).toBe(200);
  expect(await rows("user")).toMatchObject([{ email: "new@example.com", name: "", image: null }]);
});

it("recovers from sign-ins that broke off or came at the same time", async () => {
  await signIn();
  // As if the first one had ended before it said which Google account it was.
  await env.DB.prepare(`DELETE FROM "account"`).run();
  await Promise.all([signIn(), signIn(), signIn()]);
  expect(await rows("account")).toHaveLength(1);
  const { cookie } = await signIn();
  expect((await session({ Cookie: cookie })).status).toBe(200);
});

it("turns everybody else away and keeps nothing about them", async () => {
  await signIn();
  const before = [await rows("user"), await rows("account"), await rows("session")];
  for (const who of [
    { sub: "g-9", email: "other@example.com" },
    { sub: "g-9", email: "owner@example.com", email_verified: false, code: "account_not_linked" },
    // The owner's own Google account, once it has another address.
    { sub: "g-1", email: "other@example.com" },
  ]) {
    const { code = "not_allowed", ...account } = who;
    const { back, cookie } = await signIn(account);
    expect(back.status).toBe(302);
    const location = new URL(String(back.headers.get("Location")), ORIGIN);
    expect(location.origin + location.pathname).toBe(`${ORIGIN}/sign-in`);
    expect(location.searchParams.get("error")).toBe(code);
    expect(location.searchParams.get("to")).toBe("/settings?x=1");
    expect(cookie).not.toContain("session_token");
  }
  expect([await rows("user"), await rows("account"), await rows("session")]).toEqual(before);
});

it("ends a session on signing out, when it expires, and when the owner changes", async () => {
  const { cookie } = await signIn();
  expect(
    (await session({ Cookie: cookie }, { ...google, OWNER_EMAIL: "new@example.com" })).status,
  ).toBe(401);
  // Signed with another secret, or changed.
  const SIGN_IN_SECRET = "another-secret-0123456789-abcdef-0123456789";
  expect((await session({ Cookie: cookie }, { ...google, SIGN_IN_SECRET } as never)).status).toBe(
    401,
  );
  const [{ token } = {}] = await rows("session");
  expect((await session({ Cookie: `__Host-keepstuff.session_token=${token}` })).status).toBe(401);

  const signOut = (headers: HeadersInit) =>
    send("/api/auth/sign-out", { method: "POST", headers }, google);
  expect((await signOut({ Cookie: cookie, Origin: "https://evil.example" })).status).toBe(403);
  expect((await session({ Cookie: cookie })).status).toBe(200);
  const out = await signOut({ Cookie: cookie, ...WEBSITE });
  expect(out.status).toBe(200);
  expect(out.headers.get("Set-Cookie")).toMatch(/session_token=;.*Max-Age=0/i);
  expect((await session({ Cookie: cookie })).status).toBe(401);
  expect(await rows("session")).toEqual([]);

  const later = await signIn();
  await env.DB.prepare(`UPDATE "session" SET "expiresAt" = ?1`)
    .bind("2020-01-01T00:00:00.000Z")
    .run();
  expect((await session({ Cookie: later.cookie })).status).toBe(401);
});

it("forgets expired sessions every hour", async () => {
  await signIn();
  await signIn();
  await env.DB.prepare(
    `UPDATE "session" SET "expiresAt" = ?1 WHERE "id" = (SELECT "id" FROM "session" LIMIT 1)`,
  )
    .bind("2020-01-01T00:00:00.000Z")
    .run();
  await inStore(runHourlyMaintenance());
  expect(await rows("session")).toHaveLength(1);
});

it("takes the way back only from the browser that set out", async () => {
  const started = await start();
  const { url } = await started.json<{ url: string }>();
  const state = String(new URL(url).searchParams.get("state"));
  const back = (query: Record<string, string>, cookie = "") =>
    send(
      `/api/auth/callback/google?${new URLSearchParams(query)}`,
      { headers: { Cookie: cookie }, redirect: "manual" },
      google,
    );
  for (const response of [
    await back({ code: "code", state }),
    await back({ code: "code", state: "other" }, cookiesOf(started)),
    await back({ code: "code" }, cookiesOf(started)),
    await back({ error: "access_denied", state }, cookiesOf(started)),
    await back({}),
  ]) {
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toMatch(/^(https:\/\/manage\.example)?\/sign-in\?/);
    expect(cookiesOf(response)).not.toContain("session_token");
  }
  expect(exchanged).toEqual([]);
  expect(await rows("session")).toEqual([]);
});

it("starts only from the website, and leads on only to its own pages", async () => {
  expect((await start("/", { Origin: ORIGIN })).status).toBe(403);
  const elsewhere = { Origin: "https://evil.example", "X-KeepStuff": "1" };
  expect((await start("/", elsewhere)).status).toBe(403);
  expect((await start("x".repeat(20_000))).status).toBe(422);

  const leadsTo = async (to: unknown) => {
    const started = await start(to);
    expect(started.status, String(to)).toBe(200);
    for (const cookie of started.headers.getSetCookie()) {
      // Browsers drop longer ones.
      expect(new TextEncoder().encode(cookie).length).toBeLessThan(4096);
    }
    const { url } = await started.json<{ url: string }>();
    const state = String(new URL(url).searchParams.get("state"));
    const back = await send(
      `/api/auth/callback/google?${new URLSearchParams({ code: "code", state })}`,
      { headers: { Cookie: cookiesOf(started) }, redirect: "manual" },
      google,
    );
    return back.headers.get("Location");
  };
  for (const to of [
    "https://evil.example/",
    "//evil.example/",
    "/.//evil.example/",
    "/\\evil.example",
    "javascript:1",
    7,
    null,
    `/?q=${"x".repeat(2000)}`,
  ]) {
    expect(await leadsTo(to), String(to)).toBe(`${ORIGIN}/`);
  }
  for (const to of ["/?q=(a):b!~*&tag=%E5%AD%97", `/?q=${"%25".repeat(110)}`]) {
    expect(await leadsTo(to), to).toBe(ORIGIN + to);
  }
});

it("asks the database for little, and changes nothing by looking", async () => {
  const { cookie } = await signIn();
  const before = await rows("session");
  const asked = vi.spyOn(Object.getPrototypeOf(env.DB), "prepare");
  expect((await session({ Cookie: cookie })).status).toBe(200);
  expect(asked.mock.calls.length).toBeLessThanOrEqual(2);
  asked.mockClear();
  await start();
  await session({ Cookie: "__Host-keepstuff.session_token=made.up" });
  expect(asked).not.toHaveBeenCalled();
  asked.mockRestore();
  expect(await rows("session")).toEqual(before);
});

/** The database, except that statements like this one fail. */
const failingOn = (pattern: RegExp) =>
  new Proxy(env.DB, {
    get(database, name) {
      if (name === "prepare") {
        return (sql: string) => {
          if (pattern.test(sql)) throw new Error("D1_ERROR: Network connection lost.");
          return database.prepare(sql);
        };
      }
      const value = Reflect.get(database, name);
      return typeof value === "function" ? value.bind(database) : value;
    },
  });

it("says so when signing in or out did not work", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { cookie } = await signIn();
  const overrides = { ...google, DB: failingOn(/^delete/i) };
  const out = await send(
    "/api/auth/sign-out",
    { method: "POST", headers: { Cookie: cookie, ...WEBSITE } },
    overrides,
  );
  expect(out.status).toBe(503);
  expect(out.headers.has("Set-Cookie")).toBe(false);
  expect((await session({ Cookie: cookie })).status).toBe(200);

  const { back } = await signIn({}, { ...google, DB: failingOn(/^insert into "session"/i) });
  expect(back.status).toBe(302);
  expect(back.headers.get("Location")).toMatch(/\/sign-in\?.*error=/);
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/example\.com|google-/);
});

it("finishes a sign-in even if the browser does not wait for it", async () => {
  const waitUntil = vi.fn();
  const request = new Request(`${ORIGIN}/api/auth/callback/google`);
  await createApp().fetch(request, { ...env, ...google }, { waitUntil } as never);
  expect(waitUntil).toHaveBeenCalledOnce();
});

it("opens nothing else of Better Auth", async () => {
  const { cookie } = await signIn();
  for (const [method, path] of [
    ["GET", ""],
    ["GET", "/get-session"],
    ["GET", "/ok"],
    ["GET", "/error"],
    ["GET", "/list-sessions"],
    ["POST", "/sign-in/social"],
    ["POST", "/sign-in/email"],
    ["POST", "/sign-up/email"],
    ["POST", "/update-user"],
    ["POST", "/link-social"],
    ["POST", "/callback/google"],
    ["GET", "/google"],
    ["GET", "/sign-out"],
    ["GET", "/callback/google/"],
    ["GET", "/callback/github"],
  ] as const) {
    const init = { method, headers: { Cookie: cookie, ...WEBSITE } };
    expect((await send(`/api/auth${path}`, init, google)).status, `${method} ${path}`).toBe(404);
  }
});

it("stays with Cloudflare Access alone until Google is set up", async () => {
  const { cookie } = await signIn();
  const { GOOGLE_CLIENT_SECRET, ...incomplete } = google as Record<string, string>;
  for (const settings of [{}, incomplete]) {
    expect((await start("/", WEBSITE, settings)).status).toBe(404);
    const refused = await session({ Cookie: cookie }, settings);
    expect(refused.status).toBe(401);
    expect(await refused.json()).not.toHaveProperty("error.details");
  }
  const refused = await session({});
  expect(await refused.json()).toMatchObject({ error: { details: { signInPage: "/sign-in" } } });
});

it("needs only one of the two", async () => {
  const { cookie } = await signIn();
  const access = { "Cf-Access-Jwt-Assertion": await accessToken() };
  expect(await (await session(access)).json()).toEqual({ ok: true, signIn: "access" });
  expect(await (await session({ ...access, Cookie: cookie })).json()).toMatchObject({
    signIn: "google",
  });
  const stranger = { "Cf-Access-Jwt-Assertion": await accessToken({ email: "other@example.com" }) };
  expect((await session(stranger)).status).toBe(403);

  // An outage is no reason to sign in again, and none to turn away who came another way.
  vi.spyOn(console, "error").mockImplementation(() => {});
  const DB = {
    prepare: () => {
      throw new Error("D1_ERROR: Network connection lost.");
    },
  } as never;
  expect((await session({ Cookie: cookie }, { ...google, DB })).status).toBe(503);
  expect((await session({ ...access, Cookie: cookie }, { ...google, DB })).status).toBe(200);
  const over = { "Cf-Access-Jwt-Assertion": await accessToken({ expires: "-1m" }) };
  expect((await session({ ...over, Cookie: cookie }, { ...google, DB })).status).toBe(503);
});

it("has the tables that this version of Better Auth expects", async () => {
  const options = optionsFor({
    database: env.DB,
    origin: ORIGIN,
    secret: "a-secret-of-this-installation-0123456789-abcdef",
    clientId: "id",
    clientSecret: "secret",
    admits: () => false,
  });
  const { toBeCreated, toBeAdded } = await getMigrations(options);
  expect({ toBeCreated, toBeAdded }).toEqual({ toBeCreated: [], toBeAdded: [] });
});
