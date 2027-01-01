import type { BrowserContext } from "@playwright/test";
import { Cli, createToken, expect, SITE_ORIGIN, test } from "../support/keepstuff.ts";
import { emailOf, nameOf, pictureOf, signInAs } from "../support/visitor.ts";

const SCOPES = ["read", "write", "publish"];
const settings = "/settings";
const API = /\/admin\/api\//;
const SESSION = /\/admin\/api\/session$/;
const sessionOf = async ({ request }: BrowserContext) =>
  (await request.get(`${SITE_ORIGIN}/admin/api/session`)).json();

test("somebody who tries KeepStuff has a library of their own, and nothing of the owner", async ({
  page,
  context,
  browserName,
  cli,
  word,
  writePage,
}) => {
  const owned = await cli.create(await writePage(`${word} of the owner`));
  await page.goto("/dashboard");
  await expect(page.getByText(`${word} of the owner`).first()).toBeVisible();
  // It has to know who that is by now, or it would not ask again.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("keepstuff-owner"))).toBe("1");
  // At first Google has no answer for the picture.
  const visitor = `${browserName}-library`;
  let picture = "";
  await page.route(pictureOf(visitor) ?? "", (route) =>
    picture
      ? route.fulfill({ contentType: "image/svg+xml", body: picture })
      : route.fulfill({ status: 404 }),
  );
  // As if they had signed in with another tab, and then came back to this one.
  await signInAs(context, `${browserName}-library`);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
  await expect(page.getByRole("heading", { name: "Keep your first page" })).toBeVisible();
  await expect(page.getByText(/^This is a trial\. It ends tomorrow/)).toBeVisible();
  // The site's own address leads them there as well.
  await page.clock.install();
  await page.goto("/");
  await expect(page).toHaveURL("/dashboard");

  // They can get started without leaving the instructions.
  const steps = page.getByRole("main").getByRole("listitem");
  await expect(steps.nth(0)).toContainText("npm install --global keepstuff");
  await expect(steps.nth(1)).toContainText(`keepstuff login --url ${SITE_ORIGIN}`);
  await expect(steps.nth(2)).toContainText("keepstuff skill install");
  await page.getByRole("button", { name: "New token" }).click();
  await expect(page).toHaveURL("/dashboard");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("checkbox")).toHaveCount(SCOPES.length);
  await dialog.getByLabel("Name").fill("My computer");
  await dialog.getByRole("button", { name: "Create token" }).click();
  const secret = dialog.locator("[data-token] code");
  const theirs = new Cli(SITE_ORIGIN, await secret.innerText());
  const { id } = await theirs.create(await writePage(`${word} of a visitor`), "--tag", word);

  // The first page arriving must not take the one copy of the token away.
  const refreshed = page.waitForResponse(/\/admin\/api\/items\?/);
  await page.clock.fastForward(11_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
  await (await refreshed).finished();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(secret).toBeVisible();
  await dialog.getByRole("button", { name: "Close anyway" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
  await page.reload();
  const tag = page.getByRole("group", { name: "Tags", exact: true }).getByRole("button", {
    name: word,
    exact: true,
  });
  await tag.click();
  await expect(tag).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /^Rename tag/ })).toHaveCount(0);
  await page.goto(`/artifact/${id}`);
  const preview = page.locator("[data-part=preview] iframe").contentFrame();
  await expect(preview.getByRole("heading")).toHaveText(`${word} of a visitor`);
  // They can look at who can view it, and why nobody else can.
  await page.getByRole("combobox", { name: "Who can view" }).click();
  await expect(page.getByText("Sharing is for the owner of this site.")).toBeVisible();
  for (const name of ["Link only", "Public"])
    await expect(page.getByRole("option", { name })).toBeDisabled();
  await expect(page.getByRole("option", { name: "Private" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);

  // Each sees only what is their own, in the browser as well as with the CLI.
  await page.goto(`/artifact/${owned.id}`);
  await expect(page.getByText(`${word} of the owner`)).toHaveCount(0);
  expect(await theirs.run("history", owned.id)).toMatchObject({ ok: false });
  expect(await cli.run("history", id)).toMatchObject({ ok: false });
  const shared = await theirs.run("share", id, "--to", "public", "--expected-version", "1");
  expect(shared).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });

  // Which of their accounts it is. The page's policy lets the picture load from Google.
  const account = page.getByRole("button", { name: "Account" });
  await expect(account).toHaveText("V");
  await expect(account.locator("img")).toHaveCount(0);
  picture = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"/>';
  await page.goto(settings);
  await expect
    .poll(() => account.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(96);
  // All that the inbox has is for the owner.
  await expect(page.getByRole("button", { name: /^Inbox/ })).toHaveCount(0);
  await account.click();
  await expect(page.getByText(nameOf(visitor))).toBeVisible();
  await expect(page.getByText(emailOf(visitor))).toBeVisible();
  await expect(page.getByText(/Your trial ends tomorrow/)).toBeVisible();
  // The keyboard stays in there.
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    await expect(page.getByRole("dialog").locator(":focus")).toHaveCount(1);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(account).toBeFocused();
  // No tabs, as there is only one, and the address of the other leads here.
  const tabs = page.getByRole("navigation", { name: "Settings" });
  await expect(tabs).toHaveCount(0);
  await page.goto(`${settings}/admin`);
  await expect(page).toHaveURL(settings);
  await expect(page.getByRole("heading", { name: "Access tokens" })).toBeVisible();
  await expect(tabs).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^(System|Trials)$/ })).toHaveCount(0);
  await page.getByRole("button", { name: "New token" }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(SCOPES.length);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await account.click();
  await page.getByRole("link", { name: "What is stored about you" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Privacy" })).toBeVisible();
});

test("a trial says what there is too much of", async ({
  page,
  context,
  browserName,
  word,
  writePage,
}) => {
  await signInAs(context, `${browserName}-limits`);
  await page.goto(settings);
  const token = await createToken(page.request, SITE_ORIGIN, SCOPES);
  const theirs = new Cli(SITE_ORIGIN, token);
  const { id } = await theirs.create(await writePage(`${word} 1`));
  for (const number of [2, 3]) await theirs.create(await writePage(`${word} ${number}`));
  expect(await theirs.run("publish", await writePage(`${word} 4`))).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining("at most 3 pages") },
  });
  for (const version of [1, 2, 3, 4]) {
    await theirs.publish(id, await writePage(`${word} v${version + 1}`), version);
  }
  await page.goto(`/artifact/${id}?version=1`);
  await page.getByRole("button", { name: "Restore…" }).first().click();
  await page.getByRole("alertdialog").getByRole("button").last().click();
  await expect(page.getByText("A page of a trial has at most 5 versions.")).toBeVisible();
});

test("signing out leads to the home page", async ({ page, context, browserName }) => {
  await signInAs(context, `${browserName}-leaving`);
  await page.goto(settings);
  expect(await sessionOf(context)).toHaveProperty("guest");
  const account = page.getByRole("button", { name: "Account" });
  // Without a picture.
  await expect(account).toHaveText("V");
  await account.click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Good AI answers deserve a link.",
  );
  // On this computer, whoever is not signed in is the owner.
  expect(await sessionOf(context)).not.toHaveProperty("guest");
});

test("nobody sees what the owner has before it is clear who they are", async ({
  page,
  context,
  browserName,
}) => {
  await signInAs(context, `${browserName}-marked`);
  // As if the owner had used this browser before.
  await page.addInitScript(() => localStorage.setItem("keepstuff-owner", "1"));
  const asked: string[] = [];
  page.on("request", (request) => asked.push(new URL(request.url()).pathname));
  let answer = () => {};
  const held = new Promise<void>((done) => {
    answer = done;
  });
  await page.route(SESSION, async (route) => {
    await held;
    await route.continue();
  });
  const tabs = page.getByRole("navigation", { name: "Settings" });
  const ofOwner = page.getByText(/^(Only you, the owner|System$|Trials$)/);
  await page.goto(`${settings}/admin`);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
  await expect(tabs).toHaveCount(0);
  await expect(ofOwner).toHaveCount(0);
  answer();
  await expect(page).toHaveURL(settings);
  await expect(page.getByRole("button", { name: "Account" })).toBeVisible();
  await expect(tabs).toHaveCount(0);
  await expect(ofOwner).toHaveCount(0);
  expect(asked).toContain("/admin/api/session");
  expect(asked).not.toContain("/admin/api/trials");
});

test("without an answer to who it is, Settings has no tabs and does not ask over and over", async ({
  page,
}) => {
  let asked = 0;
  await page.route(SESSION, (route) => {
    asked += 1;
    return route.fulfill({ status: 401, body: "Sign in" });
  });
  const tabs = page.getByRole("navigation", { name: "Settings" });
  await page.goto(settings);
  await expect(page.getByRole("heading", { name: "Access tokens" })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(tabs).toHaveCount(0);
  expect(asked).toBeLessThan(10);

  await page.goto(`${settings}/admin`);
  await expect(page.getByRole("button", { name: "Sign in again" })).toBeVisible();
  await expect(tabs).toHaveCount(0);
  // It may come back by itself before anybody presses the button.
  await page.unroute(SESSION);
  await page.reload();
  await expect(tabs.getByRole("link", { name: "Admin" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "System" })).toBeVisible();
});

test("who has a trial is gone from the page with the sign-in, but not in an outage", async ({
  page,
  context,
  browserName,
}) => {
  const tabs = page.getByRole("navigation", { name: "Settings" });
  const person = page.getByText(emailOf(`${browserName}-marked`));
  const comeBack = () =>
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await page.goto(`${settings}/admin`);
  await expect(person).toBeVisible();
  let status = 503;
  let asked = 0;
  await page.route(API, (route) => {
    if (SESSION.test(route.request().url())) asked += 1;
    return route.fulfill({ status, body: "{}" });
  });
  await comeBack();
  // It tries twice more before it gives up.
  await expect.poll(() => asked, { timeout: 15_000 }).toBe(3);
  await page.waitForTimeout(300);
  await expect(person).toBeVisible();
  await expect(tabs).toBeVisible();

  status = 401;
  await comeBack();
  await expect(page.getByRole("button", { name: "Sign in again" })).toBeVisible();
  await expect(person).toHaveCount(0);
  await expect(tabs).toHaveCount(0);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Access tokens" })).toBeVisible();
  await expect(tabs).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole("button", { name: "Sign in again" })).toBeVisible();
  await expect(person).toHaveCount(0);

  // Another answer than a refusal does not say that they are signed in again.
  status = 503;
  const failed = page.waitForResponse(/\/admin\/api\/tokens$/);
  await page.getByRole("link", { name: "Settings" }).click();
  await failed;
  await expect(page.getByRole("heading", { name: "Access tokens" })).toBeVisible();
  await expect(tabs).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole("button", { name: "Sign in again" })).toBeVisible();
  await expect(person).toHaveCount(0);

  // They are, in another window next to this one.
  await page.unroute(API);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(tabs).toBeVisible();
  await tabs.getByRole("link", { name: "Admin" }).click();
  await expect(person).toBeVisible();

  // And now somebody else is, after the owner has left.
  await page.route(API, (route) => route.fulfill({ status: 401, body: "{}" }));
  await comeBack();
  await expect(person).toHaveCount(0);
  await page.evaluate(
    (address) => {
      const look = () => {
        if (document.body.textContent?.includes(address)) sessionStorage.setItem("seen", "yes");
      };
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
    },
    emailOf(`${browserName}-marked`),
  );
  await signInAs(context, `${browserName}-limits`);
  await page.unroute(API);
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Account" }).click();
  await expect(page.getByText(emailOf(`${browserName}-limits`))).toBeVisible();
  await expect(tabs).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("seen"))).toBeNull();
});

for (const first of ["leaves", "returns"] as const) {
  test(`an old answer to who it is does not count once the owner ${first}`, async ({
    page,
    browserName,
  }) => {
    const tabs = page.getByRole("navigation", { name: "Settings" });
    const person = page.getByText(emailOf(`${browserName}-marked`));
    const again = page.getByRole("button", { name: "Sign in again" });
    let isIn = true;
    let held: Promise<void> | null = null;
    /** The next answer to who it is says how it was when that was asked, and comes late. */
    const askLate = async () => {
      let answer = () => {};
      held = new Promise((done) => {
        answer = done;
      });
      const asked = page.waitForRequest(SESSION);
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
      );
      await asked;
      return () => answer();
    };
    await page.route(API, async (route) => {
      const wait = SESSION.test(route.request().url()) ? held : null;
      if (wait) held = null;
      const response = isIn ? await route.fetch() : null;
      await wait;
      await route.fulfill(response ? { response } : { status: 401, body: "{}" });
    });
    await page.goto(`${settings}/admin`);
    await expect(person).toBeVisible();

    if (first === "leaves") {
      const answer = await askLate();
      // The route has looked by now whether they are signed in.
      await page.waitForTimeout(200);
      isIn = false;
      await tabs.getByRole("link", { name: "Personal" }).click();
      await expect(tabs).toHaveCount(0);
      answer();
      await page.waitForTimeout(300);
      await expect(tabs).toHaveCount(0);
      await page.goBack();
      await expect(again).toBeVisible();
      await expect(person).toHaveCount(0);
      return;
    }
    isIn = false;
    (await askLate())();
    await expect(again).toBeVisible();
    const answer = await askLate();
    await page.waitForTimeout(200);
    isIn = true;
    const tokens = page.waitForResponse(/\/admin\/api\/tokens$/);
    await page.getByRole("link", { name: "Settings" }).click();
    await tokens;
    await page.waitForTimeout(200);
    answer();
    await expect(tabs).toBeVisible();
  });
}

test("a late refusal from before the owner came back does not sign them out again", async ({
  page,
  browserName,
}) => {
  const person = page.getByText(emailOf(`${browserName}-marked`));
  const comeBack = () =>
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  let isIn = true;
  let refuse = () => {};
  const held = new Promise<void>((done) => {
    refuse = done;
  });
  await page.route(API, async (route) => {
    if (isIn) return route.continue();
    if (route.request().url().endsWith("/tokens")) await held;
    await route.fulfill({ status: 401, body: "{}" });
  });
  await page.goto(`${settings}/admin`);
  await expect(person).toBeVisible();
  isIn = false;
  await comeBack();
  await expect(person).toHaveCount(0);
  const asked = page.waitForRequest(/\/admin\/api\/tokens$/);
  await page.getByRole("link", { name: "Settings" }).click();
  await asked;
  await page.goBack();
  await expect(page.getByRole("button", { name: "Sign in again" })).toBeVisible();
  isIn = true;
  await comeBack();
  await expect(person).toBeVisible();
  const refused = page.waitForResponse(/\/admin\/api\/tokens$/);
  refuse();
  await refused;
  await page.waitForTimeout(300);
  await expect(person).toBeVisible();
  await expect(page.getByText("Your sign-in has expired")).toHaveCount(0);
});

test("an answer to who it is that nobody waits for any more does not count", async ({
  page,
  browserName,
}) => {
  const tabs = page.getByRole("navigation", { name: "Settings" });
  const again = page.getByRole("button", { name: "Sign in again" });
  let isIn = true;
  let answer = () => {};
  let held: Promise<void> | null = null;
  await page.route(API, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!isIn) {
      if (path.endsWith("/session")) return route.fulfill({ status: 401, body: "{}" });
      // Nothing else says anything about who is signed in.
      if (!path.endsWith("/rebuild")) return route.fulfill({ status: 503, body: "{}" });
      const nothing = { processed: 0, missingFiles: [], conflicts: [], nextCursor: null };
      return route.fulfill({ json: { phase: "files", ...nothing } });
    }
    const wait = path.endsWith("/session") ? held : null;
    const response = await route.fetch();
    if (path.endsWith("/system")) {
      return route.fulfill({ response, json: { ...(await response.json()), maintenance: true } });
    }
    await wait;
    // The page may have given up on it.
    await route.fulfill({ response }).catch(() => {});
  });
  await page.goto(`${settings}/admin`);
  const address = emailOf(`${browserName}-marked`);
  await expect(page.getByText(address)).toBeVisible();
  held = new Promise((done) => {
    answer = done;
  });
  const asked = page.waitForRequest(SESSION);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
  await asked;
  await page.waitForTimeout(200);
  isIn = false;
  // Once that is over, everything is asked anew.
  await page.getByRole("button", { name: "Start rebuild" }).click();
  await expect(again).toBeVisible();
  // Not even for a moment.
  await page.evaluate((text) => {
    new MutationObserver(() => {
      if (document.body.textContent?.includes(text)) document.body.dataset.seen = "yes";
    }).observe(document.body, { childList: true, subtree: true });
  }, address);
  answer();
  await page.waitForTimeout(500);
  await expect(page.locator("body")).not.toHaveAttribute("data-seen");
  await expect(again).toBeVisible();
  await expect(tabs).toHaveCount(0);
});

test("who signs out but stays, as a rebuild is running, sees nothing of the owner any more", async ({
  page,
  browserName,
}) => {
  const answers: [RegExp, object][] = [
    [SESSION, { signIn: "google", name: "Owner", email: "owner@example.com" }],
    [/\/admin\/api\/system$/, { maintenance: true }],
  ];
  for (const [address, more] of answers) {
    await page.route(address, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), ...more } });
    });
  }
  // It goes on until the page is closed.
  await page.route(/\/rebuild$/, () => {});
  await page.route(/\/api\/auth\/sign-out$/, (route) => route.fulfill({ json: {} }));
  const person = page.getByText(emailOf(`${browserName}-marked`));
  await page.goto(`${settings}/admin`);
  await expect(person).toBeVisible();
  await page.getByRole("button", { name: "Start rebuild" }).click();
  await page.getByRole("button", { name: "Account" }).click();
  const question = page.waitForEvent("dialog");
  const press = page.getByRole("button", { name: "Sign out" }).click();
  const dialog = await question;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await press;
  await expect(page).toHaveURL(`${settings}/admin`);
  await expect(person).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Settings" })).toHaveCount(0);
  await expect(page.getByText("Your sign-in has expired").first()).toBeVisible();
});

test("a window next to the one where the owner leaves shows nothing of theirs either", async ({
  page,
  context,
  browserName,
}) => {
  const tabs = page.getByRole("navigation", { name: "Settings" });
  const person = page.getByText(emailOf(`${browserName}-marked`));
  let isIn = true;
  await page.route(API, (route) =>
    isIn ? route.continue() : route.fulfill({ status: 401, body: "{}" }),
  );
  await page.goto(`${settings}/admin`);
  await expect(person).toBeVisible();
  const other = await context.newPage();
  await other.route(SESSION, async (route) => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({ response, json: { ...session, signIn: "google", name: "Owner" } });
  });
  await other.route(/\/api\/auth\/sign-out$/, (route) => route.fulfill({ json: {} }));
  // On this computer, the home page would take them for the owner again.
  await other.route(`${SITE_ORIGIN}/`, (route) =>
    route.fulfill({ contentType: "text/html", body: "Home" }),
  );
  await other.goto(settings);
  await other.getByRole("button", { name: "Account" }).click();
  await expect(person).toBeVisible();
  isIn = false;
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(person).toHaveCount(0);
  await expect(tabs).toHaveCount(0);

  // The owner comes back over there.
  isIn = true;
  await other.goto(settings);
  await expect(person).toBeVisible();

  // They leave again, and then somebody else signs in.
  isIn = false;
  await other.getByRole("button", { name: "Account" }).click();
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(person).toHaveCount(0);
  isIn = true;
  await signInAs(context, `${browserName}-limits`);
  await other.unroute(SESSION);
  await other.goto(settings);
  await expect(page).toHaveURL(settings);
  await expect(person).toHaveCount(0);
  await expect(tabs).toHaveCount(0);
  await other.close();
});

test("the tabs push nothing down when they come", async ({ page }) => {
  await page.goto(settings);
  const tabs = page.getByRole("navigation", { name: "Settings" });
  await expect(tabs).toBeVisible();
  let answer = () => {};
  const held = new Promise<void>((done) => {
    answer = done;
  });
  await page.route(SESSION, async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  const first = page.getByRole("heading", { name: "Access tokens" });
  await expect(first).toBeVisible();
  await expect(tabs).toHaveCount(0);
  const before = (await first.boundingBox())?.y;
  answer();
  await expect(tabs).toBeVisible();
  expect((await first.boundingBox())?.y).toBe(before);
});

test("each tab starts at its top", async ({ page }) => {
  await page.route(/\/admin\/api\/tokens$/, (route) =>
    route.fulfill({
      json: {
        tokens: Array.from({ length: 40 }, (_, i) => ({
          id: `t${i}`,
          name: `Token ${i}`,
          scopes: ["read"],
          createdAt: "2026-01-01T00:00:00.000Z",
          lastUsedAt: null,
        })),
      },
    }),
  );
  const tabs = page.getByRole("navigation", { name: "Settings" });
  const admin = tabs.getByRole("link", { name: "Admin" });
  const title = page.getByRole("heading", { level: 1 });
  // On a low screen the header scrolls along, so something else scrolls.
  for (const height of [700, 500]) {
    await page.setViewportSize({ width: 1000, height });
    await page.goto(settings);
    await expect(admin).toBeVisible();
    await page.getByText("Token 39", { exact: true }).scrollIntoViewIfNeeded();
    await expect(title).not.toBeInViewport();
    // The way there from a notice, which stays where it is while the page scrolls.
    await admin.evaluate((link: HTMLElement) => link.click());
    await expect(page.getByRole("heading", { name: "System" })).toBeVisible();
    await expect(title).toBeInViewport();
  }
});

test("the owner opens trials, sees who tries KeepStuff, and ends one", async ({
  page,
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "The whole site has one switch, so one test turns it.");
  const visitor = await browser.newContext({ ignoreHTTPSErrors: true });
  await signInAs(visitor, `${browserName}-ended`);
  const email = emailOf(`${browserName}-ended`);
  expect(await sessionOf(visitor)).toHaveProperty("guest");

  await page.goto(settings);
  await expect(page.getByRole("heading", { name: "Access tokens" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "System" })).toHaveCount(0);
  const tab = page.getByRole("link", { name: "Admin" });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Access tokens" })).toHaveCount(0);
  const trials = page.locator("section", { has: page.getByRole("heading", { name: "Trials" }) });
  await expect(page.getByRole("heading", { name: /^(System|Trials)$/ })).toHaveText([
    "System",
    "Trials",
  ]);
  await trials.getByRole("button", { name: "Open trials" }).click();
  await expect(trials.getByText("New people can start.")).toBeVisible();
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Try KeepStuff for 24 hours" })).toBeVisible();

  await page.goto(`${settings}/admin`);
  await trials.getByRole("combobox", { name: "People at once" }).click();
  await page.getByRole("option", { name: "50", exact: true }).click();
  await expect(trials.getByText(/of 50 places taken/)).toBeVisible();
  await expect(trials.getByText(nameOf(`${browserName}-ended`))).toBeVisible();
  await trials.getByRole("button", { name: `End the trial of ${email}` }).click();
  await page.getByRole("button", { name: "End trial" }).click();
  await expect(trials.getByText(email)).toHaveCount(0);
  // On this computer, whoever is not signed in is the owner. Elsewhere this would be refused.
  expect(await sessionOf(visitor)).not.toHaveProperty("guest");
  await visitor.close();

  await trials.getByRole("button", { name: "Close trials" }).click();
  await expect(trials.getByText(/^Closed\./)).toBeVisible();
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
});
