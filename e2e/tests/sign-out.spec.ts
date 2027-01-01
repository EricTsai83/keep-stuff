import type { Page } from "@playwright/test";
import { Cli, expect, SITE_ORIGIN, test } from "../support/keepstuff.ts";
import { emailOf, signInAs } from "../support/visitor.ts";

const settings = "/settings";
const signOut = async (page: Page) => {
  await page.getByRole("button", { name: "Account" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
};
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
  await other.goto(`/artifact/${id}`);
  await expect(other).toHaveTitle(new RegExp(title));
  const last = await context.newPage();
  await last.goto("/dashboard");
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
  await last.goBack();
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
  await other.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
  );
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

test("a sign-out that fails changes nothing", async ({ page }) => {
  await withGoogle(page);
  await page.route(/\/api\/auth\/sign-out$/, (route) => route.fulfill({ status: 503, body: "" }));
  await page.goto(settings);
  await signOut(page);
  await expect(page.getByText("KeepStuff can’t be reached. Try again.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Access tokens" })).toBeVisible();
  await expect(farewell(page)).toHaveCount(0);
});
