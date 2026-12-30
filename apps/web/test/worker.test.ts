import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestHarness } from "wrangler";

/** The finished Worker, next to one that stands in for the two it asks. */
const SITE = "https://site.example";
const server = createTestHarness({
  root: import.meta.dirname,
  workers: [
    {
      configPath: "../dist/server/wrangler.json",
      vars: { SITE_ORIGIN: SITE, CONTENT_ORIGIN: "https://pages.example" },
      bindingOverrides: { API: "others", CONTENT: "others" },
    },
    { config: { name: "others", main: "others.js", compatibility_date: "2026-12-17" } },
  ],
});
beforeAll(() => server.listen());
afterAll(() => server.close());

const get = (path: string, who?: string, method = "GET") =>
  server.getWorker().fetch(new URL(path, SITE).href, {
    method,
    redirect: "manual",
    headers: who ? { "Cf-Access-Jwt-Assertion": who } : {},
  });
const policyOf = async (path: string) => {
  const response = await get(path, "owner");
  return {
    policy: response.headers.get("Content-Security-Policy") ?? "",
    text: await response.text(),
  };
};

it("shows the owner's pages only to whom the API Worker lets in", async () => {
  for (const path of ["/", "/settings", "/artifact/lesson", "/artifact/lesson/read", "/items/x"]) {
    const refused = await get(path, "stranger");
    expect(refused.status, path).toBe(401);
    // Its own answer, so nothing of the page is in it.
    expect(await refused.json()).toEqual({
      path: "/admin/api/session",
      method: "GET",
      who: "stranger",
    });
    expect((await get(path)).status, path).toBe(401);
  }

  const page = await get("/artifact/lesson", "owner");
  expect(page.status).toBe(200);
  expect(page.headers.get("Content-Type")).toContain("text/html");
  expect(page.headers.get("Cache-Control")).toBe("private, no-cache");
  const { policy } = await policyOf("/artifact/lesson");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("frame-src https://pages.example");
});

it("changes nothing itself", async () => {
  for (const method of ["POST", "PUT", "DELETE"]) {
    expect((await get("/settings", "owner", method)).status, method).toBe(405);
  }
});

it("sends its files as safely as its pages", async () => {
  const page = await (await get("/", "owner")).text();
  const script = /src="(\/_keepstuff\/assets\/[^"]+)"/.exec(page)?.[1];
  const hashed = "public, max-age=31536000, immutable";
  for (const [path, cached] of [
    [script, hashed],
    ["/_keepstuff/theme.js", "public, max-age=0, must-revalidate"],
  ]) {
    // Files are sent before the Worker is asked, so this goes the way a browser does.
    const { status, headers } = await server.fetch(String(path));
    expect(status).toBe(200);
    expect(headers.get("Cache-Control")).toBe(cached);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(headers.get("Strict-Transport-Security")).toMatch(/max-age/);
  }
});

it("runs only the scripts that it has written into the page itself", async () => {
  const [one, other] = await Promise.all([policyOf("/"), policyOf("/")]);
  const nonceOf = (policy: string) => /'nonce-([^']+)'/.exec(policy)?.[1];
  expect(nonceOf(one.policy)).toBeTruthy();
  expect(nonceOf(one.policy)).not.toBe(nonceOf(other.policy));
  expect(one.policy).not.toContain("unsafe-inline");
  const inline = one.text.match(/<script(?![^>]*\ssrc=)[^>]*>/g) ?? [];
  expect(inline.length).toBeGreaterThan(0);
  for (const tag of inline) expect(tag).toContain(`nonce="${nonceOf(one.policy)}"`);
});

it("passes on what belongs to the other Workers", async () => {
  for (const path of ["/api/v1/items", "/admin/api/items", "/api", "/a/x-1/", "/explore/"]) {
    const answer = await get(path, undefined, "DELETE");
    expect(await answer.json()).toEqual({ path, method: "DELETE", who: null });
  }
});

it("answers plain HTTP only with a redirect", async () => {
  for (const path of ["/", "/a/x-1/", "/api/v1/items?limit=1"]) {
    const response = await get(SITE.replace("https:", "http:") + path);
    expect(response.status).toBe(308);
    expect(response.headers.get("Location")).toBe(SITE + path);
  }
  for (const path of ["/", "/explore/", "/api/v1/items"]) {
    const { headers } = await get(path, "owner");
    expect(headers.get("Strict-Transport-Security")).toMatch(/max-age/);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  }
});
