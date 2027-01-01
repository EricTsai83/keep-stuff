import type { BrowserContext } from "@playwright/test";
import { Cli, createToken, expect, SITE_ORIGIN, test } from "../support/keepstuff.ts";
import { emailOf, nameOf, pictureOf, signInAs } from "../support/visitor.ts";

const SCOPES = ["read", "write", "publish"];
const settings = "/settings";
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
  await expect(page.getByRole("heading", { name: "System" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Trials" })).toHaveCount(0);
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
  const trials = page.locator("section", { has: page.getByRole("heading", { name: "Trials" }) });
  await expect(page.getByRole("heading", { name: /^(System|Trials)$/ })).toHaveText([
    "System",
    "Trials",
  ]);
  await trials.getByRole("button", { name: "Open trials" }).click();
  await expect(trials.getByText("New people can start.")).toBeVisible();
  await page.goto("/sign-in");
  await expect(page.getByRole("heading", { name: "Try KeepStuff for 24 hours" })).toBeVisible();

  await page.goto(settings);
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
