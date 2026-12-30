import type { Page } from "@playwright/test";
import { expect, SITE_ORIGIN, test } from "../support/keepstuff.ts";

const TIME = /(Today|Yesterday), \d{2}:\d{2}/;
const rows = (page: Page) => page.locator("[data-item]");
const panel = (page: Page) => page.getByRole("region", { name: "Selected item" });
const preview = (page: Page) => panel(page).frameLocator("iframe").getByRole("heading");
const question = (page: Page) => page.getByRole("alertdialog");
const answer = (page: Page, name: string) =>
  question(page).getByRole("button", { name, exact: true }).click();

async function find(page: Page, word: string) {
  await page.getByRole("searchbox", { name: "Search your library" }).fill(word);
  await expect(rows(page)).toHaveCount(1);
}
async function shareWith(page: Page, name: string) {
  await panel(page).getByRole("combobox", { name: "Who can view" }).click();
  await page.getByRole("option", { name }).click();
}
async function askToDelete(page: Page) {
  await panel(page).getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
}

test("the author previews, shares, restores and deletes an item", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const title = `作品 ${word}`;
  const { id } = await cli.create(await writePage(`${title} 一`));
  await cli.publish(id, await writePage(`${title} 二`), 1);
  await cli.run("save", await writePage(`${title} 草稿`), "--id", id, "--expected-revision", "0");

  await page.goto("/");
  await find(page, word);
  await expect(rows(page)).toContainText("Private");
  await expect(rows(page)).toContainText("Draft");
  await expect(rows(page).locator("mark")).toHaveText(word);

  // The preview works although nothing is shared yet.
  await expect(preview(page)).toContainText("二");
  await panel(page).getByRole("button", { name: "View draft" }).click();
  await expect(preview(page)).toContainText("草稿");
  const versions = panel(page).getByRole("button", { name: /^v\d/ });
  await expect(versions).toHaveCount(2);
  for (const version of await versions.all()) await expect(version).toContainText(TIME);
  await versions.nth(1).click();
  await expect(preview(page)).toContainText("一");

  // Choosing an option asks first. Cancelling changes nothing.
  const visibility = panel(page).getByRole("combobox", { name: "Who can view" });
  await shareWith(page, "Link only");
  await expect(question(page)).toContainText("v1");
  await answer(page, "Cancel");
  await expect(visibility).toContainText("Private");
  await shareWith(page, "Link only");
  await answer(page, "Share by link");
  await expect(visibility).toContainText("Link only");
  const { shareUrl } = await cli.run("history", id);
  expect(shareUrl).toMatch(/\/a\/\w{16}\?sk=\w{16}$/);

  const reader = await page.context().newPage();
  await reader.goto(shareUrl);
  await expect(reader.frameLocator("iframe").getByRole("heading")).toContainText("二");

  await panel(page).getByRole("button", { name: "Restore…" }).click();
  await answer(page, "Publish as v3");
  await expect(versions).toHaveCount(3);
  await expect(preview(page)).toContainText("一");
  await reader.reload();
  await expect(reader.frameLocator("iframe").getByRole("heading")).toContainText("一");

  // A shared item opens at the address readers use. The owner can go on from there.
  await panel(page).getByRole("link", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(shareUrl);
  await page.getByRole("link", { name: "Manage" }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);

  await shareWith(page, "Private");
  await expect(question(page)).toContainText("stop working right away");
  await answer(page, "Cancel");

  await askToDelete(page);
  await expect(question(page)).toContainText("You can’t undo this here");
  await answer(page, "Cancel");
  expect((await reader.reload())?.status()).toBe(200);
  await askToDelete(page);
  await answer(page, "Delete");
  await expect(page.getByText(`Deleted: “${title} 一”`)).toBeVisible();
  await expect(page.locator(`[data-item="${id}"]`)).toHaveCount(0);
  expect((await reader.reload())?.status()).toBe(404);
});

test("deleting from an outdated page asks the author to look again", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("舊畫面"));
  await page.goto(`/items/${id}`); // Its address until v0.6.
  await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);
  await askToDelete(page);
  await cli.publish(id, await writePage("新內容"), 1);
  await answer(page, "Delete");
  await expect(question(page)).toContainText("Nothing was changed");
  await answer(page, "Show the latest");
  await expect(preview(page)).toHaveText("新內容");
});

test("a page opens on its own while nobody else may see it", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("還沒分享"));
  await page.goto(`/artifact/${id}`);
  await panel(page).getByRole("link", { name: "Open", exact: true }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}/read`);
  await expect(page.frameLocator("iframe").getByRole("heading")).toHaveText("還沒分享");
  await expect(page.getByText("Only you can see this")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);
  await expect(preview(page)).toHaveText("還沒分享");
});

test("a thumbnail is the page itself, and never takes the focus", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const greedy = '<input autofocus><script>document.querySelector("input").focus()</script>';
  for (const name of ["甲", "乙"]) await cli.create(await writePage(`${name} ${word}`, greedy));
  await page.goto("/");
  const search = page.getByRole("searchbox", { name: "Search your library" });
  await search.focus();
  await expect(preview(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(search).toBeFocused();
  await page.keyboard.type(word);
  await expect(rows(page)).toHaveCount(2);

  await page.getByRole("button", { name: "Thumbnails" }).click();
  const picture = (index: number) =>
    rows(page).nth(index).locator("iframe").contentFrame().getByRole("heading");
  await expect(picture(0)).toContainText("乙");
  await expect(picture(1)).toContainText("甲");
  await expect(preview(page)).toContainText("乙");

  await rows(page)
    .nth(1)
    .click({ position: { x: 60, y: 60 } });
  await expect(preview(page)).toContainText("甲");
  await page.waitForTimeout(500);
  await expect(rows(page).nth(1)).toBeFocused();
  await page.reload();
  await expect(rows(page).first().locator("iframe")).toBeAttached();
  await expect(page.getByRole("button", { name: "Thumbnails" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a server that does not answer is never taken for an empty library", async ({ page }) => {
  const api = /\/admin\/api\/items/;
  await page.route(api, (route) => route.abort());
  await page.goto("/");
  await expect(page.getByText("KeepStuff can’t be reached")).toBeVisible();
  await page.unroute(api);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("KeepStuff can’t be reached")).toHaveCount(0);
});

test("a token is shown once and stops working when it is revoked", async ({ page, request }) => {
  const name = `測試 ${Date.now()}`;
  await page.goto("/settings");
  const dialog = page.getByRole("dialog");
  const create = async () => {
    await page.getByRole("button", { name: "New token" }).click();
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "Create token" }).click();
  };
  await create();
  const token = await dialog.locator("[data-token] code").innerText();
  const list = () =>
    request.get("/api/v1/items", { headers: { Authorization: `Bearer ${token}` } });
  expect((await list()).status()).toBe(200);

  // Closing asks once more, as long as nobody has copied it.
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.getByRole("button", { name: "Close anyway" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(token)).toHaveCount(0);
  await create();
  await expect(dialog).toContainText("Another token has this name");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: `Revoke ${name}` }).click();
  await answer(page, "Revoke");
  await expect(page.getByRole("button", { name: `Revoke ${name}` })).toHaveCount(0);
  expect((await list()).status()).toBe(401);
});

test("nobody gets in without signing in", async ({ request }) => {
  // The local sign-in works for localhost only, so this address stands for a stranger.
  const stranger = SITE_ORIGIN.replace("localhost", "127.0.0.1");
  for (const path of ["/", "/settings", "/admin/api/items", "/api/v1/items"]) {
    expect((await request.get(stranger + path)).status(), path).toBe(401);
  }
});

test.describe("on a phone, in dark mode", () => {
  test.use({ viewport: { width: 375, height: 700 }, colorScheme: "dark" });

  test("everything fits and works with the keyboard", async ({ page, cli, writePage }) => {
    const { id } = await cli.create(await writePage("很長的標題".repeat(12)));
    const { shareUrl } = await cli.share(id, "public");
    for (const path of ["/", `/artifact/${id}`, "/settings", "/explore/", shareUrl]) {
      await page.goto(path);
      await expect(page.getByRole("heading").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, path).toBe(0);
    }
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(10, 10, 10)");

    // One of the two covers the other, and "back" closes what is on top.
    await page.goto("/");
    await page.locator(`[data-item="${id}"]`).click();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);
    await expect(page.locator(`[data-item="${id}"]`)).toBeHidden();
    const more = panel(page).getByRole("button", { name: "More actions" });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(more).toBeFocused();
    await askToDelete(page);
    await expect(question(page)).toBeVisible();
    await page.goBack();
    await expect(question(page)).toHaveCount(0);
    await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);
    await page.goBack();
    await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
  });
});
