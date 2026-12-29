import { expect, SITE_ORIGIN, test } from "../support/keepstuff.ts";

const DATE_TIME = /\d{4}[-/]\d{2}[-/]\d{2} \d{2}:\d{2}/;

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
  await page.getByLabel("搜尋").fill(word);
  const row = page.getByRole("list", { name: "作品清單" }).getByRole("listitem");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("只有自己");
  await expect(row).toContainText("v2");
  await expect(row).toContainText("草稿");
  await row.getByRole("link").click();

  // The preview works although nothing is shared yet.
  const preview = page.frameLocator("iframe").getByRole("heading");
  await expect(preview).toContainText("二");
  await page.getByRole("button", { name: "改看草稿" }).click();
  await expect(preview).toContainText("草稿");
  const versions = page.getByRole("list").filter({ hasText: "目前版本" }).getByRole("listitem");
  await expect(versions).toHaveCount(2);
  for (const version of await versions.all()) await expect(version).toContainText(DATE_TIME);
  await versions.nth(1).getByRole("button", { name: "預覽" }).click();
  await expect(preview).toContainText("一");

  // Choosing an option asks first. Cancelling changes nothing.
  const dialog = page.getByRole("dialog");
  await page.getByRole("radio", { name: "知道連結的人" }).check();
  await expect(dialog).toContainText("v1");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("radio", { name: "只有自己" })).toBeChecked();
  await page.getByRole("radio", { name: "知道連結的人" }).check();
  await dialog.getByRole("button", { name: "確認分享" }).click();
  const link = page.getByLabel("共同連結");
  await expect(link).toHaveValue(/\/a\/\w{16}\?sk=\w{16}$/);
  const shareUrl = await link.inputValue();

  const reader = await page.context().newPage();
  await reader.goto(shareUrl);
  await expect(reader.frameLocator("iframe").getByRole("heading")).toContainText("二");

  await versions.nth(1).getByRole("button", { name: "還原此版本" }).click();
  await dialog.getByRole("button", { name: "發布為 v3" }).click();
  await expect(versions).toHaveCount(3);
  await expect(preview).toContainText("一");
  await reader.reload();
  await expect(reader.frameLocator("iframe").getByRole("heading")).toContainText("一");

  // From the list, a shared item opens at the address readers use. The owner can go on from there.
  await page.getByRole("link", { name: "作品", exact: true }).click();
  await page.getByLabel("搜尋").fill(word);
  await expect(row).toHaveCount(1);
  // The list first shows what it knew before the item was shared, then the new state.
  await expect(row).toContainText("知道連結的人");
  await row.getByRole("link").click();
  await expect(page).toHaveURL(shareUrl);
  await page.getByRole("link", { name: "管理" }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);

  await page.getByRole("radio", { name: "只有自己" }).check();
  await expect(dialog).toContainText("再次公開時，原本的公開網址也能使用");
  await dialog.getByRole("button", { name: "取消" }).click();

  await page.getByRole("button", { name: "刪除作品…" }).click();
  await expect(dialog).toContainText("刪除後無法自行復原");
  await dialog.getByRole("button", { name: "取消" }).click();
  expect((await reader.reload())?.status()).toBe(200);
  await page.getByRole("button", { name: "刪除作品…" }).click();
  await dialog.getByRole("button", { name: "刪除作品" }).click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/`);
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
  await page.getByRole("button", { name: "刪除作品…" }).click();
  await cli.publish(id, await writePage("新內容"), 1);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "刪除作品" }).click();
  await expect(dialog.getByRole("alert")).toContainText("剛才有更新");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.frameLocator("iframe").getByRole("heading")).toHaveText("新內容");
});

test("a token is shown once and stops working when it is revoked", async ({ page, request }) => {
  const name = `測試 ${Date.now()}`;
  await page.goto("/settings");
  await page.getByLabel("名稱").fill(name);
  await page.getByRole("button", { name: "建立 token" }).click();
  const token = await page.locator(".secret > code").innerText();
  const list = () =>
    request.get("/api/v1/items", { headers: { Authorization: `Bearer ${token}` } });
  expect((await list()).status()).toBe(200);

  await page.reload();
  await expect(page.getByText(token)).toHaveCount(0);
  await page
    .getByRole("listitem")
    .filter({ hasText: name })
    .getByRole("button", { name: "撤銷" })
    .click();
  await page.getByRole("dialog").getByRole("button", { name: "撤銷" }).click();
  await expect(page.getByText(name)).toHaveCount(0);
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
    for (const path of ["/", `/artifact/${id}`, "/settings"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, path).toBe(0);
    }
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(20, 24, 22)");

    await page.goto(`/artifact/${id}`);
    const remove = page.getByRole("button", { name: "刪除作品…" });
    await remove.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(remove).toBeFocused();
  });
});
