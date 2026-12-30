import type { Page } from "@playwright/test";
import { CONTENT_ORIGIN, expect, SITE_ORIGIN, test } from "../support/keepstuff.ts";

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
  const option = page.getByRole("option", { name });
  await expect(option).toBeEnabled();
  await option.click();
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

test("the latest is the draft if only that has changed", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("已發布"));
  const save = async (title: string, revision: number) =>
    cli.run(
      ...["save", await writePage(title), "--id", id],
      ...["--expected-revision", String(revision)],
    );
  await save("草稿一", 0);
  await page.goto(`/artifact/${id}`);
  await expect(preview(page)).toHaveText("已發布");
  await askToDelete(page);
  await expect(question(page)).toBeVisible();
  await save("草稿二", 1);
  await cli.share(id, "link"); // Which a deletion does not ask about.
  await answer(page, "Delete");
  await expect(question(page)).toContainText("Nothing was changed");
  await answer(page, "Show the latest");
  await expect(preview(page)).toHaveText("草稿二");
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

test("what is published or saved meanwhile does not take a page away", async ({
  page,
  cli,
  writePage,
}) => {
  const input = '<input aria-label="Notes">';
  const { id } = await cli.create(await writePage("第一版", input));
  const work = page.frameLocator("iframe");
  const save = async (title: string, revision: number) =>
    cli.run(
      ...["save", await writePage(title, input), "--id", id, "--title", title],
      ...["--expected-revision", String(revision)],
    );
  /** Long enough for a new address, and for asking what is new. */
  const later = async () => {
    await page.waitForTimeout(1100); // An address made in the same second is the same one.
    await page.clock.fastForward("56:00");
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  };
  await page.clock.install();
  await page.goto(`/artifact/${id}/read`);
  await work.getByLabel("Notes").fill("half done");
  await later();
  await expect(page.getByText("open for a while")).toBeVisible();
  await cli.run(
    ...["publish", await writePage("第二版"), "--id", id, "--title", "第二版"],
    ...["--expected-version", "1"],
  );
  await later();
  await expect(page.getByText("v2 is out")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("第一版");
  await expect(work.getByLabel("Notes")).toHaveValue("half done");
  await page.getByRole("button", { name: "Update" }).focus();
  await page.keyboard.press("Enter");
  await expect(work.getByRole("heading")).toHaveText("第二版");
  await expect(page.locator("iframe")).toBeFocused();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("第二版");
  await later();
  await page.getByRole("button", { name: "Load it again" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("open for a while")).toHaveCount(0);
  await expect(work.getByRole("heading")).toHaveText("第二版");
  await expect(page.locator("iframe")).toBeFocused();

  await save("草稿二", 0);
  await page.goto(`/artifact/${id}/read?version=draft`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("草稿二");
  await work.getByLabel("Notes").fill("half done");
  await save("草稿三", 1);
  await later();
  await expect(page.getByText("The draft was saved again")).toBeVisible();
  // The one that is shown cannot be loaded any more.
  await expect(page.getByRole("button", { name: "Load it again" })).toHaveCount(0);
  await expect(work.getByLabel("Notes")).toHaveValue("half done");
  await page.getByRole("button", { name: "Update" }).click();
  await expect(work.getByRole("heading")).toHaveText("草稿三");
});

test("what somebody types in the preview stays theirs", async ({ page, cli, word, writePage }) => {
  const notes = '<textarea aria-label="Notes"></textarea>';
  const greedy =
    '<input autofocus><dialog><button>x</button></dialog><script>setInterval(() => document.querySelector("input").focus(), 400);setTimeout(() => document.querySelector("dialog").showModal(), 1500)</script>';
  const { id } = await cli.create(await writePage("筆記一", notes));
  await cli.create(await writePage(`搶焦點 ${word}`, greedy));
  await page.clock.install();
  await page.goto(`/artifact/${id}`);
  await expect(page.locator(`[data-item="${id}"]`)).toBeInViewport();
  const field = panel(page).frameLocator("iframe").getByLabel("Notes");
  const picture = rows(page).filter({ hasText: word }).locator("iframe");
  await expect(picture.contentFrame().getByRole("heading")).toBeAttached();
  await panel(page).getByRole("button", { name: "More actions" }).focus();
  await page.keyboard.press("Tab");
  const text = "a sentence that takes a while to write";
  await page.keyboard.type(text, { delay: 60 });
  await expect(field).toHaveValue(text);

  // Nor does a new version take it away.
  await cli.publish(id, await writePage("筆記二"), 1);
  await page.clock.fastForward("01:00"); // Longer than nothing is asked for again.
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(panel(page).getByText("v2 is out")).toBeVisible();
  await expect(field).toHaveValue(text);
  await panel(page).getByRole("button", { name: "Update" }).click();
  await expect(preview(page)).toHaveText("筆記二");
});

test("Tab leads out of a page that wants the focus back", async ({ page, cli, writePage }) => {
  const field =
    '<input aria-label="Needed"><i tabindex="-1"></i><script>const [field, other] = document.querySelectorAll("input, i"); field.onblur = () => { field.focus(); setTimeout(() => { other.focus(); field.focus() }, 120) }</script>';
  const { id } = await cli.create(await writePage("必填", field));
  await page.goto(`/artifact/${id}`);
  const needed = panel(page).frameLocator("iframe").getByLabel("Needed");
  await expect(needed).toBeVisible();
  await panel(page).getByRole("button", { name: "More actions" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.type("a");
  await expect(needed).toHaveValue("a");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(400);
  await expect(panel(page).getByRole("combobox", { name: "Who can view" })).toBeFocused();
});

test("a page may take the focus from its own field and use it right away", async ({
  page,
  cli,
  writePage,
}) => {
  const editor =
    '<input aria-label="First"><div contenteditable aria-label="Text" role="textbox"></div><button>Insert</button><script>document.querySelector("button").onclick = () => { const [first, text] = document.querySelectorAll("input, div"); first.focus(); first.blur(); text.focus(); document.execCommand("insertText", false, "here") }</script>';
  const { id } = await cli.create(await writePage("編輯器", editor));
  await page.goto(`/artifact/${id}`);
  const work = panel(page).frameLocator("iframe");
  await work.getByRole("button", { name: "Insert" }).click();
  await expect(work.getByLabel("Text")).toHaveText("here");
});

test("a page in the preview gets the keyboard when it is pressed, and shows what is restored", async ({
  page,
  cli,
  writePage,
}) => {
  const game =
    '<canvas tabindex="0" style="background:#888"></canvas><output></output><script>const canvas = document.querySelector("canvas"); canvas.onmousedown = (event) => { event.preventDefault(); canvas.focus() }; onkeydown = ({ key }) => { document.querySelector("output").textContent += key }</script>';
  const { id } = await cli.create(await writePage("舊遊戲"));
  await cli.publish(id, await writePage("遊戲", game), 1);
  await page.goto(`/artifact/${id}`);
  const work = panel(page).frameLocator("iframe");
  await work.locator("canvas").click();
  await page.keyboard.type("wasd");
  await expect(work.locator("output")).toHaveText("wasd");

  await panel(page).getByRole("button", { name: "Actions for v1" }).click();
  await page.getByRole("menuitem", { name: "Restore…" }).click();
  await expect(question(page)).toContainText("The page in the preview starts over");
  await answer(page, "Publish as v3");
  await expect(preview(page)).toHaveText("舊遊戲");
  await expect(panel(page).getByRole("status").filter({ hasText: "v3" })).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Update" })).toHaveCount(0);
});

test("a question that comes too late does not take away what somebody typed", async ({
  page,
  cli,
  writePage,
}) => {
  const notes = '<textarea aria-label="Notes"></textarea>';
  const { id } = await cli.create(await writePage("筆記一", notes));
  await page.goto(`/artifact/${id}`);
  const field = panel(page).frameLocator("iframe").getByLabel("Notes");
  await expect(field).toBeVisible();
  await panel(page).getByRole("button", { name: "More actions" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.type("notes");
  await shareWith(page, "Link only");
  const next = await writePage("筆記二");
  await cli.run("publish", next, "--id", id, "--expected-version", "1", "--title", "筆記二");
  await answer(page, "Share by link");
  await expect(question(page)).toContainText("Nothing was changed");
  await expect(question(page)).toContainText("starts over");
  await question(page).getByRole("button", { name: "Cancel" }).click();
  await expect(field).toHaveValue("notes");

  // Everything else says that this is the older one, and leads to the newer one.
  const row = (name: string) => panel(page).getByRole("listitem").filter({ hasText: name });
  await expect(row("v1").getByRole("button").first()).toHaveAttribute("aria-pressed", "true");
  await expect(panel(page).locator("iframe")).toHaveAttribute("title", "Preview of 筆記一");
  await expect(page).toHaveTitle("筆記一 · KeepStuff");
  await row("v2").getByRole("button").first().click();
  await expect(preview(page)).toHaveText("筆記二");
  await expect(row("v2").getByRole("button").first()).toHaveAttribute("aria-pressed", "true");
});

test("looking at the latest keeps what somebody typed, as long as the page is the same", async ({
  page,
  cli,
  writePage,
}) => {
  const notes = '<textarea aria-label="Notes"></textarea>';
  const { id } = await cli.create(await writePage("筆記一", notes));
  await cli.share(id, "link");
  await page.clock.install();
  await page.goto(`/artifact/${id}?version=1`);
  const field = panel(page).frameLocator("iframe").getByLabel("Notes");
  await expect(field).toBeVisible();
  await panel(page).getByRole("button", { name: "More actions" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.type("notes");
  await page.getByRole("button", { name: "Use main link" }).click();
  await expect(page).not.toHaveURL(/version/);
  await shareWith(page, "Private");
  await answer(page, "Stop sharing");
  await expect(question(page)).toHaveCount(0);
  await shareWith(page, "Link only");
  await cli.share(id, "public");
  await cli.share(id, "private");
  await answer(page, "Share by link");
  await expect(question(page)).toContainText("Nothing was changed");
  await expect(question(page)).not.toContainText("starts over");
  await answer(page, "Show the latest");
  await expect(question(page)).toHaveCount(0);

  await cli.publish(id, await writePage("筆記二"), 1);
  await page.clock.fastForward("01:00"); // Longer than nothing is asked for again.
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(panel(page).getByText("v2 is out")).toBeVisible();
  await expect(field).toHaveValue("notes");
});

test("an answer from before never says that a shared page is private", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("公開中"));
  await page.goto(`/artifact/${id}`);
  const visibility = panel(page).getByRole("combobox", { name: "Who can view" });
  await expect(visibility).toContainText("Private");
  const [list, item] = [/\/admin\/api\/items\?/, new RegExp(`/admin/api/items/${id}$`)];
  const answers = new Map<RegExp, string>();
  for (const path of [list, item]) {
    const address = path === list ? "/admin/api/items?sort=id&limit=100" : `/admin/api/items/${id}`;
    answers.set(path, await (await page.request.get(address)).text());
  }
  await cli.share(id, "public");
  const row = page.locator(`[data-item="${id}"]`);
  // One of the two was read before that, and the other one after.
  for (const path of [list, item]) {
    let count = 0;
    await page.route(path, (route) =>
      ++count === 1
        ? route.fulfill({ contentType: "application/json", body: answers.get(path) })
        : route.fallback(),
    );
    await page.goto(`/artifact/${id}`);
    await expect(visibility).toContainText("Public");
    await expect(row).toContainText("Public");
    expect(count).toBeGreaterThan(0);
  }
});

test("a drawing in the preview stays until its owner asks for the new version", async ({
  page,
  cli,
  writePage,
}) => {
  // It keeps the press to itself, so the focus stays outside.
  const drawing =
    '<canvas style="background:#888"></canvas><output>0</output><script>document.querySelector("canvas").onpointerdown = (event) => { event.preventDefault(); document.querySelector("output").textContent++ }; document.querySelector("canvas").onmousedown = (event) => event.preventDefault()</script>';
  const { id } = await cli.create(await writePage("畫一", drawing));
  await page.goto(`/artifact/${id}`);
  const work = panel(page).frameLocator("iframe");
  await expect(work.locator("canvas")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search your library" }).click();
  await page.keyboard.press("Tab");
  await work.locator("canvas").click();
  await expect(work.locator("output")).toHaveText("1");
  await work.locator("output").click(); // Now it has the focus, but not by a key.
  await expect(panel(page).locator("iframe")).toBeFocused();

  await shareWith(page, "Link only");
  await cli.publish(id, await writePage("畫二"), 1);
  await answer(page, "Share by link");
  await expect(question(page)).toContainText("starts over");
  // By its place, as the page behind a question has no roles.
  const behind = page.locator("[data-part=preview]").frameLocator("iframe");
  await expect(behind.locator("output")).toHaveText("1");
  await answer(page, "Show the latest");
  await expect(preview(page)).toHaveText("畫二");
  await expect(panel(page).getByRole("button", { name: "Update" })).toHaveCount(0);
});

test("a drawing keeps its page open, whatever happens to the list", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const drawing =
    '<canvas style="background:#888"></canvas><output>0</output><script>document.querySelector("canvas").onpointerdown = (event) => { event.preventDefault(); document.querySelector("output").textContent++ }; document.querySelector("canvas").onmousedown = (event) => event.preventDefault()</script>';
  await cli.create(await writePage(`${word} 甲`));
  const { id } = await cli.create(await writePage(`${word} 乙`, drawing));
  await page.goto("/");
  const search = page.getByRole("searchbox", { name: "Search your library" });
  await search.fill(word);
  await expect(rows(page)).toHaveCount(2);
  const work = panel(page).frameLocator("iframe");
  await work.locator("canvas").click();
  await expect(work.locator("output")).toHaveText("1");
  // The page keeps the press to itself, so the focus is still in the search.
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);
  await search.pressSequentially(" 甲");
  await expect(rows(page)).toHaveCount(1);
  await expect(work.locator("output")).toHaveText("1");
});

test("what was changed is shown, also when nothing can be asked for afterwards", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("斷線"));
  await page.goto(`/artifact/${id}`);
  await shareWith(page, "Shown in the public list");
  await expect(question(page)).toBeVisible();
  const down = { status: 503, contentType: "application/json", body: "{}" };
  const failed = { list: 0, item: 0 };
  await page.route(/\/admin\/api\/items(\?|\/[^/]+$)/, (route) => {
    failed[route.request().url().includes("?") ? "list" : "item"]++;
    return route.fulfill(down);
  });
  await answer(page, "Make public");
  await expect(question(page)).toHaveCount(0, { timeout: 15_000 });
  // Once and two more times. Only then does the page give up.
  await expect.poll(() => failed, { timeout: 15_000 }).toEqual({ list: 3, item: 3 });
  await page.waitForTimeout(300);
  const visibility = panel(page).getByRole("combobox", { name: "Who can view" });
  await expect(visibility).toContainText("Public");
  await expect(page.locator(`[data-item="${id}"]`)).toContainText("Public");
});

test("a restored version is shown with all that belongs to it, also in an outage", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("最早"), "--summary", "最早的摘要");
  await cli.run(
    ...["publish", await writePage("後來"), "--id", id, "--expected-version", "1"],
    ...["--summary", "後來的摘要"],
  );
  await cli.run("save", await writePage("草稿"), "--id", id, "--expected-revision", "0");
  await page.goto(`/artifact/${id}`);
  await expect(panel(page)).toContainText("後來的摘要");
  await panel(page).getByRole("button", { name: "Actions for v1" }).click();
  await page.getByRole("menuitem", { name: "Restore…" }).click();
  await expect(question(page)).toBeVisible();
  const down = { status: 503, contentType: "application/json", body: "{}" };
  await page.route(/\/admin\/api\/items(\?|\/[^/]+$)/, (route) => route.fulfill(down));
  await answer(page, "Publish as v3");
  await expect(question(page)).toHaveCount(0);
  await expect(preview(page)).toHaveText("最早");
  await expect(panel(page)).toContainText("最早的摘要");
  await expect(panel(page).getByRole("button", { name: /^v\d/ })).toHaveCount(3);
  // The draft has nothing to do with it.
  await expect(panel(page).getByRole("button", { name: "View draft" })).toBeVisible();
  await askToDelete(page);
  await expect(question(page)).toContainText("All 3 versions and the draft");
  await answer(page, "Cancel");
  // Everything that would be open to others is known.
  await shareWith(page, "Link only");
  await expect(question(page)).toContainText("Readers see v3");
  await expect(question(page)).toContainText("these 2 older versions");
});

test("a change is done when it is done, whatever else is still loading", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("不等"));
  await page.goto(`/artifact/${id}`);
  await shareWith(page, "Link only");
  await expect(question(page)).toBeVisible();
  // They never answer.
  await page.route(/\/admin\/api\/(system|items(\?|\/[^/]+$))/, () => {});
  await answer(page, "Share by link");
  await expect(question(page)).toHaveCount(0);
  await expect(page.locator(`[data-item="${id}"]`)).toContainText("Link only");
});

test("stopping to share keeps the version that somebody works in", async ({
  page,
  cli,
  writePage,
}) => {
  const notes = '<textarea aria-label="Notes"></textarea>';
  const { id } = await cli.create(await writePage("固定", notes));
  await cli.share(id, "link");
  await page.clock.install();
  await page.goto(`/artifact/${id}?version=1`);
  const field = panel(page).frameLocator("iframe").getByLabel("Notes");
  await field.click();
  await page.keyboard.type("notes");
  await shareWith(page, "Private");
  await expect(question(page)).toBeVisible();
  await cli.publish(id, await writePage("更新"), 1);
  const seen = page.waitForResponse(new RegExp(`/admin/api/items/${id}$`));
  await page.clock.fastForward("01:00");
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await (await seen).finished();
  await answer(page, "Stop sharing");
  await expect(question(page)).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "Back to v2" })).toBeVisible();
  await expect(field).toHaveValue("notes");
});

test("an answer from before a change is not taken for a new one", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("起初"));
  const { id: other } = await cli.create(await writePage("要刪的"));
  const held: (() => void)[] = [];
  /** The first answer is read now, and arrives much later. */
  const hold = async (address: RegExp) => {
    let count = 0;
    await page.route(address, async (route) => {
      if (route.request().method() !== "GET" || ++count > 1) return route.fallback();
      const response = await route.fetch();
      await new Promise<void>((resolve) => held.push(resolve));
      await route.fulfill({ response }).catch(() => {}); // Nobody may be waiting any more.
    });
  };
  const release = () => {
    for (const send of held.splice(0)) send();
  };
  await hold(new RegExp(`/admin/api/items/${id}$`));
  await page.goto(`/artifact/${id}`);
  await askToDelete(page);
  await cli.publish(id, await writePage("更新過"), 1);
  await expect.poll(() => held.length).toBe(1);
  await answer(page, "Delete");
  await expect(question(page)).toContainText("Nothing was changed");
  release();
  await answer(page, "Show the latest");
  await expect(preview(page)).toHaveText("更新過");

  await hold(/\/admin\/api\/items\?/);
  await page.goto(`/artifact/${other}`);
  await expect(preview(page)).toHaveText("要刪的");
  await askToDelete(page);
  await answer(page, "Delete");
  await expect(question(page)).toHaveCount(0);
  await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
  release();
  await page.waitForTimeout(300);
  await expect(page.locator(`[data-item="${other}"]`)).toHaveCount(0);
});

test("without a connection nothing passes for the latest", async ({
  page,
  cli,
  writePage,
  context,
}) => {
  const { id } = await cli.create(await writePage("離線前"));
  await page.goto(`/artifact/${id}`);
  await expect(preview(page)).toHaveText("離線前");
  await askToDelete(page);
  await cli.publish(id, await writePage("離線後"), 1);
  // It goes away together with the answer.
  await page.route(new RegExp(`/admin/api/items/${id}$`), async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response });
    await context.setOffline(true);
  });
  await page.evaluate(() => {
    const ask = window.fetch;
    window.fetch = async (...all) => {
      const answer = await ask(...all);
      if (all[1]?.method === "DELETE") window.dispatchEvent(new Event("offline"));
      return answer;
    };
  });
  await answer(page, "Delete");
  await expect(question(page)).toContainText("couldn’t be loaded");
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await answer(page, "Try again");
  await answer(page, "Show the latest");
  await expect(preview(page)).toHaveText("離線後");
});

test("a late answer does not hide what was decided after it", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("慢"));
  await page.clock.install();
  await page.goto(`/artifact/${id}`);
  await shareWith(page, "Link only");
  await expect(question(page)).toBeVisible();
  let send = () => {};
  const held = new Promise<void>((resolve) => {
    send = resolve;
  });
  const sent = new Promise<void>((resolve) =>
    page.route(/\/sharing$/, async (route) => {
      const response = await route.fetch();
      resolve();
      await held;
      await route.fulfill({ response });
    }),
  );
  await answer(page, "Share by link");
  await sent;
  await cli.share(id, "private");
  // Another look at the window asks for what is new.
  const seen = page.waitForResponse(new RegExp(`/admin/api/items/${id}$`));
  await page.clock.fastForward("01:00");
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await (await seen).finished();
  send();
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByText("was changed again meanwhile")).toBeVisible();
  const visibility = panel(page).getByRole("combobox", { name: "Who can view" });
  await expect(visibility).toContainText("Private");
  await expect(page.locator(`[data-item="${id}"]`)).toContainText("Private");
});

test("the latest can be shown once it is there, and asked for again if it is not", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("先前"));
  await page.goto(`/items/${id}`); // Its address until v0.6.
  await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);
  await askToDelete(page);
  await cli.publish(id, await writePage("之後"), 1);
  let isDown = true;
  await page.route(new RegExp(`/admin/api/items/${id}$`), (route) =>
    isDown && route.request().method() === "GET"
      ? route.fulfill({ status: 503, contentType: "application/json", body: "{}" })
      : route.fallback(),
  );
  await answer(page, "Delete");
  await expect(question(page)).toContainText("Nothing was changed");
  await expect(question(page).getByRole("alert")).toBeVisible();
  await expect(question(page).getByRole("button", { name: "Loading…" })).toBeVisible();
  await expect(question(page)).toContainText("couldn’t be loaded", { timeout: 15_000 });
  isDown = false;
  await answer(page, "Try again");
  await answer(page, "Show the latest");
  await expect(preview(page)).toHaveText("之後");
});

test("a list that cannot be loaded is not called empty", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("單獨"));
  let isDown = true;
  const down = { status: 503, contentType: "application/json", body: "{}" };
  await page.route(/\/admin\/api\/items\?/, (route) =>
    isDown ? route.fulfill(down) : route.fallback(),
  );
  await page.goto(`/artifact/${id}`);
  await expect(preview(page)).toHaveText("單獨");
  const side = page.getByRole("region", { name: "Items" });
  await expect(side).toContainText("can’t be reached", { timeout: 15_000 });
  await expect(side).not.toContainText("empty");
  isDown = false;
  await side.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
});

test("a version is not restored for readers that nobody knew of", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("舊"));
  await cli.publish(id, await writePage("新"), 1);
  await page.goto(`/artifact/${id}`);
  await panel(page).getByRole("button", { name: "Actions for v1" }).click();
  await page.getByRole("menuitem", { name: "Restore…" }).click();
  await expect(question(page)).toBeVisible();
  await cli.share(id, "public", 2);
  await answer(page, "Publish as v3");
  await expect(question(page)).toContainText("Nothing was changed");
  expect((await cli.run("history", id)).latestVersion).toBe(2);
});

test("nobody types into a preview that is not to be seen yet", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(
    await writePage(
      "慢",
      '<input aria-label="Name"><script>const late = new Image(); late.src = "late.png"; document.body.append(late)</script>',
    ),
  );
  let load = () => {};
  const late = new Promise<void>((resolve) => {
    load = resolve;
  });
  await page.route(/late\.png/, async (route) => {
    await late;
    await route.fulfill({ status: 404 });
  });
  // The window may count as loaded only once the preview is.
  await page.goto(`/artifact/${id}`, { waitUntil: "commit" });
  const name = panel(page).frameLocator("iframe").getByLabel("Name");
  await expect(name).toBeAttached();
  await panel(page).getByRole("button", { name: "More actions" }).focus();
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("combobox", { name: "Who can view" })).toBeFocused();
  load();
  await expect(name).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("x");
  await expect(name).toHaveValue("x");
});

test("sharing waits until it can say which older versions would be open", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("舊版"));
  const detail = new RegExp(`/admin/api/items/${id}$`);
  await page.goto(`/artifact/${id}`);
  const before = await (await page.request.get(`/admin/api/items/${id}`)).text();
  await cli.publish(id, await writePage("新版"), 1);
  // The history arrives late, and the list already knows the new version.
  let count = 0;
  await page.route(detail, async (route) => {
    if (++count === 1) return route.fulfill({ contentType: "application/json", body: before });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return route.continue();
  });
  await page.reload();
  await expect(page.locator(`[data-item="${id}"]`)).toContainText("v2");
  await shareWith(page, "Link only");
  await expect(question(page)).toContainText("Readers see v2");
  await expect(question(page)).toContainText("this older version");
});

test("a question that was open for too long cannot undo a withdrawal", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("收回"));
  await page.goto(`/artifact/${id}`);
  await shareWith(page, "Shown in the public list");
  await expect(question(page)).toBeVisible();
  // It ends as it was, but that was decided later.
  await cli.share(id, "link");
  await cli.share(id, "private");
  await answer(page, "Make public");
  await expect(question(page)).toContainText("Nothing was changed");
  await answer(page, "Show the latest");
  const visibility = panel(page).getByRole("combobox", { name: "Who can view" });
  await expect(visibility).toContainText("Private");
  expect((await cli.run("history", id)).visibility).toBe("private");
});

test("words that only the draft has find the item", async ({ page, cli, word, writePage }) => {
  const { id } = await cli.create(await writePage("已發布"));
  await cli.run(
    ...["save", await writePage("草稿"), "--id", id, "--title", `改名 ${word}`],
    ...["--expected-revision", "0"],
  );
  await page.goto("/");
  await find(page, word);
  await expect(rows(page)).toContainText("已發布");
  await expect(rows(page)).toContainText(`In the draft: 改名 ${word}`);
});

test("a page that takes the focus later does not interrupt typing", async ({
  page,
  cli,
  writePage,
}) => {
  const greedy =
    '<input value="abc" id="field"><label for="field">x</label><a href="#field">x</a><script>const field = document.querySelector("input"); for (const [ms, take] of [[650, () => field.focus()], [1200, () => field.select()], [1600, () => document.querySelector("label").click()], [2100, () => document.querySelector("a").click()], [2500, () => field.select()]]) setTimeout(take, ms)</script>';
  const { id } = await cli.create(await writePage("搶焦點", greedy));
  await page.goto("/");
  const search = page.getByRole("searchbox", { name: "Search your library" });
  await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
  await page.locator(`[data-item="${id}"]`).click();
  // The pointer stays where the preview will be, and Tab was the last key before the field.
  await panel(page).locator("iframe").hover();
  await page.keyboard.press("Shift+Tab");
  await search.focus();
  await expect(preview(page)).toHaveText("搶焦點");
  const text = "some words that nobody should lose";
  await search.pressSequentially(text, { delay: 90 });
  await expect(search).toHaveValue(text);
  await expect(search).toBeFocused();
});

test("a thumbnail is the page itself, and never takes the focus", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const greedy =
    '<input autofocus><script>for (const ms of [0, 300]) setTimeout(() => document.querySelector("input").focus(), ms)</script>';
  for (const name of ["甲", "乙"]) await cli.create(await writePage(`${name} ${word}`, greedy));
  await page.goto("/");
  const search = page.getByRole("searchbox", { name: "Search your library" });
  // The second time it has the focus already, and only the caret moves.
  await search.click();
  await search.click();
  await expect(preview(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(search).toBeFocused();
  await page.keyboard.type(word, { delay: 50 });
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

test("a server that does not answer is never taken for an empty library", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("還在"));
  const api = /\/admin\/api\/items/;
  await page.route(api, (route) => route.abort());
  await page.goto("/");
  await expect(page.getByText("KeepStuff can’t be reached")).toBeVisible();
  await page.unroute(api);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
  await expect(page.getByText("KeepStuff can’t be reached")).toHaveCount(0);
});

test("an expired sign-in is called that, and thumbnails come back after an outage", async ({
  page,
  cli,
  writePage,
}) => {
  const ids: string[] = [];
  for (const title of ["前一件", "後一件"]) ids.push((await cli.create(await writePage(title))).id);
  const [first = "", second = ""] = ids;
  const picture = page.locator(`[data-item="${first}"] iframe`);
  const previews = /\/previews$/;
  await page.clock.install();
  await page.route(previews, (route) => route.abort());
  await page.goto(`/artifact/${second}`);
  await expect(panel(page).getByText("The preview couldn’t be loaded")).toBeVisible();
  await expect(picture).toHaveCount(0);
  await page.unroute(previews);
  await expect(async () => {
    await page.clock.fastForward("00:16");
    await expect(picture).toBeAttached({ timeout: 500 });
  }).toPass({ timeout: 10_000 });

  // The address can also work while the page itself does not.
  let isBroken = true;
  await page.route(/\/p\//, (route) => {
    if (!isBroken) return route.continue();
    return route.fulfill({
      status: 503,
      contentType: "text/html",
      body: `<script src="${CONTENT_ORIGIN}/_keepstuff/later.js"></script>`,
    });
  });
  await page.reload();
  await page.waitForTimeout(1000);
  await expect(picture).toHaveCount(0);
  isBroken = false;
  await expect(async () => {
    await page.clock.fastForward("00:16");
    await expect(picture).toBeAttached({ timeout: 500 });
  }).toPass({ timeout: 10_000 });

  await page.route(/\/admin\/api\//, (route) => route.fulfill({ status: 401, body: "Sign in" }));
  await page.locator(`[data-item="${first}"]`).click();
  await expect(page.getByText("Your sign-in has expired.").first()).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Sign in again" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload the page" })).toBeVisible();
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "Reload the page" })).toBeVisible();
});

test("what was deleted elsewhere does not stay in the list", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("別處刪除"));
  await page.goto(`/artifact/${id}`);
  await askToDelete(page);
  const deletion = await page.request.delete(`/admin/api/items/${id}`, {
    headers: { Origin: SITE_ORIGIN, "X-KeepStuff": "1" },
    data: { expectedVersion: 1, expectedDraftRevision: 0 },
  });
  expect(deletion.ok()).toBe(true);
  await answer(page, "Delete");
  await expect(question(page)).toContainText("deleted already");
  await answer(page, "Cancel");
  await expect(page.locator(`[data-item="${id}"]`)).toHaveCount(0);
  await expect(panel(page)).toContainText("This item doesn’t exist");
});

test("a token is shown once and stops working when it is revoked", async ({ page, request }) => {
  const name = `測試 ${Date.now()}`;
  await page.clock.install();
  await page.goto("/settings");
  const dialog = page.getByRole("dialog");
  const create = async () => {
    await page.getByRole("button", { name: "New token" }).click();
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByRole("button", { name: "Create token" }).click();
  };
  await expect(page.getByRole("button", { name: "New token" })).toBeEnabled();
  // It is in the list, also if that cannot be loaded again.
  await page.route(/\/admin\/api\/tokens$/, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ status: 503, contentType: "application/json", body: "{}" })
      : route.fallback(),
  );
  await create();
  const token = await dialog.locator("[data-token] code").innerText();
  const list = () =>
    request.get("/api/v1/items", { headers: { Authorization: `Bearer ${token}` } });
  expect((await list()).status()).toBe(200);
  // Sharing has to be chosen.
  const sharing = await request.put("/api/v1/items/any/sharing", {
    headers: { Authorization: `Bearer ${token}` },
    data: { visibility: "public", expectedVersion: 1 },
  });
  expect(sharing.status()).toBe(403);

  // Closing asks once more, as long as nobody has copied it.
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.getByRole("button", { name: "Close anyway" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(token)).toHaveCount(0);
  await expect(page.getByRole("button", { name: `Revoke ${name}`, exact: true })).toBeVisible();
  await page.unroute(/\/admin\/api\/tokens$/);
  await create();
  await expect(dialog).toContainText("Another token has this name");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Also if the other one was made somewhere else in the meantime.
  await page.getByRole("button", { name: "New token" }).click();
  await dialog.getByLabel("Name").fill(`${name} 2`);
  await request.post("/admin/api/tokens", {
    headers: { Origin: SITE_ORIGIN, "X-KeepStuff": "1" },
    data: { name: `${name} 2`, scopes: ["read"] },
  });
  await dialog.getByRole("button", { name: "Create token" }).click();
  await expect(dialog).toContainText("Another token has this name");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // The list may know it before the answer is there.
  let known = "";
  let seen = () => {};
  await page.route(/\/admin\/api\/tokens$/, async (route) => {
    if (route.request().method() === "GET") {
      const status = known ? 200 : 503;
      await route.fulfill({ status, contentType: "application/json", body: known || "{}" });
      if (known) seen();
      return;
    }
    const response = await route.fetch();
    const shown = new Promise<void>((resolve) => {
      seen = resolve;
    });
    known = await (await page.request.get("/admin/api/tokens")).text();
    await page.clock.fastForward("01:00");
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await shown;
    known = "";
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "New token" }).click();
  await dialog.getByLabel("Name").fill(`${name} 3`);
  await dialog.getByRole("button", { name: "Create token" }).click();
  await expect(dialog.locator("[data-token] code")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.getByRole("button", { name: "Close anyway" }).click();
  await expect(page.getByRole("button", { name: `Revoke ${name} 3`, exact: true })).toHaveCount(1);
  await page.unroute(/\/admin\/api\/tokens$/);

  await page.getByRole("button", { name: `Revoke ${name}`, exact: true }).click();
  await answer(page, "Revoke");
  await expect(page.getByRole("button", { name: `Revoke ${name}`, exact: true })).toHaveCount(0);
  expect((await list()).status()).toBe(401);
});

test("nobody gets in without signing in", async ({ request }) => {
  // The local sign-in works for localhost only, so this address stands for a stranger.
  const stranger = SITE_ORIGIN.replace("localhost", "127.0.0.1");
  for (const path of ["/", "/settings", "/admin/api/items", "/api/v1/items"]) {
    expect((await request.get(stranger + path)).status(), path).toBe(401);
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test("links inside a page do not get in the way back to the list", async ({
    page,
    cli,
    writePage,
  }) => {
    const links = '<a href="#end">Down</a><p id="end">End</p>';
    const { id } = await cli.create(await writePage("目錄", links));
    const row = page.locator(`[data-item="${id}"]`);
    await page.goto("/");
    for (let round = 0; round < 2; round++) {
      await row.click();
      await panel(page).frameLocator("iframe").getByRole("link", { name: "Down" }).click();
      await page.waitForTimeout(200);
      await panel(page).getByRole("button", { name: "Library" }).click();
      await expect(row).toBeVisible();
      await expect(page).toHaveURL(`${SITE_ORIGIN}/`);
    }
    // And the next step back still closes what is on top.
    await row.click();
    await askToDelete(page);
    await expect(question(page)).toBeVisible();
    await page.goBack();
    await expect(question(page)).toHaveCount(0);
    await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);
    await page.goBack();
    await expect(row).toBeVisible();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/`);
  });

  test("a page that moves by itself does not use up the way back", async ({
    page,
    cli,
    writePage,
  }) => {
    const restless =
      '<a href="#link">x</a><output>0</output><script>let count = 0; setInterval(() => { document.querySelector("output").textContent = ++count; if (count % 2) document.querySelector("a").click(); else history.pushState(null, "", "#" + count) }, 300)</script>';
    const { id: other } = await cli.create(await writePage("自己會動", restless));
    const { id } = await cli.create(await writePage("看這一頁"));
    await page.goto("/");
    const picture = page.locator(`[data-item="${other}"] iframe`).contentFrame().locator("output");
    const moves = async (output = picture) => Number(await output.innerText());
    await expect(picture).not.toHaveText("0"); // It loads only while it can be seen.
    await page.locator(`[data-item="${id}"]`).click();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${id}`);
    const before = await moves();
    await expect.poll(() => moves()).toBeGreaterThan(before + 2);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(`${SITE_ORIGIN}/`);

    // Nor does it in the preview, as long as nobody has pressed anything in there.
    await page.locator(`[data-item="${other}"]`).click();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/artifact/${other}`);
    const work = panel(page).frameLocator("iframe").locator("output");
    await expect.poll(() => moves(work)).toBeGreaterThan(3);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(`${SITE_ORIGIN}/`);
  });

  test.describe("with a finger", () => {
    // Low enough for the panel to have something to scroll.
    test.use({ hasTouch: true, viewport: { width: 375, height: 400 } });

    // It hears of the finger as late as it can, and keeps it, as many drawing pages do. What it
    // writes down on the side scrolls by itself.
    const drawing = `<canvas style="background:#888"></canvas><output>0</output>
<pre style="height:1em;overflow:auto"></pre><script>{
const [canvas, count, log] = ["canvas", "output", "pre"].map((name) => document.querySelector(name));
canvas.onpointerdown = (event) => canvas.setPointerCapture(event.pointerId);
canvas.onpointermove = () => { count.textContent++; log.append("line\\n"); log.scrollTop = 1e6 };
addEventListener("touchmove", (event) => event.target === canvas && event.preventDefault(), { passive: false })
}</script>`;

    const hand = async (page: Page) => {
      const fingers = await page.context().newCDPSession(page);
      const touch = (type: string, touchPoints: object[]) =>
        fingers.send("Input.dispatchTouchEvent", { type, touchPoints } as never);
      const drag = async (from: { x: number; y: number }, step: number, far: number) => {
        await touch("touchStart", [from]);
        for (let y = step; y <= far; y += step)
          await touch("touchMove", [{ ...from, y: from.y - y }]);
      };
      const toTop = async () => {
        await panel(page).evaluate((region) => {
          for (const box of [region, ...region.querySelectorAll("*")]) box.scrollTop = 0;
        });
        // Until it is painted, a finger still meets what was there before.
        await page.waitForTimeout(200);
      };
      const isScrolled = () =>
        panel(page).evaluate((region) =>
          [region, ...region.querySelectorAll("*")].some((box) => box.scrollTop > 0),
        );
      const later = async () => {
        await page.waitForTimeout(500);
        await page.clock.fastForward("01:00");
        await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
      };
      return { touch, drag, toTop, isScrolled, later };
    };

    test("a finger that only scrolls past a page does not work in it", async ({
      page,
      cli,
      writePage,
      browserName,
    }) => {
      test.skip(browserName !== "chromium", "Only there can a test move a finger.");
      // It scrolls up and down by itself, but not to the sides.
      const slider =
        '<p style="position:fixed;inset:auto 0 0 auto;margin:0;width:4rem;height:4rem;touch-action:pan-y"></p>';
      const { id } = await cli.create(await writePage("滑過", slider));
      const { touch, drag, toTop, isScrolled, later } = await hand(page);
      await page.clock.install();
      await page.goto(`/artifact/${id}`);
      await expect(preview(page)).toHaveText("滑過");
      const box = await panel(page).locator("iframe").boundingBox();
      if (!box) throw new Error("There is no preview.");
      const corner = { x: box.x + box.width - 10, y: box.y + box.height - 10, id: 0 };
      // As slow as it gets.
      await drag(corner, 1, 60);
      await touch("touchEnd", []);
      await cli.publish(id, await writePage("兩指", slider), 1);
      await later();
      await expect(preview(page)).toHaveText("兩指");
      // With two fingers, which only scroll above that corner. Now and then the browser does not take
      // that for scrolling. Then nothing moves, and it is right to say that somebody uses the page.
      const both = (y: number) => [0, 1].map((id) => ({ x: corner.x - 8 * id, y, id }));
      await expect(async () => {
        await page.reload();
        await expect(preview(page)).toHaveText("兩指");
        await toTop();
        await touch("touchStart", both(corner.y - 60).slice(0, 1));
        await touch("touchStart", both(corner.y - 60));
        for (let y = 65; y <= 120; y += 5) await touch("touchMove", both(corner.y - y));
        await touch("touchEnd", []);
        expect(await isScrolled()).toBe(true);
      }).toPass();
      await cli.publish(id, await writePage("長頁", '<p style="height:200rem">'), 2);
      await later();
      await expect(preview(page)).toHaveText("長頁");
      // Now it is the page itself that scrolls.
      await toTop();
      await drag(corner, 5, 60);
      await touch("touchEnd", []);
      const inside =
        '<div id="host"></div><script>host.attachShadow({ mode: "open" }).innerHTML = "<div style=\\"position:fixed;inset:0;overflow:auto\\"><p style=\\"height:200rem\\">"</script>';
      await cli.publish(id, await writePage("元件", inside), 3);
      await later();
      await expect(preview(page)).toHaveText("元件");
      // And here a part of it that keeps to itself.
      await toTop();
      await drag(corner, 5, 60);
      await touch("touchEnd", []);
      await cli.publish(id, await writePage("畫上", drawing), 4);
      await later();
      await expect(preview(page)).toHaveText("畫上");

      const canvas = panel(page).frameLocator("iframe").locator("canvas");
      await canvas.scrollIntoViewIfNeeded();
      const field = await canvas.boundingBox();
      if (!field) throw new Error("There is no canvas.");
      // Also as long as the finger is down, and if it is only a short line.
      await drag({ x: field.x + 30, y: field.y + 125 }, 27, 54);
      await cli.publish(id, await writePage("之後", drawing), 5);
      await later();
      await expect(panel(page).getByText("v6 is out")).toBeVisible();
      await expect(preview(page)).toHaveText("畫上");
      // Something else interrupts it. That is no scrolling either.
      await touch("touchCancel", []);
      await page.waitForTimeout(200);
      await expect(preview(page)).toHaveText("畫上");
      await expect(panel(page).frameLocator("iframe").locator("output")).toHaveText("2");
    });

    test.describe("next to the list", () => {
      test.use({ viewport: { width: 950, height: 400 } });

      test("what else scrolls does not take a drawing away", async ({
        page,
        cli,
        word,
        writePage,
        browserName,
      }) => {
        test.skip(browserName !== "chromium", "Only there can a test move a finger.");
        const { touch, drag, toTop, later } = await hand(page);
        // A swipe goes on for a moment, and only this keeps the next finger from joining it.
        const steady = drawing.replace('style="', 'style="touch-action:none;');
        for (let n = 0; n < 8; n++) await cli.create(await writePage(`${word} ${n}`));
        const { id } = await cli.create(await writePage(`${word} 塗鴉`, steady));
        const row = page.locator(`[data-item="${id}"]`);
        const count = panel(page).frameLocator("iframe").locator("output");
        const canvas = async () => {
          const box = await panel(page).frameLocator("iframe").locator("canvas").boundingBox();
          if (!box) throw new Error("There is no canvas.");
          return { x: box.x + 30, y: box.y + 60 };
        };
        await page.clock.install();
        await page.goto("/");
        await page.getByRole("searchbox").fill(word);
        await expect(preview(page)).toHaveText(`${word} 塗鴉`);
        // The press opens it for good, and the list goes back to it.
        await page.locator("[data-item]").last().scrollIntoViewIfNeeded();
        await expect(row).not.toBeInViewport();
        await drag(await canvas(), 20, 40);
        await expect(row).toBeInViewport();
        await touch("touchCancel", []);
        await cli.publish(id, await writePage("塗鴉二", steady), 1);
        await later();
        await expect(panel(page).getByText("v2 is out")).toBeVisible();
        await expect(count).toHaveText("2");

        // Right after a finger that only scrolled past.
        await page.reload();
        await expect(preview(page)).toHaveText("塗鴉二");
        await toTop();
        const heading = await preview(page).boundingBox();
        if (!heading) throw new Error("There is no heading.");
        await drag({ x: heading.x + 5, y: heading.y + 5 }, 10, 40);
        await touch("touchEnd", []);
        await drag(await canvas(), 20, 40);
        await touch("touchEnd", []);
        await cli.publish(id, await writePage("塗鴉三", steady), 2);
        await later();
        await expect(panel(page).getByText("v3 is out")).toBeVisible();
        await expect(count).toHaveText("2");

        // With another finger that rests next to the page.
        await page.reload();
        await expect(preview(page)).toHaveText("塗鴉三");
        await toTop();
        const title = await panel(page).getByRole("heading").first().boundingBox();
        if (!title) throw new Error("There is no title.");
        const resting = { x: title.x + 5, y: title.y + 5, id: 0 };
        const drawn = { ...(await canvas()), id: 1 };
        await touch("touchStart", [resting]);
        await touch("touchStart", [resting, drawn]);
        await touch("touchMove", [resting, { ...drawn, y: drawn.y - 20 }]);
        await expect(count).toHaveText("1");
        await touch("touchEnd", []);
        await cli.publish(id, await writePage("塗鴉四", steady), 3);
        await later();
        await expect(panel(page).getByText("v4 is out")).toBeVisible();
        await expect(count).toHaveText("1");
      });
    });
  });
});
