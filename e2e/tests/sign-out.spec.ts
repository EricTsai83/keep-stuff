import type { Page } from "@playwright/test";
import { Cli, expect, goBack, SITE_ORIGIN, test } from "../support/keepstuff.ts";
import { emailOf, signInAs } from "../support/visitor.ts";

const settings = "/settings";
const signOut = async (page: Page) => {
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
};
const stored = (page: Page, key: string) =>
  page.evaluate((name) => localStorage.getItem(name), key);
const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
const farewell = (page: Page) => page.getByRole("heading", { name: "You have signed out" });

/** As if the owner had signed in with Google, which cannot take part in these tests. */
async function withGoogle(page: Page) {
  await page.route(/\/admin\/api\/session$/, async (route) => {
    const response = await route.fetch();
    const session = { ...(await response.json()), signIn: "google", name: "Owner", email: null };
    await route.fulfill({ response, json: session });
  });
  await page.route(/\/api\/auth\/sign-out$/, (route) => route.fulfill({ json: {} }));
  // They are still the owner here, and the real one would lead them back in.
  await page.route(`${SITE_ORIGIN}/`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Home</h1>" }),
  );
}

test("whoever signs out leaves nothing in the other windows, and can sign in again there", async ({
  page,
  context,
  browserName,
  word,
  writePage,
}) => {
  await signInAs(context, `${browserName}-out`);
  await page.goto(settings);
  await page.getByRole("button", { name: "New token" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("My computer");
  await dialog.getByRole("button", { name: "Create token" }).click();
  const secret = await dialog.locator("[data-token] code").innerText();
  const title = `${word} of a visitor`;
  const { id } = await new Cli(SITE_ORIGIN, secret).create(await writePage(title));

  // This one still shows the token, and would ask before it goes.
  const other = await context.newPage();
  await other.goto(`/library/${id}`);
  await expect(other).toHaveTitle(new RegExp(title));
  const last = await context.newPage();
  await last.goto("/library");
  await expect(last.locator(`[data-item="${id}"]`)).toBeVisible();
  await signOut(last);
  await expect(last).toHaveURL("/");

  await expect(farewell(page)).toBeVisible();
  await expect(page.getByText(secret)).toHaveCount(0);
  await expect(farewell(other)).toBeVisible();
  await expect(other.getByText(title)).toHaveCount(0);
  await expect(other.locator("iframe")).toHaveCount(0);
  await expect(other).toHaveTitle("Signed out · KeepStuff");

  // Nor in the one where they did it, for whoever goes back.
  await goBack(last);
  await expect(last).toHaveURL("/library");
  await expect(last.getByText(title)).toHaveCount(0);
  await expect(last.locator(`[data-item="${id}"]`)).toHaveCount(0);
});

test("who has a trial is gone with the owner, also if the window stays or is come back to", async ({
  page,
  context,
  browserName,
}) => {
  const person = (on: Page) => on.getByText(emailOf(`${browserName}-marked`));
  const pages = [page, await context.newPage()] as const;
  for (const one of pages) {
    await withGoogle(one);
    await one.goto(`${settings}/admin`);
    await expect(person(one)).toBeVisible();
  }
  const [, other] = pages;

  // A rebuild goes on until the window is closed, so the browser asks. They stay.
  await page.route(/\/system\/rebuild/, () => {});
  await page.route(/\/admin\/api\/system$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), maintenance: true } });
  });
  await page.reload();
  await page.getByRole("button", { name: "Start rebuild" }).click();
  page.once("dialog", (dialog) => dialog.dismiss());
  await signOut(page);
  await expect(farewell(page)).toBeVisible();
  await expect(person(page)).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Settings" })).toHaveCount(0);

  await expect(farewell(other)).toBeVisible();
  await expect(person(other)).toHaveCount(0);
  // Signing in again elsewhere does not bring it back. Only loading the page does.
  await comeBack(other);
  await expect(farewell(other)).toBeVisible();
  await other.getByRole("button", { name: "Sign in again" }).click();
  await expect(person(other)).toBeVisible();

  // The browser keeps a page to go back to, and tells it nothing meanwhile.
  await other.evaluate(() => localStorage.setItem("keepstuff-signed-out", "later"));
  await expect(person(other)).toBeVisible();
  await other.evaluate(() =>
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(farewell(other)).toBeVisible();
  await expect(person(other)).toHaveCount(0);
});

test("whoever closes the window right after signing out leaves nothing either", async ({
  page,
  context,
  browserName,
}) => {
  const person = page.getByText(emailOf(`${browserName}-marked`));
  await page.goto(`${settings}/admin`);
  await expect(person).toBeVisible();
  const other = await context.newPage();
  await withGoogle(other);
  // The server has done it, but the answer never gets here.
  const asked = new Promise<void>((done) => {
    other.route(/\/api\/auth\/sign-out$/, () => done());
  });
  await other.goto(settings);
  // And it takes its time: whoever asks at first hears that they are still there.
  let answers = 0;
  await page.route(/\/admin\/api\/session$/, (route) => {
    answers += 1;
    return answers === 1 ? route.continue() : route.fulfill({ status: 401, body: "{}" });
  });
  await signOut(other);
  await asked;
  await other.close();
  await expect(farewell(page)).toBeVisible({ timeout: 15_000 });
  await expect(person).toHaveCount(0);
  expect(answers).toBe(2);
  // Pages that the browser has kept learn of it as well, also if somebody has signed in by then.
  expect(await stored(page, "keepstuff-signed-out")).not.toBeNull();
  expect(await stored(page, "keepstuff-signing-out")).toBeNull();
});

test("a sign-out that fails changes nothing, here and in other windows", async ({
  page,
  context,
}) => {
  const tokens = (on: Page) => on.getByRole("heading", { name: "Access tokens" });
  const other = await context.newPage();
  await other.goto(settings);
  await expect(tokens(other)).toBeVisible();
  await withGoogle(page);
  await page.route(/\/api\/auth\/sign-out$/, (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto(settings);
  await signOut(page);
  await expect(page.getByText("KeepStuff can’t be reached. Try again.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tokens(page)).toBeVisible();
  await expect(farewell(page)).toHaveCount(0);

  // They are still signed in after more than a minute, so that is over.
  await other.evaluate(() =>
    localStorage.setItem("keepstuff-signing-out", String(Date.now() - 120_000)),
  );
  await comeBack(other);
  await expect.poll(() => stored(other, "keepstuff-signing-out")).toBeNull();

  // Much later the sign-in expires. Nobody has left then either.
  await other.route(/\/admin\/api\//, (route) => route.fulfill({ status: 401, body: "{}" }));
  await expect(async () => {
    // Nobody asks again as long as the question from before has no answer.
    await comeBack(other);
    await expect(other.getByText("Your sign-in has expired.")).toBeVisible({ timeout: 1000 });
  }).toPass();
  // Longer than it takes to ask after a sign-out.
  await other.waitForTimeout(3500);
  await expect(tokens(other)).toBeVisible();
  await expect(farewell(other)).toHaveCount(0);
});

test("a sign-out counts although its answer was lost", async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto(settings);
  await expect(other.getByRole("heading", { name: "Access tokens" })).toBeVisible();
  await withGoogle(page);
  await page.goto(settings);
  await page.route(/\/api\/auth\/sign-out$/, async (route) => {
    await page.route(/\/admin\/api\//, (next) => next.fulfill({ status: 401, body: "{}" }));
    await route.abort();
  });
  await signOut(page);
  await expect(page).toHaveURL("/");
  await expect(farewell(other)).toBeVisible();
});

test("a sign-out counts although it only worked after its answer was lost", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await other.goto(settings);
  await expect(other.getByRole("heading", { name: "Access tokens" })).toBeVisible();
  await withGoogle(page);
  await page.goto(settings);
  await page.route(/\/api\/auth\/sign-out$/, (route) => route.abort());
  await signOut(page);
  await expect(page.getByText("KeepStuff can’t be reached. Try again.")).toBeVisible();
  for (const one of [page, other]) {
    await one.route(/\/admin\/api\//, (route) => route.fulfill({ status: 401, body: "{}" }));
  }
  await expect(farewell(page)).toBeVisible({ timeout: 15_000 });
  await expect(farewell(other)).toBeVisible();
});

test("the only window does not wait for an answer that never comes", async ({ page }) => {
  await withGoogle(page);
  await page.goto(settings);
  await page.route(/\/api\/auth\/sign-out$/, async () => {
    await page.route(/\/admin\/api\//, (route) => route.fulfill({ status: 401, body: "{}" }));
  });
  await signOut(page);
  await expect(farewell(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Access tokens" })).toHaveCount(0);
});

test("whoever signs in settles a sign-out that nobody knows the end of", async ({
  page,
  context,
}) => {
  const tokens = page.getByRole("heading", { name: "Access tokens" });
  await page.goto(settings);
  await expect(tokens).toBeVisible();
  const other = await context.newPage();
  await other.route(/\/api\/auth\/google$/, (route) =>
    route.fulfill({ json: { url: `${SITE_ORIGIN}/privacy` } }),
  );
  const signIn = async () => {
    await other.goto("/sign-in");
    await other.getByRole("button", { name: "Continue with Google" }).click();
    await expect(other).toHaveURL("/privacy");
  };
  // Without one, nothing has to be settled.
  await signIn();
  expect(await stored(other, "keepstuff-signed-out")).toBeNull();
  await expect(tokens).toBeVisible();

  // Nor if it has failed: they are still there, and may not go through with it at Google.
  await other.evaluate(() => localStorage.setItem("keepstuff-signing-out", String(Date.now())));
  await signIn();
  expect(await stored(other, "keepstuff-signed-out")).toBeNull();
  await expect(tokens).toBeVisible();

  await other.route(/\/admin\/api\/session$/, (route) =>
    route.fulfill({ status: 401, body: "{}" }),
  );
  await signIn();
  await expect(farewell(page)).toBeVisible();
  expect(await stored(other, "keepstuff-signed-out")).not.toBeNull();
  expect(await stored(other, "keepstuff-signing-out")).toBeNull();
});
