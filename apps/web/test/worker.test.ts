import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestHarness } from "wrangler";

/** The finished Worker, next to one that stands in for the two it asks. */
const SITE = "https://site.example";
const start = (vars: Record<string, string>) =>
  createTestHarness({
    root: import.meta.dirname,
    workers: [
      {
        configPath: "../dist/server/wrangler.json",
        vars: { SITE_ORIGIN: SITE, CONTENT_ORIGIN: "https://pages.example" },
        bindingOverrides: { API: "others", CONTENT: "others" },
      },
      { config: { name: "others", main: "others.js", compatibility_date: "2026-12-17", vars } },
    ],
  });
const server = start({});
const closed = start({ CLOSED: "true" });
const trying = start({ TRIAL: "open" });
const full = start({ TRIAL: "full" });
const all = [server, closed, trying, full];
beforeAll(() => Promise.all(all.map((one) => one.listen())));
afterAll(() => Promise.all(all.map((one) => one.close())));

const get = (path: string, who?: string, method = "GET", from = server) =>
  from.getWorker().fetch(new URL(path, SITE).href, {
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
  for (const path of [
    "/dashboard",
    "/settings",
    "/settings/admin",
    "/artifact/lesson",
    "/artifact/lesson/read",
    "/items/x",
  ]) {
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
  expect(policy).toContain("img-src 'self' data: https://lh3.googleusercontent.com;");
});

it("leads to the page for signing in, and from there back, where there is one", async () => {
  const visit = (path: string, cookie: string) =>
    server.getWorker().fetch(new URL(path, SITE).href, {
      redirect: "manual",
      headers: { Cookie: cookie },
    });
  const refused = await visit("/artifact/lesson?version=2", "session=over");
  expect(refused.status).toBe(302);
  expect(refused.headers.get("Location")).toBe("/sign-in?to=%2Fartifact%2Flesson%3Fversion%3D2");
  expect(refused.headers.get("Cache-Control")).toBe("no-store");
  expect((await visit("/dashboard", "session=over")).headers.get("Location")).toBe(
    "/sign-in?to=%2Fdashboard",
  );
  const outage = await visit("/settings", "session=unknown");
  expect(outage.status).toBe(503);
  await outage.text();
  const allowed = await visit("/settings", "session=owner");
  expect(allowed.status).toBe(200);
  await allowed.text();

  // The home page is for everybody else, and also there if nobody can say who it is.
  const home = await visit("/", "session=owner");
  expect(home.status).toBe(302);
  expect(home.headers.get("Location")).toBe("/dashboard");
  expect(home.headers.get("Cache-Control")).toBe("no-store");
  for (const cookie of ["session=over", "session=unknown"]) {
    const shown = await visit("/", cookie);
    expect(shown.status, cookie).toBe(200);
    expect(await shown.text()).toContain("Host your own.");
  }
  expect((await get("/", "owner")).headers.get("Location")).toBe("/dashboard");

  const page = await visit("/sign-in?to=%2Fsettings", "");
  expect(page.status).toBe(200);
  expect(page.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  // Nobody has a picture yet.
  expect(page.headers.get("Content-Security-Policy")).toContain("img-src 'self' data:;");
  expect(await page.text()).toContain("Continue with Google");
  const again = await visit("/sign-in?error=not_allowed", "");
  expect(await again.text()).toContain("This Google account can’t manage this site");
});

it("offers a trial only while the API Worker says that somebody new can start one", async () => {
  const read = async (path: string, from: typeof server) =>
    (await get(path, undefined, "GET", from)).text();
  const offer = "Try KeepStuff for 24 hours";
  const page = await read("/sign-in", trying);
  expect(page).toContain(offer);
  // Said before anybody signs in, as nothing can be brought back.
  expect(page).toContain("deleted for good within the hour");
  expect(page).toContain("What is stored about you");
  expect(page).not.toContain(" style=");
  expect(await read("/", trying)).toContain("Try it for a day");

  // Also where the API Worker is down, or an older one that knows nothing about trials.
  for (const from of [server, closed, full]) {
    expect(await read("/sign-in", from)).not.toContain(offer);
    expect(await read("/", from)).not.toContain("Try it for a day");
  }
  expect(await read("/sign-in", full)).toContain("All places for new trials are taken");
  const over = await read("/sign-in?error=trial_over", trying);
  expect(over).toContain("Your trial is over");
  expect(over).not.toContain(offer);
});

it("tells everybody what is stored about them, also while nothing else works", async () => {
  for (const from of [server, closed, trying]) {
    // Without looking at who it is.
    for (const who of [undefined, "stranger"]) {
      const page = await get("/privacy", who, "GET", from);
      expect(page.status).toBe(200);
      const policy = page.headers.get("Content-Security-Policy") ?? "";
      expect(policy).toContain("default-src 'none'");
      expect(policy).not.toContain("unsafe-inline");
      const text = await page.text();
      expect(text).toContain("<title>Privacy · KeepStuff</title>");
      expect(text).toContain(`<link rel="canonical" href="${SITE}/privacy"`);
      expect(text).toContain("From Google: your name, email address and account number");
      expect(text).toContain("two things remain");
      expect(text).not.toContain(" style=");
      // Everybody who hosts KeepStuff has this page, so nothing in it may be about one of them.
      expect(text).not.toMatch(/ericts|EricTsai|mailto:/);
    }
  }
  // Google wants the link on the home page. The other one is there before anybody signs in.
  for (const from of [server, trying, full]) {
    for (const path of ["/", "/sign-in"]) {
      expect(await (await get(path, undefined, "GET", from)).text()).toContain('href="/privacy"');
    }
  }
});

it("opens the latest version if the address asks for none that there can be", async () => {
  expect((await get("/artifact/lesson?version=16", "owner")).status).toBe(200);
  for (const version of ["0x10", "1e1", "0", "-1", "1.5", "latest"]) {
    const { headers } = await get(`/artifact/lesson?version=${version}`, "owner");
    expect(headers.get("Location"), version).toBe("/artifact/lesson");
  }
});

it("changes nothing itself", async () => {
  for (const method of ["POST", "PUT", "DELETE"]) {
    expect((await get("/settings", "owner", method)).status, method).toBe(405);
  }
});

it("sends its files as safely as its pages", async () => {
  const page = await (await get("/explore/")).text();
  // Named after their content, so that a new one is never taken for the old one.
  const named = (file: string) =>
    new RegExp(`"(/_keepstuff/assets/${file}-[\\w-]{8}\\.\\w+)"`).exec(page)?.[1];
  const hashed = "public, max-age=31536000, immutable";
  const asked = "public, max-age=0, must-revalidate";
  for (const [path, cached] of [
    [named("index"), hashed],
    [named("styles"), hashed],
    [named("geist"), hashed],
    [named("logo-light"), hashed],
    [named("logo-dark"), hashed],
    ["/_keepstuff/theme.css", asked],
    ["/_keepstuff/favicon.ico", asked],
  ]) {
    // Files are sent before the Worker is asked, so this goes the way a browser does.
    const response = await server.fetch(String(path));
    const { status, headers } = response;
    expect(status).toBe(200);
    await response.text(); // The harness cannot stop before somebody has read all of a file.
    expect(headers.get("Cache-Control")).toBe(cached);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(headers.get("Strict-Transport-Security")).toMatch(/max-age/);
  }
});

it("runs only the scripts that it has written into the page itself", async () => {
  const [one, other] = await Promise.all([policyOf("/dashboard"), policyOf("/dashboard")]);
  const nonceOf = (policy: string) => /'nonce-([^']+)'/.exec(policy)?.[1];
  expect(nonceOf(one.policy)).toBeTruthy();
  expect(nonceOf(one.policy)).not.toBe(nonceOf(other.policy));
  expect(one.policy).not.toContain("unsafe-inline");
  const inline = one.text.match(/<script(?![^>]*\ssrc=)[^>]*>/g) ?? [];
  expect(inline.length).toBeGreaterThan(0);
  for (const tag of inline) expect(tag).toContain(`nonce="${nonceOf(one.policy)}"`);
});

it("makes a page for everyone again only if something about it is new", async () => {
  const ask = (path: string, headers: Record<string, string>, from = server) =>
    from.getWorker().fetch(new URL(path, SITE).href, { redirect: "manual", headers });
  const etagOf = async (path: string, from = server) => {
    const response = await ask(path, {}, from);
    expect(response.status, path).toBe(200);
    await response.text();
    return response.headers.get("ETag") ?? "";
  };
  for (const path of ["/", "/sign-in", "/explore", "/explore/?q=css", "/a/lesson", "/privacy"]) {
    const [one, other] = [await ask(path, {}), await ask(path, { Cookie: "session=over" })];
    // Cloudflare may keep it, but has to ask each time whether it is still right.
    expect(one.headers.get("Cache-Control"), path).toBe("no-cache");
    const etag = one.headers.get("ETag") ?? "";
    expect(etag).toMatch(/^W\/"[\da-f]{64}"$/);
    expect(other.headers.get("ETag")).toBe(etag);
    const [text, others] = [await one.text(), await other.text()];
    // All that differs is when each was made.
    expect(others.replace(/\b\d{13}\b/g, "")).toBe(text.replace(/\b\d{13}\b/g, ""));
    for (const known of [etag, etag.slice(2)]) {
      const again = await ask(path, { "If-None-Match": known });
      expect(again.status, path).toBe(304);
      expect(again.headers.get("ETag")).toBe(etag);
      // That of the page stays, as it names the scripts in it.
      expect(again.headers.has("Content-Security-Policy")).toBe(false);
    }
    expect((await ask(path, { "If-None-Match": '"old"' })).status, path).toBe(200);
  }
  expect(await etagOf("/", trying)).not.toBe(await etagOf("/", full));
  // Who is signed in goes on, whatever their browser has kept.
  const home = { "If-None-Match": await etagOf("/"), Cookie: "session=owner" };
  expect((await ask("/", home)).headers.get("Location")).toBe("/dashboard");

  // What is gone or closed is not there, also for whoever had it.
  const known = { "If-None-Match": await etagOf("/a/lesson") };
  for (const [path, from, status] of [
    ["/a/missing", server, 404],
    ["/a/lesson", closed, 503],
    ["/explore", closed, 503],
  ] as const) {
    for (const headers of [known, { "If-None-Match": "*" }]) {
      const response = await ask(path, headers, from);
      expect(response.status, path).toBe(status);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.has("ETag")).toBe(false);
      await response.text();
    }
  }
  // Only the browser of whoever has the link keeps it.
  const linked = await ask("/a/linked?sk=key", {});
  expect(linked.headers.get("Cache-Control")).toBe("private, no-cache");
  await linked.text();
});

it("names the scripts of a page for everyone by their content", async () => {
  for (const path of ["/", "/sign-in", "/explore", "/a/lesson", "/a/linked?sk=key", "/privacy"]) {
    const response = await get(path);
    const policy = response.headers.get("Content-Security-Policy") ?? "";
    const page = await response.text();
    expect(policy, path).not.toMatch(/nonce-|unsafe-inline/);
    expect(page).not.toContain("nonce");
    const inline = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)];
    expect(inline.length).toBeGreaterThan(0);
    const named = inline.map(([, script = ""]) => {
      const hash = createHash("sha256").update(script).digest("base64");
      return `'sha256-${hash}'`;
    });
    const allowed = /script-src 'self' ([^;]+);/.exec(policy)?.[1]?.split(" ");
    expect(new Set(allowed), path).toEqual(new Set(named));
  }
});

it("lists what is public before any script runs, and never as markup", async () => {
  const response = await get("/explore/");
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-cache");
  expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors https:");
  const page = await response.text();
  expect(page).toContain("&lt;script&gt;alert(1)");
  expect(page).not.toMatch(/<script>alert/);
  expect(page).toContain('href="https://site.example/a/lesson"');
  expect(page).toContain("2026-05-04 03:02 UTC");
  // The page's policy refuses them.
  expect(page).not.toContain(" style=");

  expect(await (await get("/explore/?q=CSS")).text()).toContain('href="https://site.example/a/');
  const none = await (await get("/explore/?q=2026")).text();
  expect(none).toContain("Nothing found for “2026”");
  expect(none).not.toContain('href="https://site.example/a/');
  expect(none).toMatch(/<a [^>]*href="\/explore\/"[^>]*>Show all pages/);
  // A field would drop the break, and look for one word.
  const { headers } = await get("/explore/?q=2026%0A2027");
  expect(headers.get("Location")).toBe("/explore/?q=2026+2027");
});

it("says what KeepStuff is to anyone, whatever the content Worker says", async () => {
  const response = await get("/", undefined, "GET", closed);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-cache");
  const page = await response.text();
  expect(page).toContain("Good AI answers deserve");
  expect(page).toContain("Host your own.");
  // What the owner makes public does not change it.
  expect(page).not.toContain("https://pages.example");
  expect(page).not.toContain(" style=");
  expect(page).toContain('<link rel="canonical" href="https://site.example/"');
  const signIn = await (await get("/sign-in", undefined, "GET", closed)).text();
  const shown = /<img [^>]*src="(\/[^"]+\.webp)"/.exec(signIn)?.[1];
  const preview = /property="og:image" content="https:\/\/site\.example(\/[^"]+\.png)"/.exec(
    page,
  )?.[1];
  for (const [path, type] of [
    [shown, "image/webp"],
    [preview, "image/png"],
  ]) {
    const file = await server.fetch(String(path));
    expect(file.headers.get("Content-Type")).toBe(type);
    await file.arrayBuffer();
  }
});

it("has the page behind a share link ready before any script runs", async () => {
  const response = await get("/a/lesson");
  expect(response.status).toBe(200);
  const page = await response.text();
  expect(page).toMatch(/<template><iframe [^>]*src="https:\/\/pages\.example\/a\/lesson\/v\/3\/"/);
  expect(page).toMatch(/<noscript[^>]*><iframe /);
  expect(page).toContain("&lt;script&gt;alert(1)");
  expect(page).not.toMatch(/<script>alert/);
  expect(page).toContain("2026-05-04 03:02 UTC");
  expect(page).not.toContain(" style=");

  expect(response.headers.has("X-Robots-Tag")).toBe(false);
  const linked = await get("/a/linked?sk=key");
  expect(linked.headers.get("X-Robots-Tag")).toBe("noindex");
  await linked.text();
  // Something may have added to a link. What it came with is what counts.
  const twice = await get("/a/linked?sk=key&sk=other");
  expect(twice.status).toBe(200);
  await twice.text();
  expect((await get("/a/linked?sk=other")).status).toBe(404);

  // Links from before the key moved to the query, and with a slash that does not belong there.
  for (const path of ["/a/older/", "/a/older", "/a/lesson/"]) {
    const { status, headers } = await get(path);
    expect(status, path).toBeGreaterThanOrEqual(302);
    expect(headers.get("Location"), path).toBe("/a/lesson");
  }
  const missing = await get("/a/missing");
  expect(missing.status).toBe(404);
  expect(await missing.text()).toContain("Ask them for the full link");
  const later = await get("/a/lesson", undefined, "GET", closed);
  expect(later.status).toBe(503);
  expect(await later.text()).toContain("Closed for maintenance");
});

it("tells an address that is wrong from one that cannot be shown right now", async () => {
  const missing = await get("/nothing/here");
  expect(missing.status).toBe(404);
  expect(missing.headers.get("Cache-Control")).toBe("no-store");
  expect(await missing.text()).toContain("Page not found");

  const later = await get("/explore/", undefined, "GET", closed);
  expect(later.status).toBe(503);
  expect(later.headers.get("Retry-After")).toBe("30");
  expect(later.headers.get("X-KeepStuff-Maintenance")).toBe("true");
  expect(later.headers.get("Cache-Control")).toBe("no-store");
  expect(await later.text()).toContain("Closed for maintenance");
});

it("passes on what belongs to the other Workers", async () => {
  for (const path of ["/api/v1/items", "/admin/api/items", "/api"]) {
    const answer = await get(path, undefined, "DELETE");
    expect(await answer.json()).toEqual({ path, method: "DELETE", who: null });
  }
  const versions = await get("/a/lesson/versions.json");
  expect(await versions.json()).toMatchObject({ path: "/a/lesson/versions.json" });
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
