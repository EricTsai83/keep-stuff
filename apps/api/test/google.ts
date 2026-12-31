import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { ORIGIN, send } from "./helpers.ts";

export const google = {
  GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "client-secret",
  SIGN_IN_SECRET: "a-secret-of-this-installation-0123456789-abcdef",
} as Partial<Env>;
export const WEBSITE = { Origin: ORIGIN, "X-KeepStuff": "1" };
const TOKEN_ADDRESS = "https://oauth2.googleapis.com/token";

export const PICTURE = "https://pictures.example/olivia";

export type Person = { sub?: string; email?: string; email_verified?: boolean; name?: string };
/** Who chooses an account at Google next. */
let person: Person;
export const exchanged: URLSearchParams[] = [];

/** Google as far as KeepStuff sees it, and nobody who has signed in yet. */
export function useGoogle() {
  beforeAll(() => applyD1Migrations(env.DB, env.MIGRATIONS));
  beforeEach(async () => {
    person = {};
    exchanged.length = 0;
    await env.DB.batch(
      ["session", "account", "user"].map((t) => env.DB.prepare(`DELETE FROM "${t}"`)),
    );
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== TOKEN_ADDRESS) throw new Error(`Asked ${request.url}`);
      exchanged.push(new URLSearchParams(await request.text()));
      const { sub = "g-1", email = "Owner@example.com", email_verified = true } = person;
      const { name = "Olivia Owner" } = person;
      const claims = {
        sub,
        email,
        email_verified,
        name,
        picture: PICTURE,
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
        scope: "openid email profile",
      });
    });
  });
  afterEach(() => vi.restoreAllMocks());
}

/** Every cookie that a response sets, the way a browser would send it back. */
export const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .filter((cookie) => !/max-age=0/i.test(cookie))
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

export const start = (
  to: unknown = "/settings?x=1",
  headers: HeadersInit = WEBSITE,
  overrides = google,
) => send("/api/auth/google", { method: "POST", headers, body: JSON.stringify({ to }) }, overrides);

export async function signIn(who: Person = {}, overrides = google) {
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
