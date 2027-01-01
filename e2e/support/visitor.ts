// People who have just started a trial. Google itself cannot take part in these tests, so what a
// sign-in leaves behind is written into the local database before the Workers open it. The tests
// of the API sign people in.
import { createHmac } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { SITE_ORIGIN } from "../addresses.ts";

/** One for each test in each browser, so that none finds what another has made. */
export const VISITORS = ["chromium", "webkit"].flatMap((browser) =>
  ["library", "limits", "leaving", "ended", "marked", "out"].map(
    (purpose) => `${browser}-${purpose}`,
  ),
);
export const emailOf = (visitor: string) => `${visitor}@example.com`;
export const nameOf = (visitor: string) => `Visitor ${visitor}`;
/** Where Google would have their picture. Only some have one, as a test has to answer for it. */
export const pictureOf = (visitor: string) =>
  visitor.endsWith("-library") ? `https://lh3.googleusercontent.com/a/${visitor}` : null;

/** For the API Worker. None of them is worth anything outside these tests. */
export const SIGN_IN = {
  GOOGLE_CLIENT_ID: "e2e.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "e2e-only",
  SIGN_IN_SECRET: "e2e-only-0123456789-0123456789-abcdef",
};

const HOUR = 3_600_000;
const at = (hours: number) => `'${new Date(Date.now() + hours * HOUR).toISOString()}'`;

const textOf = (text: string | null) => (text === null ? "NULL" : `'${text}'`);

export const visitorsSql = () =>
  VISITORS.map(
    (id) => `
      INSERT INTO "user" VALUES ('${id}', '${nameOf(id)}', '${emailOf(id)}', 1, ${textOf(pictureOf(id))}, ${at(0)}, ${at(0)});
      INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId")
      VALUES ('${id}', ${at(720)}, '${id}', ${at(0)}, ${at(0)}, '${id}');
      INSERT INTO workspaces (id, name, created_at) VALUES ('guest-${id}', 'Guest', ${at(0)});
      INSERT INTO guests (workspace_id, user_id, person, started_at, ends_at)
      VALUES ('guest-${id}', '${id}', 'person-${id}', ${at(0)}, ${at(24)});`,
  ).join("");

/** Signs a browser in as one of them. */
export async function signInAs(context: BrowserContext, visitor: string) {
  const signature = createHmac("sha256", SIGN_IN.SIGN_IN_SECRET).update(visitor).digest("base64");
  await context.addCookies([
    {
      name: "__Host-keepstuff.session_token",
      value: encodeURIComponent(`${visitor}.${signature}`),
      url: SITE_ORIGIN,
      httpOnly: true,
      secure: true,
    },
  ]);
}
