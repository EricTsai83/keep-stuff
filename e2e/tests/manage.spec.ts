import type { Locator, Page, Request } from "@playwright/test";
import { CONTENT_ORIGIN, expect, SITE_ORIGIN, test } from "../support/keepstuff.ts";

const TIME = /(Today|Yesterday), \d{2}:\d{2}/;
const rows = (page: Page) => page.locator("[data-item]");
const panel = (page: Page) => page.getByRole("region", { name: "Selected page" });
/** What is said about the version in the preview, under the title. */
const bar = (page: Page) => panel(page).locator("[data-part=version]");
/** From here, the Tab key leads into the preview. */
const lastAbove = (page: Page) => panel(page).locator("[data-open]");
const versionMenu = (page: Page) => panel(page).getByRole("button", { name: /choose a version$/ });
const versions = (page: Page) => page.getByRole("menuitemradio", { name: /^v\d/ });
const pickVersion = async (page: Page, name: string) => {
  await versionMenu(page).click();
  await versions(page)
    .filter({ hasText: new RegExp(`^${name}(?!\\d)`) })
    .click();
};
const preview = (page: Page) => panel(page).frameLocator("iframe").getByRole("heading");
const question = (page: Page) => page.getByRole("alertdialog");
const answer = (page: Page, name: string) =>
  question(page).getByRole("button", { name, exact: true }).click();

/**
 * All tests share one library. Pages of others may be deleted meanwhile, or go somewhere by
 * themselves in their picture, which takes up a step of the way back.
 */
async function find(page: Page, word: string, count = 1) {
  await page.getByRole("searchbox", { name: "Search your library" }).fill(word);
  await expect(rows(page)).toHaveCount(count);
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

  await page.goto("/library");
  await find(page, word);
  await expect(rows(page)).toContainText("Private");
  await expect(rows(page)).toContainText("Draft");

  // The preview works although nothing is shared yet.
  await expect(preview(page)).toContainText("二");
  const visibility = panel(page).getByRole("combobox", { name: "Who can view" });
  await expect(visibility).toBeInViewport({ ratio: 1 });
  await panel(page).getByRole("button", { name: "View draft" }).click();
  await expect(preview(page)).toContainText("草稿");
  await expect(panel(page).getByText("Only you can see this")).toBeVisible();
  await versionMenu(page).click();
  await expect(versions(page)).toHaveCount(2);
  for (const version of await versions(page).all()) await expect(version).toContainText(TIME);
  await versions(page).nth(1).click();
  await expect(preview(page)).toContainText("一");

  // Choosing an option asks first. Cancelling changes nothing.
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
  await expect(versionMenu(page)).toHaveAccessibleName(/^v3,/);
  await expect(preview(page)).toContainText("一");
  await reader.reload();
  await expect(reader.frameLocator("iframe").getByRole("heading")).toContainText("一");

  // A shared item opens at the address readers use. The owner can go on from there.
  const shared = page.waitForEvent("popup");
  await panel(page).getByRole("link", { name: "Open", exact: true }).click();
  const own = await shared;
  await expect(own).toHaveURL(shareUrl);
  await own.getByRole("link", { name: "Manage" }).click();
  await expect(own).toHaveURL(`${SITE_ORIGIN}/library/${id}`);
  await own.close();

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
  await page.goto(`/library/${id}`);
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
  const notes = '<input aria-label="Notes">';
  const { id } = await cli.create(await writePage("還沒分享", notes));
  await page.goto(`/library/${id}`);
  const field = whole(page).contentFrame().getByLabel("Notes");
  await field.fill("half done");
  const open = panel(page).getByRole("link", { name: "Open", exact: true });
  const row = page.locator(`[data-item="${id}"]`);
  // In a tab of its own, so that nothing is lost here. From the list it is the same.
  for (const act of [() => open.click(), () => row.dblclick(), () => row.press("Enter")]) {
    const opened = page.waitForEvent("popup");
    await act();
    const own = await opened;
    await expect(own).toHaveURL(`${SITE_ORIGIN}/library/${id}/read`);
    await expect(own.frameLocator("main > iframe").getByRole("heading")).toHaveText("還沒分享");
    await expect(own.getByText("Only you can see this")).toBeVisible();
    await own.close();
  }
  await expect(page).toHaveURL(`${SITE_ORIGIN}/library/${id}`);
  await expect(field).toHaveValue("half done");

  // On a phone it takes the place of this one, and "back" returns.
  await page.setViewportSize({ width: 390, height: 844 });
  await open.click();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/library/${id}/read`);
  // The address changes first. Until the page has loaded, the list and the preview are still there.
  await expect(page.frameLocator("main > iframe").getByRole("heading")).toHaveText("還沒分享");
  await page.goBack();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/library/${id}`);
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
  await page.goto(`/library/${id}/read`);
  await work.getByLabel("Notes").fill("half done");
  await later();
  await expect(page.getByText("Links in here may have expired")).toBeVisible();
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
  await page.getByRole("button", { name: "Reload" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Links in here may have expired")).toHaveCount(0);
  await expect(work.getByRole("heading")).toHaveText("第二版");
  await expect(page.locator("iframe")).toBeFocused();

  await save("草稿二", 0);
  await page.goto(`/library/${id}/read?version=draft`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("草稿二");
  await work.getByLabel("Notes").fill("half done");
  await save("草稿三", 1);
  await later();
  await expect(page.getByText("New draft saved")).toBeVisible();
  // The one that is shown cannot be loaded any more.
  await expect(page.getByRole("button", { name: "Reload" })).toHaveCount(0);
  await expect(work.getByLabel("Notes")).toHaveValue("half done");
  await page.getByRole("button", { name: "Update" }).click();
  await expect(work.getByRole("heading")).toHaveText("草稿三");
});

/** Long enough for a new address of a preview, and for asking what is new. */
const later = async (page: Page) => {
  await page.waitForTimeout(1100); // An address made in the same second is the same one.
  await page.clock.fastForward("56:00");
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("visibilitychange"));
  });
};
/** Where the management site asks for the address of a page. */
const PREVIEWS = /\/api\/.*preview/;
const whole = (page: Page) =>
  page.locator("[data-part=preview] iframe, main > iframe, [data-work] > iframe");
const update = (page: Page) => page.getByRole("button", { name: "Update", exact: true });

for (const place of ["the list", "the panel", "full size", "the share link"])
  test(`a page that somebody reads stays where it is, ${place}`, async ({
    page,
    cli,
    word,
    writePage,
  }) => {
    const long = '<p style="height:200rem"></p>';
    // More than the three lines that are shown, so that every name takes as many.
    const title = `${word} ${"一".repeat(60)}`;
    const { id } = await cli.create(await writePage(`${word} 一`, long), "--title", title);
    const { shareUrl } = await cli.share(id, "link");
    const isListed = place === "the list";
    await page.clock.install();
    if (isListed) {
      await page.goto("/library");
      await find(page, word);
    } else if (place === "the share link") await page.goto(shareUrl);
    else await page.goto(`/library/${id}${place === "full size" ? "/read" : ""}`);
    const frame = whole(page);
    const work = frame.contentFrame();
    await expect(work.getByRole("heading")).toHaveText(`${word} 一`);
    await expect(frame).toHaveCSS("opacity", "1");
    await page.evaluate(() => document.fonts.ready);
    // Without a press, as somebody does who only reads.
    const root = work.locator("html");
    await root.evaluate((html) => html.scrollTo(0, 300));
    const box = await frame.boundingBox();

    if (place !== "the share link") {
      await later(page);
      await expect(page.getByText("Links in here may have expired")).toBeVisible();
      expect(await frame.boundingBox()).toEqual(box);
    }
    if (isListed) {
      await cli.create(await writePage(`${word} 新來的`));
      await later(page);
      await expect(rows(page)).toHaveCount(2);
    }
    // It does not fit what was searched for any more, but its name takes as many lines.
    const name = "二".repeat(80);
    const names = ["--id", id, "--title", name, "--expected-version", "1"];
    await cli.run("publish", await writePage("二", long), ...names);
    await later(page);
    const news = page.getByText("v2 is out");
    await expect(news).toBeVisible();
    expect(await frame.boundingBox()).toEqual(box);
    expect(await root.evaluate((html) => html.scrollTop)).toBe(300);
    await update(page).click();
    await expect(work.getByRole("heading")).toHaveText("二");
    await expect(news).toHaveCount(0);
    await expect(page.getByTitle("v2 is out")).toHaveCount(0);
    // Until it has loaded, it is out of sight and has no place yet.
    await expect(frame).toHaveCSS("opacity", "1");
    expect(await frame.boundingBox()).toEqual(box);
  });

/** A place where it is about noon, so that "today" stays that while the clock runs ahead. */
const noon = 12 - new Date().getUTCHours();
const NOON = noon ? `Etc/GMT${noon > 0 ? "-" : "+"}${Math.abs(noon)}` : "UTC";

const TITLES = ["Twenty four letters 1", "很長的標題".repeat(22)];
for (const [title, place] of TITLES.flatMap((title) =>
  ["", "/read", "/read?version=1", "shared"].map((place) => [title, place] as const),
))
  test(`news fits any width, ${place || "next to the list"}, “${title.slice(0, 6)}”`, async ({
    browser,
    cli,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage(title));
    const { shareUrl } = await cli.share(id, "link");
    const page = await browser.newPage({ timezoneId: NOON });
    await page.clock.install();
    await page.goto(place === "shared" ? shareUrl : `/library/${id}${place}`);
    await expect(whole(page)).toHaveCSS("opacity", "1");
    // It comes last, and may take a row of its own.
    await expect(page.getByRole("button", { name: /^Copy/ }).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const widths = [188, 200, 320, 375, 480, 700, 1000];
    const boxAt = async (width: number) => {
      await page.setViewportSize({ width, height: 800 });
      // The buttons take a moment to get their size.
      await page.evaluate(async () => {
        await new Promise((done) => requestAnimationFrame(done));
        const moving = document.getAnimations().filter((one) => one instanceof CSSTransition);
        await Promise.all(moving.map(({ finished }) => finished.catch(() => {})));
      });
      return whole(page).boundingBox();
    };
    const before = new Map<number, Awaited<ReturnType<typeof boxAt>>>();
    for (const width of widths) before.set(width, await boxAt(width));

    await cli.publish(id, await writePage(title), 1);
    await later(page);
    const isFixed = place.endsWith("1");
    const news = page.getByText(isFixed ? "Links in here may have expired" : "v2 is out");
    const button = page.getByRole("button", { name: isFixed ? "Reload" : "Update", exact: true });
    await expect(button).toBeVisible();
    for (const width of widths) {
      const at = `at ${width}`;
      expect(await boxAt(width), at).toEqual(before.get(width));
      expect((await news.boundingBox())?.width, at).toBeGreaterThan(width < 300 ? 40 : 150);
      // Neither cut off nor over the next button.
      const press = await button.boundingBox();
      const next = page.getByRole("button", { name: place ? "Close" : /^Copy/ }).first();
      const other = await next.boundingBox();
      if (!press || !other) throw new Error("There is no button.");
      const isBeside = Math.abs(other.y - press.y) < 20 && other.x > press.x;
      if (place) {
        expect(isBeside, at).toBe(true);
        await button.click({ trial: true });
        await next.click({ trial: true });
        expect(other.x + other.width, at).toBeLessThanOrEqual(width);
      }
      expect(press.x + press.width, at).toBeLessThanOrEqual(isBeside ? other.x : width);
    }
    await page.close();
  });

test("the line above a preview keeps the focus when it says something else", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("一"));
  await cli.publish(id, await writePage("二"), 1);
  await page.clock.install();
  await page.goto(`/library/${id}?version=1`);
  await expect(preview(page)).toHaveText("一");
  await expect(whole(page)).toHaveCSS("opacity", "1");
  await page.getByRole("button", { name: "Back to v2" }).focus();
  await later(page);
  await expect(page.getByRole("button", { name: "Reload" })).toBeFocused();
});

test("a draft that is published meanwhile moves nothing and takes no focus away", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("一"));
  const { shareUrl } = await cli.share(id, "link");
  let version = 1;
  const publishDraft = async () => {
    await cli.run("publish", "--draft", "--id", id, "--expected-version", String(version));
    version++;
    await later(page);
    await expect(page.getByText(`v${version} is out`)).toBeVisible();
  };
  const save = async () => {
    const file = await writePage(`草稿 ${version}`);
    const saved = await cli.run("save", file, "--id", id, "--expected-revision", `${version - 1}`);
    expect(saved).toMatchObject({ ok: true });
  };
  await page.clock.install();
  await page.setViewportSize({ width: 200, height: 800 });

  await save();
  await page.goto(`/library/${id}?version=draft`);
  await expect(preview(page)).toHaveText("草稿 1");
  await expect(whole(page)).toHaveCSS("opacity", "1");
  await page.evaluate(() => document.fonts.ready);
  const box = await whole(page).boundingBox();
  await panel(page).getByRole("link", { name: "Open draft" }).focus();
  await publishDraft();
  expect(await whole(page).boundingBox()).toEqual(box);
  await expect(bar(page)).toBeFocused();

  await save();
  await page.goto(`/library/${id}`);
  await expect(whole(page)).toHaveCSS("opacity", "1");
  await panel(page).getByRole("button", { name: "View draft" }).focus();
  const line = await bar(page).boundingBox();
  await publishDraft();
  await expect(update(page)).toBeFocused();
  expect(await bar(page).boundingBox()).toEqual(line);

  // Nor does it close what somebody is copying from.
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("Not allowed"));
  });
  await panel(page).getByRole("button", { name: "Copy link" }).click();
  const text = page.getByRole("textbox", { name: "Text to copy" });
  await expect(text).toHaveValue(shareUrl);
  await cli.publish(id, await writePage("又一版"), version);
  await later(page);
  await expect(page.getByText(`v${version + 1} is out`)).toBeAttached();
  await expect(text).toHaveValue(shareUrl);
});

test("a page that was left for a moment stays too", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("一"));
  await cli.publish(id, await writePage("二"), 1);
  await page.clock.install();
  await page.goto(`/library/${id}`);
  await expect(preview(page)).toHaveText("二");
  await expect(whole(page)).toHaveCSS("opacity", "1");
  // Back before the other one has come.
  await page.route(PREVIEWS, () => {});
  await pickVersion(page, "v1");
  await expect(whole(page)).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Back to v2" }).click();
  await expect(preview(page)).toHaveText("二");
  await page.unroute(PREVIEWS);
  await cli.publish(id, await writePage("三"), 2);
  await later(page);
  await expect(page.getByText("v3 is out")).toBeVisible();
  await expect(preview(page)).toHaveText("二");
});

test("the versions stay open while a new one is on its way", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("第 1 版"));
  await cli.publish(id, await writePage("第 2 版"), 1);
  // Its row goes at once, and the version that takes its place comes later.
  await cli.run("save", await writePage("第 3 版"), "--id", id, "--expected-revision", "0");
  await page.clock.install();
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(`/library/${id}`);
  await expect(whole(page)).toHaveCSS("opacity", "1");
  await versionMenu(page).click();
  const menu = page.getByRole("menu");
  await expect(versions(page)).toHaveCount(2);
  await expect(menu.getByRole("menuitemradio", { name: /^Draft/ })).toBeVisible();
  const own = page.locator("[data-part=preview] iframe");
  const box = await own.boundingBox();

  let answer = () => {};
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(`**/items/${id}`, async (route) => {
    await slow;
    await route.continue();
  });
  await cli.run("publish", "--draft", "--id", id, "--expected-version", "2");
  await later(page);
  await expect(page.getByText("v3 is out")).toBeAttached();
  await expect(versions(page)).toHaveCount(2);
  await expect(menu).toBeVisible();
  expect(await own.boundingBox()).toEqual(box);
  answer();
  await expect(versions(page)).toHaveCount(3);
  await expect(menu).toBeVisible();
  expect(await own.boundingBox()).toEqual(box);
  // The page in the preview is still the one before.
  await expect(versions(page).nth(1)).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(versionMenu(page)).toBeFocused();

  // It can be chosen here as well as with the button.
  await pickVersion(page, "v3");
  await expect(preview(page)).toHaveText("第 3 版");
  await expect(update(page)).toHaveCount(0);
});

test("many versions scroll in their menu, and each has its own link", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("第 1 版"));
  await cli.share(id, "link");
  for (let version = 1; version < 12; version++)
    await cli.publish(id, await writePage(`第 ${version + 1} 版`), version);
  await page.goto(`/library/${id}`);
  await versionMenu(page).click();
  await expect(versions(page)).toHaveCount(12);
  expect((await page.getByRole("menu").boundingBox())?.height).toBeLessThan(360);
  await versions(page).last().click();
  await expect(preview(page)).toHaveText("第 1 版");
  await expect(panel(page).getByRole("button", { name: "Copy link to v1" })).toBeVisible();
  await panel(page).getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Copy link to v12" })).toBeVisible();
});

test("Reload keeps the page until there is an address for it", async ({ page, cli, writePage }) => {
  test.slow(); // One answer never comes, which takes ten seconds to notice.
  const { id } = await cli.create(await writePage("一"));
  const save = async (revision: number) => {
    const file = await writePage(`草稿 ${revision}`, '<input aria-label="Notes">');
    const names = ["--id", id, "--expected-revision", `${revision}`];
    expect(await cli.run("save", file, ...names)).toMatchObject({ ok: true });
  };
  await save(0);
  await page.clock.install();
  await page.goto(`/library/${id}/read?version=draft`);
  await expect(whole(page)).toHaveCSS("opacity", "1");
  const notes = whole(page).contentFrame().getByLabel("Notes");
  await notes.fill("half done");
  await later(page);
  const reload = page.getByRole("button", { name: "Reload" });
  const failure = page.getByText("The page couldn’t be loaded. Try again.");

  await page.context().setOffline(true);
  await reload.click();
  await expect(failure).toBeVisible();
  await expect(notes).toHaveValue("half done");
  await page.context().setOffline(false);
  await expect(failure).toHaveCount(0, { timeout: 10_000 });

  // Nor does it come back to it much later.
  await page.route(PREVIEWS, () => {});
  await reload.click();
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await page.unroute(PREVIEWS);
  await expect(notes).toHaveValue("half done");

  // There is a newer one, which the page does not know of yet.
  await save(1);
  await reload.click();
  await expect(page.getByText("New draft saved")).toBeVisible();
  await expect(notes).toHaveValue("half done");
  await update(page).click();
  await expect(whole(page).contentFrame().getByRole("heading")).toHaveText("草稿 1");
});

/** Where the page of an item is. The address begins with the ID. */
const framed = (id: string) => (url: URL) =>
  url.origin === CONTENT_ORIGIN && url.pathname.includes(`/p/${btoa(`["${id}`).slice(0, 20)}`);

for (const place of ["", "/read"])
  test(`a draft that is replaced before it loads says so and offers the new one, ${place || "the panel"}`, async ({
    page,
    cli,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage("一"));
    const save = async (revision: number) => {
      const names = ["--id", id, "--expected-revision", `${revision}`];
      const file = await writePage(`草稿 ${revision}`);
      expect(await cli.run("save", file, ...names)).toMatchObject({ ok: true });
    };
    await save(0);
    await page.clock.install();
    await page.goto(`/library/${id}${place}?version=draft`);
    const frame = whole(page).contentFrame();
    await expect(frame.getByRole("heading")).toHaveText("草稿 0");
    await expect(whole(page)).toHaveCSS("opacity", "1");
    await later(page);

    // Between the answer with its address and the page itself.
    let isSaved = false;
    await page.route(framed(id), async (route) => {
      if (!isSaved) await save(1);
      isSaved = true;
      await route.continue();
    });
    await page.getByRole("button", { name: "Reload" }).click();
    await expect(frame.getByRole("heading")).toHaveText("This draft has been replaced");
    await expect(page.getByText("New draft saved")).toBeVisible();
    // The page in there may say so again and again.
    let asked = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === `/admin/api/items/${id}`) asked++;
    });
    await whole(page)
      .contentFrame()
      .locator("html")
      .evaluate(() => {
        for (let i = 0; i < 5; i++)
          setTimeout(() => parent.postMessage("keepstuff:replaced", "*"), i * 100);
      });
    await page.waitForTimeout(800);
    expect(asked).toBe(0);
    await update(page).click();
    await expect(frame.getByRole("heading")).toHaveText("草稿 1");
    await expect(update(page)).toHaveCount(0);
  });

test("Reload is not about a page that was opened since", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("一", '<input aria-label="Notes">'));
  await cli.publish(id, await writePage("二"), 1);
  await page.clock.install();
  await page.goto(`/library/${id}?version=1`);
  await expect(whole(page)).toHaveCSS("opacity", "1");
  await later(page);
  const reload = page.getByRole("button", { name: "Reload" });
  await expect(reload).toBeVisible();

  let answer = () => {};
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const isIt = (request: Request) =>
    PREVIEWS.test(request.url()) && request.postDataJSON()?.number === 1;
  await page.route(PREVIEWS, async (route) => {
    if (isIt(route.request())) await slow;
    await route.continue().catch(() => {});
  });
  // Given up, or answered after all.
  const over = Promise.race([
    page.waitForEvent("requestfailed", isIt),
    page.waitForEvent("requestfinished", isIt),
  ]);
  await reload.click();
  await pickVersion(page, "v2");
  await expect(preview(page)).toHaveText("二");
  await pickVersion(page, "v1");
  const notes = whole(page).contentFrame().getByLabel("Notes");
  await notes.fill("half done");
  await page.waitForTimeout(1100); // As in `later`: only then is it another address.
  answer();
  await over;
  await page.waitForTimeout(1000);
  await expect(notes).toHaveValue("half done");
  await expect(page.getByText("couldn’t be loaded")).toHaveCount(0);
});

test("a reader on a low screen stays where they are", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("一"));
  const { shareUrl } = await cli.share(id, "link");
  await page.clock.install();
  await page.setViewportSize({ width: 660, height: 320 });
  await page.goto(shareUrl);
  const link = page.getByRole("link", { name: "v1", exact: true });
  await link.focus();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const box = await whole(page).boundingBox();
  await cli.publish(id, await writePage("二"), 1);
  await later(page);
  await expect(update(page)).toBeInViewport({ ratio: 1 });
  await expect(link).toBeFocused();
  expect(await whole(page).boundingBox()).toEqual(box);
});

test("an old draft is not asked for again and again", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("一"));
  const save = async (revision: number) => {
    const names = ["--id", id, "--expected-revision", `${revision}`];
    await cli.run("save", await writePage(`草稿 ${revision}`), ...names);
  };
  await save(0);
  await page.clock.install();
  await page.goto(`/library/${id}/read?version=draft`);
  await expect(whole(page)).toHaveCSS("opacity", "1");
  await save(1);
  let refusals = 0;
  page.on("response", (response) => {
    if (response.status() === 409) refusals++;
  });
  await later(page);
  await expect(page.getByText("New draft saved")).toBeVisible();
  await expect.poll(() => refusals).toBe(1);
  await page.clock.runFor("03:00");
  // Nor when somebody comes back to the tab.
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(500);
  expect(refusals).toBe(1);
});

test("the focus goes from one notice to the next, and neither moves anything", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("一"));
  await page.clock.install();
  await page.setViewportSize({ width: 200, height: 800 });
  await page.goto(`/library/${id}?version=1`);
  await expect(whole(page)).toHaveCSS("opacity", "1");
  await page.evaluate(() => document.fonts.ready);
  const line = await bar(page).boundingBox();
  await later(page);
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  // With an older version there is more to choose from.
  await cli.publish(id, await writePage("二"), 1);
  await later(page);
  // Out of sight, as the news takes the whole bar at this width.
  await expect(bar(page).locator("[aria-label$='choose a version']")).toBeAttached();
  expect(await bar(page).boundingBox()).toEqual(line);

  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`/library/${id}/read`);
  await expect(whole(page)).toHaveCSS("opacity", "1");
  await later(page);
  await page.getByRole("button", { name: "Reload" }).focus();
  await page.route(/\/admin\/api\//, (route) => route.fulfill({ status: 401, body: "Sign in" }));
  await later(page);
  await expect(page.getByRole("link", { name: "Sign in again" })).toBeFocused();

  await page.unroute(/\/admin\/api\//);
  await page.goto(`/library/${id}`);
  await expect(whole(page)).toHaveCSS("opacity", "1");
  const box = await whole(page).boundingBox();
  await page.route(/\/admin\/api\//, (route) => route.fulfill({ status: 401, body: "Sign in" }));
  await later(page);
  await expect(page.getByRole("button", { name: "Reload the page" })).toBeInViewport();
  expect(await whole(page).boundingBox()).toEqual(box);
});

for (const place of ["", "/read"])
  test(`a page that could not be renewed says so once it can, ${place || "next to the list"}`, async ({
    page,
    cli,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage("斷線", '<input aria-label="Notes">'));
    await page.clock.install();
    await page.goto(`/library/${id}${place}`);
    await expect(whole(page)).toHaveCSS("opacity", "1");
    const notes = whole(page).contentFrame().getByLabel("Notes");
    await notes.fill("half done");
    // Not the pictures of other pages.
    const own = `**/items/${id}/previews`;
    const failToRenew = async () => {
      let refusals = 0;
      await page.route(own, (route) => {
        refusals++;
        const error = { code: "UNAVAILABLE", message: "" };
        return route.fulfill({ status: 503, json: { error } });
      });
      await later(page);
      while (refusals < 3) {
        await page.waitForTimeout(100);
        await page.clock.runFor(1000);
      }
      await page.waitForTimeout(300);
    };
    const reload = page.getByRole("button", { name: "Reload" });
    await failToRenew();
    await expect(reload).toHaveCount(0);
    await page.unroute(own);
    await page.clock.runFor("01:05");
    await expect(reload).toBeVisible();

    // The next address has expired as well by now, so the page is all there is.
    await failToRenew();
    await reload.click();
    const failure = page.locator("[data-sonner-toast]");
    await expect(failure).toHaveText("The page couldn’t be loaded. Try again.");
    await expect(notes).toHaveValue("half done");
    // On a phone both are at the bottom, and it must not cover what can be pressed.
    if (place)
      for (const width of [188, 320, 650, 720]) {
        await page.setViewportSize({ width, height: 700 });
        await expect(async () => {
          const said = await failure.boundingBox();
          const news = await page.locator("[data-news-toast] > div").boundingBox();
          if (!said || !news) throw new Error("Neither can be missing");
          const isAbove = said.y + said.height <= news.y;
          expect(isAbove || said.x + said.width <= news.x, `at ${width}`).toBe(true);
        }).toPass({ timeout: 5000 });
        await reload.click({ trial: true });
        await page.getByRole("button", { name: "Close", exact: true }).click({ trial: true });
      }
    await page.unroute(own);
    await reload.click();
    await expect(reload).toHaveCount(0);
    await expect(notes).toHaveValue("");
    await expect(whole(page).contentFrame().getByRole("heading")).toHaveText("斷線");
  });

test("what somebody types in the preview stays theirs", async ({ page, cli, writePage }) => {
  const notes = '<textarea aria-label="Notes"></textarea>';
  const { id } = await cli.create(await writePage("筆記一", notes));
  await page.clock.install();
  await page.goto(`/library/${id}`);
  await expect(page.locator(`[data-item="${id}"]`)).toBeInViewport();
  const field = panel(page).frameLocator("iframe").getByLabel("Notes");
  await expect(preview(page)).toBeVisible();
  await lastAbove(page).focus();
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

test("the preview can be as narrow as on a phone, and the page in it goes on", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const input = '<input aria-label="Notes"><p style="height:200rem"></p>';
  const { id } = await cli.create(await writePage(`${word} 一`, input));
  await cli.create(await writePage(`${word} 二`));
  await page.goto("/library");
  await find(page, word, 2);
  await rows(page).filter({ hasText: "一" }).click();
  const frame = whole(page);
  const work = frame.contentFrame();
  const notes = work.getByLabel("Notes");
  const width = () => work.locator("html").evaluate(() => innerWidth);
  const phone = panel(page).getByRole("button", { name: "Phone view" });
  await expect(phone).toHaveAttribute("aria-pressed", "false");
  await notes.fill("half done");
  const wide = await frame.boundingBox();

  // From far below the preview as well.
  await panel(page).getByRole("button", { name: "Add tags" }).scrollIntoViewIfNeeded();
  await phone.click();
  await expect(phone).toHaveAttribute("aria-pressed", "true");
  await expect(phone).toBeFocused();
  await expect.poll(width).toBe(390);
  await expect(notes).toHaveValue("half done");
  await expect(bar(page)).toBeInViewport({ ratio: 1 });

  // The next page is shown like that too.
  await rows(page).filter({ hasText: "二" }).click();
  await expect(preview(page)).toHaveText(`${word} 二`);
  await expect.poll(width).toBe(390);
  await phone.click();
  await expect.poll(width).toBeGreaterThan(500);
  await rows(page).filter({ hasText: "一" }).click();
  await expect(preview(page)).toHaveText(`${word} 一`);
  expect((await frame.boundingBox())?.height).toBe(wide?.height);

  // On a low screen the button stays in sight, and there is no room left below for what was higher.
  await phone.click();
  const { width: across = 0, height: down = 0 } = page.viewportSize() ?? {};
  const scrolled = () =>
    panel(page)
      .locator("[data-scroll]")
      .evaluate((box) => box.scrollHeight);
  const high = await scrolled();
  await page.setViewportSize({ width: across, height: 400 });
  await expect.poll(scrolled).toBeLessThan(high - 100);
  await phone.click();
  await phone.click();
  await expect(phone).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: across, height: down });

  // On a phone it is that narrow anyway.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(phone).toBeHidden();
  const { width: room = 0 } = (await frame.boundingBox()) ?? {};
  expect(room).toBeGreaterThan(300);
  expect(room).toBeLessThan(390);
  await expect(page).toHaveURL(new RegExp(id));
});

for (const [kind, hasTouch, sizes] of [
  ["one row", false, { 1135: 60, 1280: 60, 820: 90 }],
  ["two rows with fingers", true, { 768: 110, 1135: 110 }],
] as const)
  test(`what is above the preview takes ${kind}, whichever version is shown`, async ({
    browser,
    cli,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage(`一${"，名字很長".repeat(20)}`));
    await cli.publish(id, await writePage(`二${"，名字很長".repeat(20)}`), 1);
    await cli.share(id, "link", 2);
    const context = await browser.newContext({ hasTouch });
    const page = await context.newPage();
    for (const [width, most] of Object.entries(sizes))
      for (const search of ["", "?version=1", "?version=2"]) {
        await page.setViewportSize({ width: Number(width), height: 800 });
        await page.goto(`/library/${id}${search}`);
        await expect(preview(page)).toContainText(search.endsWith("1") ? "一" : "二");
        await expect(panel(page).getByRole("button", { name: /^Copy/ })).toBeVisible();
        const head = await panel(page).locator("header").boundingBox();
        expect(head?.height, `${search} at ${width}`).toBeLessThan(most);
      }
    // Without the list, its name and the way back to the list are there too.
    await page.getByRole("button", { name: "Hide the list" }).click();
    for (const width of [760, 1024, 1280])
      for (const search of ["", "?version=1", "?version=2"]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`/library/${id}${search}`);
        await expect(panel(page).getByRole("button", { name: /^Copy/ })).toBeVisible();
        const head = await panel(page).locator("header").boundingBox();
        expect(head?.height, `${search} at ${width} without the list`).toBeLessThan(
          hasTouch ? 110 : 60,
        );
      }
    await context.close();
  });

test("the preview can have all the room next to the list, and the page in it goes on", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const { id } = await cli.create(await writePage(`${word} 一`, '<input aria-label="Notes">'));
  await cli.create(await writePage(`${word} 二`));
  await page.clock.install();
  await page.goto("/library");
  await find(page, word, 2);
  await rows(page).filter({ hasText: "一" }).click();
  const frame = whole(page);
  const notes = frame.contentFrame().getByLabel("Notes");
  const large = panel(page).getByRole("button", { name: "Large preview" });
  const below = panel(page).getByRole("button", { name: "Add tags" });
  /** How far the page is from the sides and the end of the panel. */
  const gaps = async () => {
    const all = await panel(page).boundingBox();
    const own = await frame.boundingBox();
    if (!all || !own) return null;
    return [
      own.x - all.x,
      all.x + all.width - own.x - own.width,
      all.y + all.height - own.y - own.height,
    ].map(Math.round);
  };
  await expect(large).toHaveAttribute("aria-pressed", "false");
  await notes.fill("half done");
  const before = await frame.boundingBox();

  // From far below the preview as well.
  await below.scrollIntoViewIfNeeded();
  await large.click();
  await expect(large).toHaveAttribute("aria-pressed", "true");
  await expect(large).toBeFocused();
  // The first is the line between the list and the panel.
  await expect.poll(gaps).toEqual([1, 0, 0]);
  await expect(notes).toHaveValue("half done");
  await expect(below).toBeHidden();

  // Also in another window, and as narrow as on a phone.
  const { width = 0, height = 0 } = page.viewportSize() ?? {};
  await page.setViewportSize({ width: width - 100, height: height - 200 });
  await expect.poll(gaps).toEqual([1, 0, 0]);
  await page.setViewportSize({ width, height });
  const phone = panel(page).getByRole("button", { name: "Phone view" });
  await phone.click();
  await expect.poll(async () => (await frame.boundingBox())?.width).toBe(392);
  await expect.poll(async () => (await gaps())?.at(-1)).toBe(0);
  await phone.click();

  // What is said about the version is above it, and takes none of its room.
  await cli.publish(id, await writePage(`${word} 一`), 1);
  await page.clock.fastForward("01:00"); // Longer than nothing is asked for again.
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(bar(page).getByText("v2 is out")).toBeVisible();
  await expect(notes).toHaveValue("half done");
  await expect.poll(gaps).toEqual([1, 0, 0]);
  await bar(page).getByRole("button", { name: "Update" }).click();
  await expect(bar(page)).toBeFocused();
  await expect.poll(gaps).toEqual([1, 0, 0]);
  await page.goto(`/library/${id}?version=1`);
  await bar(page).getByRole("button", { name: "Back to v2" }).click();
  await expect.poll(gaps).toEqual([1, 0, 0]);

  // The next page is shown like that too, and so is this one after a visit to another page.
  await rows(page)
    .filter({ hasText: `${word} 二` })
    .click();
  await expect(preview(page)).toHaveText(`${word} 二`);
  await expect.poll(gaps).toEqual([1, 0, 0]);
  await page.goto(`/library/${id}`);
  await expect(preview(page)).toHaveText(`${word} 一`);
  await expect.poll(gaps).toEqual([1, 0, 0]);

  // On a phone the item has all the room anyway.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(large).toBeHidden();
  await expect(below).toBeVisible();
  await page.setViewportSize({ width, height });
  await large.click();
  await expect(below).toBeVisible();
  await expect.poll(async () => (await frame.boundingBox())?.height).toBe(before?.height);
});

test("the list can be made narrower or wider, and the page in the preview goes on", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("寬窄", '<input aria-label="Notes">'));
  await page.goto(`/library/${id}`);
  const notes = whole(page).contentFrame().getByLabel("Notes");
  await notes.fill("half done");
  const list = page.getByRole("region", { name: "Pages" });
  const line = page.getByRole("separator", { name: "Width of the list" });
  const widthOf = async (side: Locator) => Math.round((await side.boundingBox())?.width ?? 0);
  const width = () => widthOf(list);
  /** To the right, or to the left if it is less than nothing. Over the page in the preview as well. */
  const drag = async (by: number) => {
    const { x = 0, y = 0, width = 0 } = (await line.boundingBox()) ?? {};
    const [from, down] = [x + width / 2, y + 300];
    await page.mouse.move(from, down);
    await page.mouse.down();
    await page.mouse.move(from + by / 2, down, { steps: 4 });
    await page.mouse.move(from + by, down, { steps: 4 });
    await page.mouse.up();
  };
  const first = await width();
  await drag(120);
  await expect.poll(width).toBe(first + 120);
  await expect(line).toHaveAttribute("aria-valuenow", String(Math.round((first + 120) / 12.8)));
  await expect(notes).toHaveValue("half done");

  // It stays like that, and neither side gets too narrow.
  await page.reload();
  await expect.poll(width).toBe(first + 120);
  await drag(-400);
  await expect.poll(width).toBe(256);
  await drag(900);
  await expect.poll(() => widthOf(panel(page))).toBe(384);

  // What was asked for beyond that is forgotten, so the keyboard goes on from there.
  const most = await width();
  await line.press("ArrowLeft");
  await expect.poll(width).toBe(most - 16);
  await line.press("Home");
  await expect.poll(width).toBe(256);

  // Next to the thumbnails it is the panel that gets a width, and it has one of its own.
  await page.getByRole("button", { name: "Thumbnails" }).click();
  const before = await widthOf(panel(page));
  await drag(-200);
  await expect.poll(() => widthOf(panel(page))).toBe(before + 200);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect.poll(width).toBe(256);
  await line.dblclick();
  await expect.poll(width).toBe(first);

  // On a phone there is only one of the two.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(line).toBeHidden();
});

test("the list can be hidden, and the page in the preview goes on", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  await cli.create(await writePage(`${word} 二`), "--tag", word);
  const { id } = await cli.create(
    await writePage(`${word} 一`, '<input aria-label="Notes">'),
    "--tag",
    word,
  );
  await page.goto(`/library/${id}`);
  const notes = whole(page).contentFrame().getByLabel("Notes");
  await notes.fill("half done");
  const list = page.getByRole("region", { name: "Pages" });
  const hide = page.getByRole("button", { name: "Hide the list" });
  const show = page.getByRole("button", { name: "Show the list" });
  const line = page.getByRole("separator", { name: "Width of the list" });
  const title = panel(page).getByRole("heading", { name: `${word} 一` });
  const widthOf = async (side: Locator) => Math.round((await side.boundingBox())?.width ?? 0);
  const all = page.viewportSize()?.width ?? 0;
  const first = await widthOf(list);

  await hide.click();
  await expect(list).toBeHidden();
  await expect(show).toBeFocused();
  await expect.poll(() => widthOf(panel(page))).toBe(all);
  await expect(notes).toHaveValue("half done");
  // Nothing else says which one it is.
  await expect.poll(() => widthOf(title)).toBeGreaterThan(50);

  // It stays like that, until the list is needed.
  await page.reload();
  await expect(preview(page)).toHaveText(`${word} 一`);
  await expect(list).toBeHidden();
  await notes.fill("half done");
  await show.click();
  await expect(hide).toBeFocused();
  await expect.poll(() => widthOf(list)).toBe(first);
  await hide.click();
  await page.keyboard.press("/");
  await expect(page.getByRole("searchbox")).toBeFocused();
  await hide.click();
  await panel(page).getByRole("button", { name: word }).click();
  await expect(rows(page)).toHaveCount(2);

  // The line leads there as well, and back again.
  const drag = async (to: number) => {
    const { x = 0 } = (await line.boundingBox()) ?? {};
    // Right where the two sides meet, as the line is mostly on its right.
    await page.mouse.move(x + 2, 300);
    await page.mouse.down();
    await page.mouse.move(to + 20, 300, { steps: 4 });
    await page.mouse.move(to, 300, { steps: 4 });
  };
  await drag(40);
  await expect(list).toBeHidden();
  // Not let go yet.
  await page.mouse.move(300, 300, { steps: 4 });
  await expect.poll(() => widthOf(list)).toBe(300);
  await page.mouse.move(40, 300, { steps: 4 });
  await page.mouse.up();
  await expect(list).toBeHidden();
  await show.click();
  await expect.poll(() => widthOf(list)).toBe(first);
  await hide.click();
  await drag(320);
  await page.mouse.up();
  await expect.poll(() => widthOf(list)).toBe(320);
  await expect(notes).toHaveValue("half done");
  await hide.click();
  await line.press("Enter");
  await expect.poll(() => widthOf(list)).toBe(320);

  // Next to the thumbnails too.
  await page.getByRole("button", { name: "Thumbnails" }).click();
  await hide.click();
  await expect.poll(() => widthOf(panel(page))).toBe(all);

  // The search brings it back while the line is being dragged, and it stays.
  await page.getByRole("button", { name: "Show the list" }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await hide.click();
  await drag(60);
  await page.keyboard.press("/");
  await page.mouse.up();
  await expect(list).toBeVisible();
  // Also if it was only hidden with the same movement, which a key ends.
  await drag(60);
  await expect(list).toBeHidden();
  await page.keyboard.press("/");
  await expect(page.getByRole("searchbox")).toBeFocused();
  await page.mouse.move(50, 300);
  await page.mouse.up();
  await expect(list).toBeVisible();
  await hide.click();

  // On a phone there is only one of the two anyway, and without a page only the list.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(show).toBeHidden();
  await panel(page).getByRole("button", { name: "Library" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(hide).toBeHidden();
  await page.setViewportSize({ width: all, height: 720 });
  await expect(list).toBeHidden();
  await page.goto("/library/00000000-0000-4000-8000-000000000000");
  await expect(page.getByText("This page doesn’t exist.")).toBeVisible();
  await expect(list).toBeVisible();
});

test("the list that came back as no page was left stays, and can be shown while it loads", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  await cli.create(await writePage(`${word} 一`));
  await cli.create(await writePage(`${word} 二`));
  const list = page.getByRole("region", { name: "Pages" });
  const hide = page.getByRole("button", { name: "Hide the list" });
  const show = page.getByRole("button", { name: "Show the list" });
  await page.goto("/library");
  await find(page, `${word} 一`);
  await rows(page).click();
  await expect(preview(page)).toHaveText(`${word} 一`);
  await hide.click();
  await askToDelete(page);
  await answer(page, "Delete");
  await expect(list).toBeVisible();
  await find(page, word);
  await expect(preview(page)).toHaveText(`${word} 二`);
  await expect(list).toBeVisible();
  await expect(page.getByRole("searchbox")).toBeFocused();

  await hide.click();
  const { promise: answered, resolve: goOn } = Promise.withResolvers<void>();
  await page.route("**/admin/api/items**", async (route) => {
    await answered;
    await route.continue();
  });
  await page.reload();
  await expect(show).toBeVisible();
  await page.getByRole("separator", { name: "Width of the list" }).press("Enter");
  await expect(list).toBeVisible();
  await hide.click();
  await show.click();
  await expect(hide).toBeFocused();
  await hide.click();
  await expect(show).toBeFocused();
  // The page brings a button of its own, which goes on where the other one was.
  goOn();
  await expect(preview(page)).toBeVisible();
  await expect(show).toBeFocused();
  await show.press("Enter");
  await expect(rows(page).first()).toBeVisible();
});

test("the name of the open page is said once, where the list does not show it", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const { id } = await cli.create(await writePage(`${word} 名字`));
  await page.goto(`/library/${id}`);
  await expect(preview(page)).toBeVisible();
  const name = panel(page).getByRole("heading", { name: `${word} 名字` });
  // Only for those who cannot see which one is marked in the list.
  await expect.poll(async () => (await name.boundingBox())?.width).toBe(1);
  await page.getByRole("searchbox").fill(`${word} nothing`);
  await expect(page.getByText(`“${word} 名字” is open, but isn’t in this list.`)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await name.boundingBox())?.width).toBeGreaterThan(50);
});

test("Tab leads out of a page that wants the focus back", async ({ page, cli, writePage }) => {
  const field =
    '<input aria-label="Needed"><i tabindex="-1"></i><script>const [field, other] = document.querySelectorAll("input, i"); field.onblur = () => { field.focus(); setTimeout(() => { other.focus(); field.focus() }, 120) }</script>';
  const { id } = await cli.create(await writePage("必填", field));
  await page.goto(`/library/${id}`);
  const needed = panel(page).frameLocator("iframe").getByLabel("Needed");
  await expect(needed).toBeVisible();
  await lastAbove(page).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.type("a");
  await expect(needed).toHaveValue("a");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(400);
  await expect(panel(page).getByRole("button", { name: "Add tags" })).toBeFocused();
});

test("a page may take the focus from its own field and use it right away", async ({
  page,
  cli,
  writePage,
}) => {
  const editor =
    '<input aria-label="First"><div contenteditable aria-label="Text" role="textbox"></div><button>Insert</button><script>document.querySelector("button").onclick = () => { const [first, text] = document.querySelectorAll("input, div"); first.focus(); first.blur(); text.focus(); document.execCommand("insertText", false, "here") }</script>';
  const { id } = await cli.create(await writePage("編輯器", editor));
  await page.goto(`/library/${id}`);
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
  await page.goto(`/library/${id}`);
  const work = panel(page).frameLocator("iframe");
  await work.locator("canvas").click();
  await page.keyboard.type("wasd");
  await expect(work.locator("output")).toHaveText("wasd");

  await pickVersion(page, "v1");
  await panel(page).getByRole("button", { name: "Restore…" }).click();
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
  await page.goto(`/library/${id}`);
  const field = panel(page).frameLocator("iframe").getByLabel("Notes");
  await expect(field).toBeVisible();
  await lastAbove(page).focus();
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
  await expect(versionMenu(page)).toHaveAccessibleName(/^v1,/);
  await expect(panel(page).locator("iframe")).toHaveAttribute("title", "Preview of 筆記一");
  await expect(page).toHaveTitle("筆記一 · KeepStuff");
  await pickVersion(page, "v2");
  await expect(preview(page)).toHaveText("筆記二");
  await expect(versionMenu(page)).toHaveAccessibleName(/^v2,/);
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
  await page.goto(`/library/${id}?version=1`);
  const field = panel(page).frameLocator("iframe").getByLabel("Notes");
  await expect(field).toBeVisible();
  await lastAbove(page).focus();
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
  await page.goto(`/library/${id}`);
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
    await page.goto(`/library/${id}`);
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
  await page.goto(`/library/${id}`);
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
  await page.goto("/library");
  const search = page.getByRole("searchbox", { name: "Search your library" });
  await search.fill(word);
  await expect(rows(page)).toHaveCount(2);
  const work = panel(page).frameLocator("iframe");
  await work.locator("canvas").click();
  await expect(work.locator("output")).toHaveText("1");
  // The page keeps the press to itself, so the focus is still in the search.
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(`${SITE_ORIGIN}/library/${id}`);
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
  await page.goto(`/library/${id}`);
  await shareWith(page, "Shown in Explore");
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
  await page.goto(`/library/${id}`);
  await expect(panel(page)).toContainText("後來的摘要");
  await pickVersion(page, "v1");
  await panel(page).getByRole("button", { name: "Restore…" }).click();
  await expect(question(page)).toBeVisible();
  const down = { status: 503, contentType: "application/json", body: "{}" };
  await page.route(/\/admin\/api\/items(\?|\/[^/]+$)/, (route) => route.fulfill(down));
  await answer(page, "Publish as v3");
  await expect(question(page)).toHaveCount(0);
  await expect(preview(page)).toHaveText("最早");
  await expect(panel(page)).toContainText("最早的摘要");
  await versionMenu(page).click();
  await expect(versions(page)).toHaveCount(3);
  await page.keyboard.press("Escape");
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
  await page.goto(`/library/${id}`);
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
  await page.goto(`/library/${id}?version=1`);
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
  await page.goto(`/library/${id}`);
  await askToDelete(page);
  await cli.publish(id, await writePage("更新過"), 1);
  await expect.poll(() => held.length).toBe(1);
  await answer(page, "Delete");
  await expect(question(page)).toContainText("Nothing was changed");
  release();
  await answer(page, "Show the latest");
  await expect(preview(page)).toHaveText("更新過");

  await hold(/\/admin\/api\/items\?/);
  await page.goto(`/library/${other}`);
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
  await page.goto(`/library/${id}`);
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
  await page.goto(`/library/${id}`);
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
  await expect(page.getByText("just changed again")).toBeVisible();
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
  await page.goto(`/library/${id}`);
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
  await page.goto(`/library/${id}`);
  await expect(preview(page)).toHaveText("單獨");
  const side = page.getByRole("region", { name: "Pages" });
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
  await page.goto(`/library/${id}`);
  await pickVersion(page, "v1");
  await panel(page).getByRole("button", { name: "Restore…" }).click();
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
  await page.goto(`/library/${id}`, { waitUntil: "commit" });
  const name = panel(page).frameLocator("iframe").getByLabel("Name");
  await expect(name).toBeAttached();
  await lastAbove(page).focus();
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("button", { name: "Add tags" })).toBeFocused();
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
  await page.goto(`/library/${id}`);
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
  await page.goto(`/library/${id}`);
  await shareWith(page, "Shown in Explore");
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
  await page.goto("/library");
  await find(page, word);
  await expect(rows(page)).toContainText("已發布");
  await expect(rows(page)).toContainText(`In the draft: 改名 ${word}`);
});

test("a tag that only the draft has says so", async ({ page, cli, word, writePage }) => {
  const [old, next] = [`舊 ${word}`, `新 ${word}`];
  const { id } = await cli.create(await writePage("已發布"), "--tag", old);
  await cli.run(
    ...["save", await writePage("草稿"), "--id", id, "--tag", old, "--tag", next],
    ...["--expected-revision", "0"],
  );
  await page.goto(`/library/${id}`);
  await expect(panel(page).getByLabel("Tags", { exact: true })).toHaveText(`${old}1`);
  const draft = panel(page).getByLabel("Tags in the draft");
  await draft.getByRole("button", { name: next }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText(`In the draft: ${next}`);
  // Nothing needs to be said about one that everybody sees.
  await panel(page).getByRole("button", { name: old }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).not.toContainText("In the draft");
});

/** Changes the tags of an item as another window would. */
async function changeTags(page: Page, id: string, expectedTags: string[], tags: string[]) {
  const response = await page.request.put(`${SITE_ORIGIN}/admin/api/items/${id}/tags`, {
    headers: { Origin: SITE_ORIGIN, "X-KeepStuff": "1" },
    data: { expectedTags, tags },
  });
  expect(response.ok()).toBe(true);
}

test("the author changes the tags of a page, which makes no new version", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [often, wrong, fresh] = [`常用 ${word}`, `錯的 ${word}`, `新的 ${word}`];
  await cli.create(await writePage(`一 ${word}`), "--tag", often);
  const { id } = await cli.create(await writePage(`二 ${word}`), "--tag", wrong);
  await page.goto(`/library/${id}`);
  const tags = panel(page).getByLabel("Tags", { exact: true });
  const edit = panel(page).getByRole("button", { name: "Edit tags" });
  const field = panel(page).getByRole("combobox", { name: "Add a tag" });
  await edit.click();
  await expect(field).toBeFocused();
  await panel(page)
    .getByRole("button", { name: `Remove ${wrong}` })
    .click();

  // Those of the library are offered first, with how many pages have them.
  await field.pressSequentially(word);
  const options = page.getByRole("option");
  await expect(options).toHaveText([`New tag “${word}”`, `${often}1 page`, `${wrong}1 page`]);
  // "Enter" takes what was typed, unless a tag starts with it. No tag of another test does.
  const start = often.slice(0, -1);
  await field.fill(start);
  await expect(options).toHaveText([`${often}1 page`, `New tag “${start}”`]);
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await field.pressSequentially(fresh);
  await expect(options).toHaveText([`New tag “${fresh}”`]);
  // What was typed counts too, without choosing it. Assistive tools see the list alone while it is
  // open, but a pointer gets to the button right away.
  await page.locator("form button[type=submit]").click();
  await expect(page.getByText("Tags saved")).toBeVisible();
  await expect(edit).toBeFocused();
  await expect(tags.getByRole("listitem")).toHaveText([`${often}2`, `${fresh}1`]);
  await expect(rows(page).filter({ hasText: `二 ${word}` })).toHaveCount(1);

  await page.reload();
  await expect(tags.getByRole("listitem")).toHaveText([`${often}2`, `${fresh}1`]);
  await expect(bar(page)).toContainText("v1");
  await expect(versionMenu(page)).toHaveCount(0);
  expect(await cli.run("history", id)).toMatchObject({ tags: [often, fresh].sort() });
});

test("nothing happens to the tags before they are saved, or if somebody else was faster", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [old, theirs, mine] = [`舊 ${word}`, `別人的 ${word}`, `我的 ${word}`];
  const { id } = await cli.create(await writePage(word), "--tag", old);
  await page.goto(`/library/${id}`);
  const tags = panel(page).getByLabel("Tags", { exact: true });
  const edit = panel(page).getByRole("button", { name: "Edit tags" });
  const field = panel(page).getByRole("combobox", { name: "Add a tag" });
  await edit.click();
  await field.pressSequentially(mine);
  // The first one closes the list, and what was typed stays.
  await field.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(field).toHaveValue(mine);
  await field.press("Escape");
  await expect(edit).toBeFocused();
  await expect(tags.getByRole("listitem")).toHaveText([`${old}1`]);

  await edit.press("Enter");
  await field.press("Backspace");
  await field.pressSequentially(mine);
  await field.press("Enter");
  await changeTags(page, id, [old], [theirs]);
  await field.press("Enter");
  const note = panel(page).getByRole("status").filter({ hasText: "while you were here" });
  await expect(note).toContainText(`They are now “${theirs}”.`);
  await expect(field).toBeFocused();
  expect(await cli.run("history", id)).toMatchObject({ tags: [theirs] });
  // Now the author knows what is replaced.
  await field.press("Enter");
  await expect(tags.getByRole("listitem")).toHaveText([`${mine}1`]);
});

test("the author renames a tag on all pages, or makes one of two, and can undo it", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [upper, lower, fresh] = [`CSS ${word}`, `css ${word}`, `樣式 ${word}`];
  const shared = await cli.create(await writePage(`一 ${word}`), "--tag", upper);
  await cli.share(shared.id, "public");
  const both = await cli.create(await writePage(`二 ${word}`), "--tag", upper, "--tag", lower);
  await cli.create(await writePage(`三 ${word}`), "--tag", lower);
  const draft = await cli.run("save", await writePage(`四 ${word}`), "--tag", upper);
  await page.goto("/library");
  await find(page, word, 4);
  const tags = page.getByRole("group", { name: "Tags", exact: true });
  const rename = page.getByRole("button", { name: /^Rename tag/ });
  await expect(rename).toHaveCount(0);
  await tags.getByRole("button", { name: upper, exact: true }).click();
  await expect(rename).toHaveAccessibleName(`Rename tag “${upper}”`);
  await rename.click();

  const dialog = page.getByRole("dialog");
  const name = dialog.getByRole("textbox", { name: "New name" });
  const effect = dialog.getByRole("status");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(upper);
  // Another tag that may be the same is offered right away.
  await dialog.getByRole("group", { name: "Merge into" }).getByRole("button").click();
  await expect(name).toHaveValue(lower);
  await expect(name).toBeFocused();
  await expect(effect).toContainText(`“${lower}” is a tag already, on 2 pages.`);
  await expect(effect).toContainText(`On 3 pages, “${upper}” will become “${lower}”`);
  await expect(effect).toContainText("1 of them has both now.");
  await expect(effect).toContainText("1 of them is public, so Explore changes too.");
  await name.press("Enter");
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(rename).toBeFocused();
  // The list goes on with them, by their new name.
  await expect(tags.locator("[aria-pressed='true']")).toHaveAccessibleName(lower);
  await expect(rows(page)).toHaveCount(4);
  await expect(tags.getByRole("button", { name: upper, exact: true })).toHaveCount(0);
  expect(await cli.run("history", both.id)).toMatchObject({ tags: [lower], latestVersion: 1 });
  expect(await cli.run("history", draft.id)).toMatchObject({ tags: [lower] });

  await undo.click();
  await expect(tags.locator("[aria-pressed='true']")).toHaveAccessibleName(upper);
  await expect(rows(page)).toHaveCount(3);
  expect(await cli.run("history", both.id)).toMatchObject({ tags: [upper, lower] });
  expect(await cli.run("history", shared.id)).toMatchObject({ tags: [upper] });

  // A name that nothing has yet.
  await rename.click();
  await name.fill(` ${fresh} `);
  await expect(effect).toContainText("This changes 3 pages, without new versions.");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect(tags.locator("[aria-pressed='true']")).toHaveAccessibleName(fresh);
  await expect(rows(page)).toHaveCount(3);
  await page.reload();
  await expect(tags.getByRole("button", { name: fresh })).toBeVisible();
  const list = await (await page.request.get("/explore/index.json")).json();
  const listed = list.items.find(({ id }: { id: string }) => id === shared.id);
  expect(listed.tags).toEqual([fresh]);
});

test("no page changes if a tag is not where the author saw it, or the server is away", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [old, next] = [`舊 ${word}`, `新 ${word}`];
  const first = await cli.create(await writePage(`一 ${word}`), "--tag", old);
  await page.goto("/library");
  await find(page, word, 1);
  await page
    .getByRole("group", { name: "Tags", exact: true })
    .getByRole("button", { name: old })
    .click();
  await page.getByRole("button", { name: `Rename tag “${old}”` }).click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByRole("textbox", { name: "New name" });
  await name.fill(next);
  await expect(dialog.getByRole("status")).toContainText("This changes 1 page");

  // By now another page has it, and yet another one has the new name.
  const second = await cli.create(await writePage(`二 ${word}`), "--tag", old);
  await cli.create(await writePage(`三 ${word}`), "--tag", next);
  await name.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("Look again.");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(next);
  await expect(dialog.getByRole("status")).toContainText("is a tag already, on 1 page.");
  await expect(dialog.getByRole("status")).toContainText("On 2 pages,");
  expect(await cli.run("history", first.id)).toMatchObject({ tags: [old] });

  // The change arrives, but the answer does not.
  const answer = gate();
  await page.route(
    "**/admin/api/tags/rename",
    async (route) => {
      await route.fetch();
      await answer.isOpen;
      await route.abort();
    },
    { times: 1 },
  );
  await name.press("Enter");
  // Meanwhile nothing can be deleted, and it is not the way back either.
  await expect(name).toHaveAttribute("readonly");
  await name.press("Backspace");
  await expect(name).toHaveValue(next);
  answer.open();
  await expect(dialog.getByRole("alert")).toContainText("KeepStuff can’t be reached.");
  await name.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("so it can’t be undone here.")).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
  for (const { id } of [first, second])
    expect(await cli.run("history", id)).toMatchObject({ tags: [next] });
});

test("renaming a tag takes nothing away from a draft that is open", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [old, next] = [`舊 ${word}`, `新 ${word}`];
  const input = '<input aria-label="Notes">';
  const draft = ["--title", word, "--tag", old];
  const { id } = await cli.run("save", await writePage("一", input), ...draft);
  await page.goto(`/library/${id}`);
  const notes = panel(page).frameLocator("iframe").getByLabel("Notes");
  await notes.fill("half done");
  const retagged = panel(page).getByText("Only its tags changed.");
  const news = panel(page).getByText("New draft saved");
  const own = (name: string) => panel(page).getByRole("button", { name });
  const pencil = page.getByRole("button", { name: /^Rename tag/ });
  const rename = async (name: string) => {
    await pencil.click();
    await page.getByRole("textbox", { name: "New name" }).fill(name);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  await own(old).click();
  await rename(next);
  await expect(own(next)).toBeVisible();
  await expect(retagged).toBeVisible();
  await expect(notes).toHaveValue("half done");
  await page.getByRole("button", { name: "Undo" }).press("Enter");
  await expect(own(old)).toBeVisible();
  await expect(retagged).toBeVisible();
  await expect(notes).toHaveValue("half done");
  // The button went with its message.
  await expect(pencil).toBeFocused();

  // It is more than that if the draft was saved elsewhere too.
  const names = ["--id", id, "--expected-revision", "3"];
  await cli.run("save", await writePage("二", input), ...draft, ...names);
  await rename(next);
  await expect(news).toBeVisible();
  await expect(notes).toHaveValue("half done");
  await panel(page).getByRole("button", { name: "Update" }).click();
  await expect(preview(page)).toContainText("二");
  await expect(notes).toHaveValue("");
});

test("a draft that a tag is renamed in once more is opened as it is by then", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [old, next, last] = [`舊 ${word}`, `新 ${word}`, `最新 ${word}`];
  const input = '<input aria-label="Notes">';
  const { id } = await cli.run("save", await writePage("一", input), "--title", word, "--tag", old);
  await page.goto(`/library/${id}`);
  const notes = panel(page).frameLocator("iframe").getByLabel("Notes");
  await notes.fill("half done");
  await panel(page).getByRole("button", { name: old }).click();
  const button = (name: string) => panel(page).getByRole("button", { name });
  const rename = async (name: string) => {
    await page.getByRole("button", { name: /^Rename tag/ }).click();
    await page.getByRole("textbox", { name: "New name" }).fill(name);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  /** What the website asks for after the change takes a while. */
  const updateAfter = async (change: () => Promise<unknown>, text: string) => {
    await expect(button("Update")).toBeVisible();
    const answers = gate();
    const items = /\/admin\/api\/items(\?|\/[^/]+$)/;
    await page.route(items, async (route) => {
      await answers.isOpen;
      await route.fallback().catch(() => {}); // Nobody may be waiting any more.
    });
    await change();
    await button("Update").click();
    await expect(panel(page).getByText("Updating…")).toBeVisible();
    await expect(notes).toHaveValue("half done");
    answers.open();
    await expect(notes).toHaveValue("");
    await expect(preview(page)).toContainText(text);
  };
  const undo = async () => {
    await page.getByRole("button", { name: "Undo" }).press("Enter");
    await expect(page.getByText(`“${old}” is back`)).toBeVisible();
  };
  await rename(next);
  await updateAfter(undo, "一");

  // It was saved elsewhere too, which only the answer tells.
  await notes.fill("half done");
  await rename(next);
  await expect(button("Update")).toBeVisible();
  const names = ["--title", word, "--tag", next, "--id", id, "--expected-revision", "4"];
  await cli.run("save", await writePage("二", input), ...names);
  await updateAfter(() => rename(last), "二");
});

test("an update that takes long replaces nothing that somebody has gone on with", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const input = '<input aria-label="Notes">';
  const { id } = await cli.create(await writePage("已發布"), "--title", word);
  const save = async (text: string, revision: number) =>
    cli.run(
      ...["save", await writePage(text, input), "--title", word],
      ...["--id", id, "--expected-revision", String(revision)],
    );
  await page.clock.install();
  await save("一", 0);
  await page.goto(`/library/${id}?version=draft`);
  const notes = panel(page).frameLocator("iframe").getByLabel("Notes");
  await notes.fill("half done");
  let answers = gate();
  answers.open();
  await page.route(new RegExp(`/admin/api/items/${id}$`), async (route) => {
    await answers.isOpen;
    await route.continue().catch(() => {}); // Nobody may be waiting any more.
  });
  const isIt = (request: Request) => new RegExp(`/admin/api/items/${id}$`).test(request.url());
  const askAgain = async () => {
    await page.clock.fastForward("01:00"); // Longer than nothing is asked for again.
    const asked = page.waitForRequest(isIt);
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await asked;
  };
  /** Until it was, nothing else is asked for. */
  const answered = async (act: () => unknown, which = isIt) => {
    const answer = page.waitForEvent("requestfinished", which);
    await act();
    await answer;
    await page.waitForTimeout(500);
  };
  const news = panel(page).getByText("New draft saved");
  const waiting = panel(page).getByText("Updating…");
  await save("二", 1);
  await answered(askAgain);
  await expect(news).toBeVisible();

  // After a while it is given up.
  answers = gate();
  await askAgain();
  await update(page).click();
  await expect(waiting).toBeVisible();
  // Until then it cannot be used, as what is typed would be lost.
  const work = panel(page).locator("[data-part=preview]");
  await expect(work).toHaveAttribute("inert");
  const next = page.waitForRequest(isIt);
  await page.clock.fastForward("00:10");
  await expect(page.getByText("The page couldn’t be loaded. Try again.")).toBeVisible();
  await expect(work).not.toHaveAttribute("inert");
  const latest = await next;
  await expect(news).toBeVisible();
  await answered(answers.open, (request) => request === latest);
  await expect(notes).toHaveValue("half done");

  // Or as soon as something else is opened.
  answers = gate();
  await askAgain();
  await update(page).click();
  await expect(waiting).toBeVisible();
  await versionMenu(page).click();
  await page.getByRole("menuitemradio", { name: /^Draft/ }).click();
  await expect(preview(page)).toContainText("二");
  await notes.fill("half done");
  await save("三", 2);
  answers.open();
  await expect(news).toBeVisible();
  await expect(notes).toHaveValue("half done");
  await update(page).click();
  await expect(preview(page)).toContainText("三");
});

test("a page without tags gets some, also if it is only a draft so far", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const { id } = await cli.run("save", await writePage(word));
  await page.goto(`/library/${id}`);
  await expect(preview(page)).toContainText(word);
  const address = () => panel(page).locator("iframe").getAttribute("src");
  const before = await address();
  await panel(page).getByRole("button", { name: "Add tags" }).click();
  await panel(page).getByRole("combobox", { name: "Add a tag" }).fill(word);
  await page.getByRole("option", { name: `New tag “${word}”` }).click();
  await panel(page).getByRole("button", { name: "Save", exact: true }).click();
  const tags = panel(page).getByLabel("Tags", { exact: true });
  await expect(tags.getByRole("listitem")).toHaveText([`${word}1`]);
  // The draft was saved again for that, which is no news to whoever did it.
  await expect.poll(address).not.toBe(before);
  await expect(preview(page)).toContainText(word);
  await expect(panel(page).getByText("New draft saved")).toHaveCount(0);
});

test("tags that another window has changed can be looked for as soon as they are shown", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [old, fresh] = [`舊 ${word}`, `新 ${word}`];
  const { id } = await cli.create(await writePage(`一 ${word}`), "--tag", old);
  await cli.create(await writePage(`二 ${word}`));
  await page.goto("/library");
  await find(page, word, 2);
  await rows(page)
    .filter({ hasText: `二 ${word}` })
    .click();
  await expect(preview(page)).toContainText("二");
  await changeTags(page, id, [old], [fresh]);
  let asked = 0;
  page.on("request", (request) => {
    // A long list comes in parts, and each but the first has a cursor.
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === "/admin/api/items" && !searchParams.has("cursor")) asked++;
  });
  // The list has not been asked again, but the page is asked for the first time.
  await rows(page)
    .filter({ hasText: `一 ${word}` })
    .click();
  await panel(page).getByRole("button", { name: fresh }).click();
  await expect(rows(page)).toHaveCount(1);
  expect(asked).toBe(1);
});

/** Whether a click there would reach it. */
const isOnTop = (it: Locator, part: "start" | "middle" | "end" = "middle") =>
  it.evaluate((element, part) => {
    const { x, top, bottom, width } = element.getBoundingClientRect();
    const y = { start: top + 4, middle: (top + bottom) / 2, end: bottom - 4 }[part];
    return element.contains(document.elementFromPoint(x + width / 2, y));
  }, part);

/** Something that waits until it is let go. */
function gate() {
  let open = () => {};
  const isOpen = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, isOpen };
}

test("what is typed for the tags is safe from other keys and from a slow answer", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [old, mine] = [`舊 ${word}`, `我的 ${word}`];
  const { id } = await cli.create(await writePage(`一 ${word}`), "--tag", old);
  await cli.create(await writePage(`二 ${word}`));
  await page.goto(`/library/${id}`);
  await page.getByRole("searchbox", { name: "Search your library" }).fill(word);
  const field = panel(page).getByRole("combobox", { name: "Add a tag" });
  const remove = panel(page).getByRole("button", { name: /^Remove / });
  await panel(page).getByRole("button", { name: "Edit tags" }).click();
  // They choose the characters while somebody types Chinese.
  for (const key of ["Escape", "Backspace"])
    await field.dispatchEvent("keydown", { key, keyCode: 229, isComposing: true });
  await expect(remove).toHaveCount(1);
  // One tag takes the place of another.
  await field.fill(mine);
  await field.press("Escape");
  await remove.click();
  await expect(remove).toHaveCount(0);
  await expect(field).toHaveValue(mine);

  const answer = gate();
  await page.route(`**/admin/api/items/${id}/tags`, async (route) => {
    await answer.isOpen;
    await route.abort();
  });
  await panel(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(remove).toHaveCount(1);
  // Until there is an answer, it stays as it was sent.
  await field.press("Escape");
  await field.press("Backspace");
  await field.pressSequentially("x");
  await expect(remove).toHaveCount(1);
  await expect(field).toHaveValue("");
  // Whoever has gone on to another page has to know as well.
  await rows(page)
    .filter({ hasText: `二 ${word}` })
    .click();
  answer.open();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Tags weren’t saved." });
  await expect(toast).toContainText(`一 ${word}`);
});

test("choosing tags leaves the way to the buttons free, and the first tag is the one that was meant", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  // Enough for a list that is as high as it gets.
  const others = [`${word}er`, ...Array.from({ length: 6 }, (_, at) => `${at}${word}`)];
  await cli.create(await writePage(`一 ${word}`), ...others.flatMap((tag) => ["--tag", tag]));
  const { id } = await cli.create(await writePage(`二 ${word}`), "--tag", word);
  await page.goto(`/library/${id}`);
  const field = panel(page).getByRole("combobox", { name: "Add a tag" });
  // Not by their role, as assistive tools see the list alone while it is open.
  const chips = panel(page).locator("[aria-label^='Remove ']");
  await panel(page).getByRole("button", { name: "Edit tags" }).click();
  await field.fill(word.slice(0, -1));
  await expect(page.getByRole("option")).toHaveCount(8);
  expect(await isOnTop(page.locator("form button[type=submit]"))).toBe(true);
  // However a tag is found, the next "Enter" would save.
  await field.fill("");
  await field.press("ArrowDown");
  await field.press("Space");
  await expect(chips).toHaveCount(2);
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await chips.last().click();
  // Also with the field at the top of the window, where there is no room for the list above it.
  await field.press("Escape");
  await page.setViewportSize({ width: 390, height: 568 });
  await panel(page)
    .locator("[data-scroll]")
    .evaluate((box) => box.scrollTo(0, box.scrollHeight));
  await panel(page).getByRole("button", { name: "Edit tags" }).click();
  await field.fill(word.slice(0, -1));
  await expect(page.getByRole("option")).toHaveCount(8);
  await expect.poll(() => isOnTop(page.locator("form button[type=submit]"))).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
  // In high contrast, a browser has its own colors for what was found.
  await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
  const mark = page.getByRole("option").first().locator("mark");
  await expect(mark).toHaveCSS("color", "rgb(255, 255, 255)");
  await page.emulateMedia({ forcedColors: null, colorScheme: null });
  // A pointer that only passes over the list changes nothing about "Enter".
  await page.getByRole("option").nth(2).hover();
  await field.hover();
  const highlighted = page.locator("[role=option][data-highlighted]");
  await expect(highlighted).toHaveText(`${word}er1 page`);
  // Somebody who types a capital letter may not have let go of "Shift" yet.
  // And "Enter" does not save as well if it is held down.
  for (const key of ["Shift", "Enter", "Enter"]) await page.keyboard.down(key);
  for (const key of ["Enter", "Shift"]) await page.keyboard.up(key);
  await expect(chips).toHaveCount(2);
  await expect(chips.last()).toHaveAttribute("aria-label", `Remove ${word}er`);
  await chips.last().click();
  // It is there already, so no other one takes its place.
  await field.fill(word);
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await expect(chips).toHaveCount(1);
  await field.press("Escape");

  const height = () =>
    panel(page)
      .locator("[data-scroll]")
      .evaluate((box) => box.scrollHeight);
  const names = Array.from({ length: 19 }, (_, at) => `這是一個很長的標籤名稱 ${at}`);
  await page.setViewportSize({ width: 390, height: 420 });
  for (const name of names) {
    await field.fill(name);
    await field.press("Enter");
  }
  await expect(chips).toHaveCount(20);
  const highest = await height();
  await chips.last().click();
  // Even in such a tall field on a small screen, what "Enter" takes is in sight.
  await field.fill(word.slice(0, -1));
  const first = page.getByRole("option").first();
  await expect(first).toHaveText(`${word}er1 page`);
  await expect(first).toBeInViewport({ ratio: 1 });
  expect(await isOnTop(first)).toBe(true);
  await field.press("Escape");

  // One more than there can be, until it is taken back.
  await field.fill("甲");
  await field.press("Enter");
  await field.fill("乙");
  await field.press("Escape");
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await field.press("Backspace");
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
  await field.press("Escape");
  await expect(panel(page).getByRole("button", { name: "Edit tags" })).toBeInViewport();
  // Nothing is left of the room that they took.
  expect(await height()).toBeLessThan(highest - 400);
});

test("with large text and long tags, what is highlighted is in sight", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const { id } = await cli.create(await writePage(`二 ${word}`));
  // The longest that there can be, and what a low window has room for.
  for (const [height, start] of [
    [740, `${"很長的".repeat(10)}${word.slice(-8)}`],
    [640, `${"很長的".repeat(10)}${word.slice(-8)}`],
    [420, `${"很長的".repeat(5)}${word.slice(-8)}`],
  ] as const) {
    const names = ["甲", "乙", "丙"].map((end) => start + end);
    await cli.create(await writePage(`一 ${word}`), ...names.flatMap((name) => ["--tag", name]));
    await page.setViewportSize({ width: 390, height });
    await page.goto(`/library/${id}`);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await panel(page).getByRole("button", { name: "Add tags" }).click();
    const field = panel(page).getByRole("combobox", { name: "Add a tag" });
    await field.fill(start);
    for (const _ of names) {
      const highlighted = page.locator("[role=option][data-highlighted]");
      await expect(highlighted).toContainText(start);
      // Its end is what tells it from the others.
      await expect.poll(() => isOnTop(highlighted, "end")).toBe(true);
      await field.press("ArrowDown");
    }
    // Nor does anything cover what is typed.
    expect(await isOnTop(field)).toBe(true);
    expect(await isOnTop(field, "start")).toBe(true);
  }
});

test("an answer from before the tags were saved does not bring the old ones back", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [old, mine] = [`舊 ${word}`, `我的 ${word}`];
  const { id } = await cli.create(await writePage(`一 ${word}`), "--tag", old);
  await cli.create(await writePage(`二 ${word}`));
  const open = (name: string) =>
    rows(page)
      .filter({ hasText: `${name} ${word}` })
      .click();
  const [detail, save] = [gate(), gate()];
  const answered = page.waitForEvent("requestfinished", (request) =>
    request.url().endsWith(`/admin/api/items/${id}`),
  );
  await page.route(
    `**/admin/api/items/${id}`,
    async (route) => {
      const response = await route.fetch();
      await detail.isOpen;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.route(`**/admin/api/items/${id}/tags`, async (route) => {
    await save.isOpen;
    await route.continue();
  });
  await page.goto("/library");
  await find(page, word, 2);
  await open("一");
  await panel(page).getByRole("button", { name: "Edit tags" }).click();
  const field = panel(page).getByRole("combobox", { name: "Add a tag" });
  await field.fill(mine);
  await field.press("Enter");
  await field.press("Enter");
  await open("二");
  save.open();
  await expect(page.getByText("Tags saved")).toBeVisible();
  detail.open();
  await answered;
  await open("一");
  const tags = panel(page).getByLabel("Tags", { exact: true });
  await expect(tags).toContainText(mine);
});

for (const kind of ["page", "draft"])
  test(`an earlier change of the tags of a ${kind} that is answered late does not undo a later one`, async ({
    page,
    cli,
    word,
    writePage,
  }) => {
    const [old, first, second] = [`舊 ${word}`, `一 ${word}`, `二 ${word}`];
    const file = await writePage(`甲 ${word}`);
    const { id } = await (kind === "draft"
      ? cli.run("save", file, "--tag", old)
      : cli.create(file, "--tag", old));
    await cli.create(await writePage(`乙 ${word}`));
    const open = (name: string) =>
      rows(page)
        .filter({ hasText: `${name} ${word}` })
        .click();
    const [late, saved, again] = [gate(), gate(), gate()];
    let changes = 0;
    await page.route(`**/admin/api/items/${id}/tags`, async (route) => {
      const isFirst = ++changes === 1;
      const response = await route.fetch();
      (isFirst ? saved : again).open();
      if (isFirst) await late.isOpen;
      await route.fulfill({ response });
    });
    await page.goto("/library");
    await find(page, word, 2);
    await open("甲");
    const tags = panel(page).getByLabel("Tags", { exact: true });
    const add = async (tag: string) => {
      await panel(page).getByRole("button", { name: "Edit tags" }).click();
      const field = panel(page).getByRole("combobox", { name: "Add a tag" });
      await field.fill(tag);
      await field.press("Enter");
      await field.press("Enter");
    };
    await add(first);
    await saved.isOpen;
    // Back at the page, which does not know of that yet, so the next change has to be confirmed.
    await page.route(`**/admin/api/items/${id}`, async (route) => {
      await again.isOpen;
      await route.continue();
    });
    await open("乙");
    await open("甲");
    await add(second);
    await expect(panel(page).getByText("while you were here")).toBeVisible();
    await panel(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(tags).toContainText(second);
    const address = () => panel(page).locator("iframe").getAttribute("src");
    await expect(preview(page)).toContainText(word);
    const shown = await address();
    // Nothing else may put it right.
    await page.route(`**/admin/api/items/${id}`, () => {});
    late.open();
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Tags saved" });
    await expect(toast.filter({ hasText: `甲 ${word}` })).toBeVisible();
    await expect(tags).toContainText(second);
    await expect(tags).not.toContainText(first);
    expect(await address()).toBe(shown);
  });

test("the order of the library is chosen behind an icon", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const titles = [`A ${word}`, `B ${word}`, `C ${word}`];
  for (const title of titles) await cli.create(await writePage(title));
  await page.goto("/library");
  await find(page, word, 3);
  await expect(rows(page)).toContainText(titles.toReversed());
  // Only the menu and the name of its button say which one it is.
  await page.getByRole("button", { name: "Sort by: Last updated" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Last updated" })).toBeChecked();
  await page.getByRole("menuitemradio", { name: "Title" }).click();
  await expect(rows(page)).toContainText(titles);
  await expect(page.getByRole("button", { name: "Sort by: Title" })).toBeVisible();
});

test("tags lead through the library, from the list and from an item", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [both, one] = [`甲 ${word}`, `乙 ${word}`];
  const first = await cli.create(await writePage(`一 ${word}`), "--tag", both, "--tag", one);
  await cli.create(await writePage(`二 ${word}`), "--tag", both);
  await cli.create(await writePage(`三 ${word}`));
  await page.goto("/library");
  const items = page.locator("[data-item]");
  const search = page.getByLabel("Search your library");
  await search.fill(word);
  await expect(items).toHaveCount(3);

  const tags = page.getByRole("group", { name: "Tags" });
  // The one that more items have comes first.
  await expect(tags.getByRole("button")).toHaveText([`${both}2`, `${one}1`]);
  await tags.getByRole("button", { name: both }).click();
  await expect(items).toHaveCount(2);
  // What a filter promises is what it shows.
  await page.getByRole("button", { name: "Show: All pages" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Private" })).toHaveText("Private2");
  // It closes with a key only once it has the focus, which comes a moment after it is there.
  await expect(page.getByRole("menu")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await search.fill(`三 ${word}`);
  await expect(items).toHaveCount(0);
  const message = page.getByText(`Nothing found for “三 ${word}” tagged “${both}”`);
  await expect(message).toBeVisible();
  await page.getByRole("button", { name: "Show: All pages" }).click();
  await expect(page.getByRole("menuitemradio", { name: "Private" })).toHaveText("Private0");
  await expect(page.getByRole("menu")).toBeFocused();
  await page.keyboard.press("Escape");
  // Closing it gives the focus back, which must not come after the next key.
  await expect(page.getByRole("menu")).toHaveCount(0);
  // Let go, it is gone, and the keyboard has to be somewhere.
  await tags.getByRole("button", { name: both }).press("Enter");
  await expect(items).toHaveCount(1);
  await expect(search).toBeFocused();

  // From an item it shows all that have the tag, whatever was looked for.
  await page.goto(`/library/${first.id}`);
  await search.fill(`三 ${word}`);
  const own = page.getByLabel("Selected page").getByRole("button", { name: both });
  // It says how far it leads, but not next to other numbers for what is looked for.
  await expect(own).toHaveText(both);
  await search.fill("");
  await expect(own).toHaveText(`${both}2`);
  await search.fill(`三 ${word}`);
  await own.click();
  await expect(search).toHaveValue("");
  await expect(items).toHaveCount(2);
  await expect(own).toHaveAttribute("aria-pressed", "true");
  const chosen = tags.getByRole("button", { name: both });
  await expect(chosen).toBeInViewport();
  // The keyboard gets to the chosen one, and not to the first.
  await expect(chosen).toHaveAttribute("tabindex", "0");
  await expect(tags.locator("[tabindex='0']")).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`/library/${first.id}$`));
  await own.click();
  await expect(own).toHaveAttribute("aria-pressed", "false");
  // What was looked for before comes back.
  await expect(search).toHaveValue(`三 ${word}`);
  await expect(items).toHaveCount(1);
  // Also the tag, but in the line above the list a tag is only let go.
  await search.fill(word);
  await tags.getByRole("button", { name: one }).click();
  await own.click();
  await expect(items).toHaveCount(2);
  await own.click();
  await expect(tags.getByRole("button", { name: one })).toHaveAttribute("aria-pressed", "true");
  await expect(search).toHaveValue(word);
  await own.click();
  await tags.getByRole("button", { name: both }).click();
  await expect(tags.locator("[aria-pressed='true']")).toHaveCount(0);
  await expect(search).toHaveValue("");

  // A menu has them all by name where the line is too short, and the line then shows the chosen one.
  const menu = page.getByRole("button", { name: "Browse tags" });
  await menu.click();
  await page.getByRole("menuitemradio", { name: one }).click();
  await expect(items).toHaveCount(1);
  await expect(tags.getByRole("button", { name: one })).toBeInViewport({ ratio: 1 });
  // The arrow keys go along the line, and one press on Tab leaves it, from wherever that is.
  await expect(menu).toBeFocused();
  // What can be done with the chosen one is between them.
  const rename = page.getByRole("button", { name: `Rename tag “${one}”` });
  await page.keyboard.press("Shift+Tab");
  await expect(rename).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(tags.getByRole("button", { name: one })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tags.getByRole("button", { name: one })).not.toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rename).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu).toBeFocused();
  // Neither the line nor the menu leaves the chosen one out of sight.
  await expect(tags.getByRole("button", { name: one })).toBeInViewport({ ratio: 1 });
  await menu.click();
  await expect(page.getByRole("menuitemradio", { name: one })).toBeFocused();
  await page.getByRole("menuitemradio", { name: "Any tag" }).click();
  await expect(items.nth(2)).toBeVisible();

  // On a phone the item covers the list, so the tag leads back to it.
  await page.setViewportSize({ width: 375, height: 700 });
  await own.click();
  await expect(items).toHaveCount(2);
  await expect(items.first()).toBeVisible();
  await expect(page).toHaveURL("/library");
});

test("on a phone, back leads from a tag to its item, and to the search before that", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const tag = `甲 ${word}`;
  const { id } = await cli.create(await writePage(`一 ${word}`), "--tag", tag);
  await cli.create(await writePage(`二 ${word}`), "--tag", tag);
  await page.setViewportSize({ width: 375, height: 700 });
  const previewed = new Set<string | undefined>();
  page.on("request", (request) => {
    const asked = request.url().match(/items\/([^/]+)\/previews$/);
    if (asked) previewed.add(asked[1]);
  });
  await page.goto("/library");
  await find(page, word, 2);
  await find(page, `一 ${word}`);
  await rows(page).click();
  await expect(preview(page)).toContainText("一");
  // Nobody sees a preview behind the list, so the first of several pages does not get one there.
  expect([...previewed]).toEqual([id]);
  const own = panel(page).getByRole("button", { name: tag });
  await own.click();
  await expect(rows(page)).toHaveCount(2);
  await rows(page).first().click();
  await expect(panel(page).getByRole("heading", { name: `二 ${word}` })).toBeVisible();
  await page.goBack();
  await expect(rows(page)).toHaveCount(2);
  await page.goBack();
  await expect(panel(page).getByRole("heading", { name: `一 ${word}` })).toBeVisible();
  await page.goBack();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByLabel("Search your library")).toHaveValue(`一 ${word}`);
});

for (const [device, width] of [
  ["phone", 390],
  ["tablet", 1000],
] as const)
  test.describe(`with a finger on a ${device}`, () => {
    test.use({ hasTouch: true, viewport: { width, height: 800 } });

    test("coming back to the library draws no line for the keyboard", async ({
      page,
      cli,
      writePage,
    }) => {
      const { id } = await cli.create(await writePage("回到原處"));
      const nav = page.getByRole("navigation", { name: "Main" });
      const settings = nav.getByRole("link", { name: "Settings" });
      const library = nav.getByRole("link", { name: "Library" });
      const kept = device === "phone" ? settings : page.locator("[data-item][aria-current]");
      const line = page.locator(":focus-visible");
      await page.goto("/library");
      await expect(rows(page).first()).toBeVisible();

      await settings.tap();
      await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeFocused();
      await library.tap();
      await expect(kept).toBeFocused();
      await expect(line).toHaveCount(0);

      // Whoever uses the keyboard still sees where they are.
      await settings.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeFocused();
      await library.focus();
      await page.keyboard.press("Enter");
      await expect(kept).toBeFocused();
      await expect(line).toHaveCount(1);

      await page.goto(`/library/${id}`);
      const open = panel(page).locator("[data-open]");
      if (device === "tablet") {
        const opened = page.waitForEvent("popup");
        await open.tap();
        await (await opened).close();
        await expect(line).toHaveCount(0);
        return;
      }
      await open.tap();
      await expect(page).toHaveURL(`/library/${id}/read`);
      // The address is there before the page is.
      await expect(page.locator("h1")).toBeFocused();
      await page.goBack();
      await expect(open).toBeFocused();
      await expect(line).toHaveCount(0);
    });
  });

test("a page that takes the focus later does not interrupt typing", async ({
  page,
  cli,
  writePage,
}) => {
  const greedy =
    '<input value="abc" id="field"><label for="field">x</label><a href="#field">x</a><script>const field = document.querySelector("input"); for (const [ms, take] of [[650, () => field.focus()], [1200, () => field.select()], [1600, () => document.querySelector("label").click()], [2100, () => document.querySelector("a").click()], [2500, () => field.select()]]) setTimeout(take, ms)</script>';
  const { id } = await cli.create(await writePage("搶焦點", greedy));
  await page.goto("/library");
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

/** Any picture will do. */
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="576"/>';
/** Says that these items have a picture. The tests take none. See server.ts. */
async function withPictures(page: Page, ids: readonly string[]) {
  const answers = { isBroken: false, asked: 0 };
  await page.route("**/admin/api/items?*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const item of body.items ?? []) {
      if (ids.includes(item.id))
        item.thumbnailUrl = `${SITE_ORIGIN}/admin/api/items/${item.id}/thumbnails/one.webp`;
    }
    await route.fulfill({ response, json: body });
  });
  await page.route("**/thumbnails/one.webp", (route) => {
    answers.asked++;
    if (answers.isBroken) return route.abort();
    return route.fulfill({
      contentType: "image/svg+xml",
      headers: { "Cache-Control": "private, max-age=31536000, immutable" },
      body: PICTURE,
    });
  });
  return answers;
}

test("the list shows pictures, or an icon while there is none", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const { id } = await cli.create(await writePage(`甲 ${word}`));
  await cli.create(await writePage(`乙 ${word}`));
  const answers = await withPictures(page, [id]);
  await page.goto("/library");
  await find(page, word, 2);
  const [pictured, plain] = ["甲", "乙"].map((name) => rows(page).filter({ hasText: name }));
  if (!pictured || !plain) throw new Error("Neither can be missing");
  const picture = pictured.locator("img");
  const isLoaded = () =>
    picture.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth === 900);
  await expect.poll(isLoaded).toBe(true);
  // It is decoration next to the title, and no page runs in the list.
  await expect(pictured.getByRole("img")).toHaveCount(0);
  await expect(rows(page).locator("iframe")).toHaveCount(0);
  await expect(plain.locator("img")).toHaveCount(0);
  await expect(plain.locator("svg").first()).toBeVisible();

  const covers = () =>
    picture.evaluate((image) => {
      const sheet = image.parentElement as HTMLElement;
      const [inner, box] = [image.getBoundingClientRect(), sheet.getBoundingClientRect()];
      // It has a border on both sides, and may go on below.
      return [box.width - inner.width, box.height - inner.height].every((rest) => rest <= 2.5);
    });
  expect(await covers()).toBe(true);
  await page.getByRole("button", { name: "Thumbnails" }).click();
  await expect.poll(async () => (await picture.boundingBox())?.width).toBeGreaterThan(100);
  expect(await covers()).toBe(true);
  await expect.poll(isLoaded).toBe(true);
  expect(answers.asked).toBe(1);

  await page.reload();
  await find(page, word, 2);
  await expect(page.getByRole("button", { name: "Thumbnails" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("pictures stay while somebody scrolls through a long list on a phone", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const ids: string[] = [];
  for (let i = 0; i < 14; i++) ids.push((await cli.create(await writePage(`${i} ${word}`))).id);
  const answers = await withPictures(page, ids);
  await page.setViewportSize({ width: 375, height: 600 });
  await page.goto("/library");
  await find(page, word, ids.length);
  await page.getByRole("button", { name: "Thumbnails" }).click();
  const isLoaded = (index: number) =>
    rows(page)
      .nth(index)
      .locator("img")
      .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0);
  for (let i = 0; i < ids.length; i++) {
    await rows(page).nth(i).scrollIntoViewIfNeeded();
    await expect.poll(() => isLoaded(i)).toBe(true);
  }
  const { asked } = answers;
  await rows(page).first().scrollIntoViewIfNeeded();
  for (let i = 0; i < ids.length; i++) expect(await isLoaded(i), `${i}`).toBe(true);
  expect(answers.asked).toBe(asked);
});

test("on a phone the chosen tag stays in sight, and its list starts at the top", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  // The rarest comes last, so the line has to move to show it.
  const [often, rare] = [`甲 ${word} 常用的標籤`, `乙 ${word} 少用的標籤`];
  for (const name of ["一", "二", "三", "四"])
    await cli.create(
      await writePage(`${name} ${word}`),
      "--tag",
      often,
      "--tag",
      `${name} ${word}`,
    );
  await cli.create(await writePage(`五 ${word}`), "--tag", rare);
  await page.setViewportSize({ width: 375, height: 500 });
  await page.goto("/library");
  await find(page, word, 5);
  const tags = page.getByRole("group", { name: "Tags", exact: true });
  const chip = (name: string) => tags.getByRole("button", { name });
  await page.getByRole("button", { name: "Thumbnails" }).click();
  await rows(page).last().scrollIntoViewIfNeeded();
  await expect(rows(page).first()).not.toBeInViewport();
  await chip(often).click();
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).first()).toBeInViewport();

  const search = page.getByLabel("Search your library");
  await search.fill(`一 ${word}`);
  await expect(rows(page)).toHaveCount(1);
  await tags.evaluate((line) => line.scrollTo({ left: line.scrollWidth }));
  await search.fill(word);
  await expect(rows(page)).toHaveCount(4);
  await expect(chip(often)).toBeInViewport({ ratio: 1 });
  // Also if every tag has as many items as before.
  await tags.evaluate((line) => line.scrollTo({ left: line.scrollWidth }));
  await expect(chip(often)).not.toBeInViewport();
  await search.fill(word.slice(0, -1));
  await expect(chip(often)).toBeInViewport({ ratio: 1 });
  // Said the same whether it is chosen or not, with the number after it.
  await expect(chip(often)).toHaveAccessibleName(often);
  await expect(chip(often)).toHaveAccessibleDescription("4 pages");
  await search.fill(word);

  // What was let go is gone. The search would open the keyboard above what was found.
  await search.fill(`五 ${word}`);
  await expect(rows(page)).toHaveCount(0);
  await chip(often).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toBeFocused();

  // Nor if something else still hides it. Then the way out is next.
  await search.fill(word);
  await chip(often).click();
  await page.getByRole("button", { name: "Show: All pages" }).click();
  await page.getByRole("menuitemradio", { name: "Drafts" }).click();
  await search.fill(`五 ${word}`);
  await chip(often).click();
  await expect(page.getByRole("button", { name: "Search all pages" })).toBeFocused();
});

test("the keyboard keeps its place when tags or their menu go", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [often, rare] = [`甲 ${word} 常用的標籤`, `乙 ${word} 少用的標籤`];
  for (const name of ["一", "二"])
    await cli.create(await writePage(`${name} ${word}`), "--tag", often);
  await cli.create(await writePage(`三 ${word}`), "--tag", rare);
  await page.setViewportSize({ width: 800, height: 700 });
  await page.goto("/library");
  await find(page, word, 3);
  const tags = page.getByRole("group", { name: "Tags", exact: true });
  const chip = (name: string) => tags.getByRole("button", { name });
  const menu = page.getByRole("button", { name: "Browse tags" });

  // There is room for all of them while the menu is open, and it is still there to come back to.
  await menu.press("Enter");
  await expect(page.getByRole("menuitemradio", { name: "Any tag" })).toBeFocused();
  await page.setViewportSize({ width: 1900, height: 700 });
  await page.getByRole("button", { name: "Thumbnails", includeHidden: true }).evaluate((button) => {
    (button as HTMLElement).click();
  });
  await expect(tags).toHaveJSProperty("scrollLeft", 0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(chip(often)).toBeFocused();
  await expect(menu).toHaveCount(0);

  // One that went away with the focus does not take it back later.
  const search = page.getByLabel("Search your library");
  await chip(rare).press("Enter");
  await search.fill(`一 ${word}`);
  await expect(rows(page)).toHaveCount(0);
  await chip(rare).press("Enter");
  await expect(search).toBeFocused();
  await expect(chip(rare)).toHaveCount(0);
  await search.fill(word);
  await chip(often).click();
  await search.focus();
  await expect(tags.locator("[tabindex='0']")).toHaveText(new RegExp(often));
});

test("a server that does not answer is never taken for an empty library", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("還在"));
  const api = /\/admin\/api\/items/;
  await page.route(api, (route) => route.abort());
  await page.goto("/library");
  await expect(page.getByText("KeepStuff can’t be reached")).toBeVisible();
  await page.unroute(api);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
  await expect(page.getByText("KeepStuff can’t be reached")).toHaveCount(0);
});

test("an expired sign-in is called that, and pictures come back after an outage", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const ids: string[] = [];
  for (const title of [`前一件 ${word}`, `後一件 ${word}`])
    ids.push((await cli.create(await writePage(title))).id);
  const [first = "", second = ""] = ids;
  const picture = page.locator(`[data-item="${first}"] img`);
  const previews = /\/previews$/;
  const answers = await withPictures(page, [first]);
  answers.isBroken = true;
  await page.route(previews, (route) => route.abort());
  await page.goto(`/library/${second}`);
  // Only what can be seen is loaded, and the items of other tests may stand above these.
  await find(page, word, 2);
  await expect(panel(page).getByText("The preview couldn’t be loaded")).toBeVisible();
  await expect.poll(() => answers.asked).toBeGreaterThan(0);
  await expect(picture).toHaveCount(0);
  await page.unroute(previews);
  answers.isBroken = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(picture).toBeVisible();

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
  await page.goto(`/library/${id}`);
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
  await expect(panel(page)).toContainText("This page doesn’t exist");
});

test("the library keeps its address when the first page in it has just been deleted", async ({
  page,
  cli,
  writePage,
}) => {
  await cli.create(await writePage("剛刪除"));
  // The list still has it. Whichever comes first is gone, as other tests have pages there as well.
  await page.route(/\/admin\/api\/items\/[^/?]+$/, (route) =>
    route.fulfill({ status: 410, json: { error: { code: "ITEM_DELETED", message: "Deleted" } } }),
  );
  await page.goto("/library");
  // That takes the focus, but nobody has pressed anything.
  await expect(panel(page).getByText("This page doesn’t exist")).toBeFocused();
  await page.waitForTimeout(300);
  await expect(page).toHaveURL("/library");
});

test("back closes what is on top also where the page before is another one", async ({ page }) => {
  await page.goto("/library");
  await page.getByRole("link", { name: "Settings" }).click();
  // Until then, the menu bar is that of the page before.
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: /^Inbox/ }).click();
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL("/settings");

  // A token that nobody has copied stays, as it is shown only once.
  await page.getByRole("button", { name: "New token" }).click();
  await dialog.getByLabel("Name").fill(`上一頁 ${crypto.randomUUID()}`);
  await dialog.getByRole("button", { name: "Create token" }).click();
  const token = await dialog.locator("[data-token] code").innerText();
  await page.goBack();
  await expect(dialog.getByRole("button", { name: "Close anyway" })).toBeVisible();
  await expect(dialog.locator("[data-token] code")).toHaveText(token);
  await expect(page).toHaveURL("/settings");
  await dialog.getByRole("button", { name: "Close anyway" }).click();
  await expect(dialog).toHaveCount(0);

  // With nothing on top, it leads to the page before.
  await page.goBack();
  await expect(page).toHaveURL("/library");
});

test.describe("the inbox", () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const DAY = 24;
  const healthy = () => ({
    items: 1,
    versions: 1,
    storedBytes: 1,
    missingFiles: 0,
    damagedItems: [],
    lastBackupAt: ago(0) as string | null,
    pendingRecords: 0,
    lastMaintenanceAt: ago(0),
    cleanupProblem: null as "FAILED" | null,
    cleanupFailedSince: undefined as string | undefined,
    maintenance: false,
  });
  const answerWith = (page: Page, status: object) =>
    page.route(/\/admin\/api\/system$/, (route) => route.fulfill({ json: status }));
  const partsOf = (page: Page) => ({
    unread: page.getByRole("button", { name: "Inbox, something new" }),
    inbox: page.getByRole("button", { name: "Inbox", exact: true }),
    notices: page.getByRole("dialog", { name: "Inbox" }),
  });

  test("says once that there is something new, and keeps it", async ({ page }) => {
    const status = { ...healthy(), lastBackupAt: null as string | null };
    await answerWith(page, status);
    const { unread, inbox, notices } = partsOf(page);
    await page.goto("/settings/admin");
    await expect(page.getByText("Your inbox says what.")).toBeVisible();
    await unread.click();
    await expect(notices).toContainText("No backup yet.");
    await expect(notices).toContainText("keepstuff export --out ./backup");
    await page.keyboard.press("Escape");
    await expect(notices).toHaveCount(0);
    await expect(inbox).toBeFocused();

    // Nothing was done about it, and still it does not ask again.
    await page.reload();
    await expect(page.getByText("Your inbox says what.")).toBeVisible();
    await expect(inbox).toBeVisible();
    await inbox.click();
    await expect(notices).toContainText("No backup yet.");

    // There was a backup since, and that is too long ago by now as well.
    status.lastBackupAt = ago(3 * DAY);
    await page.reload();
    await unread.click();
    await expect(notices).toContainText("No backup for 3 days.");

    status.lastBackupAt = ago(0);
    await page.reload();
    await expect(page.getByText("the backup is up to date")).toBeVisible();
    await inbox.click();
    await expect(notices).toContainText("Nothing here.");
  });

  test("tells one failed cleanup from another, also if nobody looked in between", async ({
    page,
  }) => {
    const status = healthy();
    Object.assign(status, { cleanupProblem: "FAILED", cleanupFailedSince: ago(3 * DAY) });
    await answerWith(page, status);
    const { unread, inbox, notices } = partsOf(page);
    await page.goto("/settings/admin");
    await unread.click();
    await expect(notices).toContainText("The last cleanup didn’t finish.");
    await page.reload();
    await expect(page.getByText("Your inbox says what.")).toBeVisible();
    await expect(inbox).toBeVisible();
    status.cleanupFailedSince = ago(DAY);
    await page.reload();
    await expect(unread).toBeVisible();
  });

  test("stays read while another tab knows less", async ({ page, context }) => {
    await answerWith(page, { ...healthy(), items: 0, lastBackupAt: null });
    const other = await context.newPage();
    await answerWith(other, { ...healthy(), lastBackupAt: null });
    await page.goto("/settings/admin");
    await expect(page.getByText("Everything is working.")).toBeVisible();
    await other.goto("/settings/admin");
    await page.evaluate(() => {
      addEventListener("storage", () => {
        document.body.dataset.writes = String(Number(document.body.dataset.writes ?? 0) + 1);
      });
    });
    const { unread, inbox, notices } = partsOf(other);
    await unread.click();
    await expect(notices).toContainText("No backup yet.");
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
    await other.waitForTimeout(300);
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
    await other.keyboard.press("Escape");
    await expect(inbox).toBeVisible();
    await other.close();
  });

  test("stays read until the page is closed if the storage is full", async ({ page }) => {
    await page.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("Full", "QuotaExceededError");
      };
    });
    await answerWith(page, { ...healthy(), lastBackupAt: null });
    const { unread, inbox } = partsOf(page);
    await page.goto("/settings/admin");
    await unread.click();
    await page.keyboard.press("Escape");
    await expect(inbox).toBeVisible();
  });

  test("notices that time has passed although the answer is the same", async ({ page }) => {
    await page.clock.install();
    await answerWith(page, healthy());
    const { unread, inbox, notices } = partsOf(page);
    await page.goto("/settings/admin");
    await expect(page.getByText("the backup is up to date")).toBeVisible();
    await expect(inbox).toBeVisible();
    await page.clock.fastForward("04:00:00");
    await unread.click();
    await expect(notices).toContainText("The hourly check has stopped.");
  });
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
  // The button has no role behind the question, so only this says that it is done.
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: `Revoke ${name}`, exact: true })).toHaveCount(0);
  expect((await list()).status()).toBe(401);
});

test("a page whose scripts do not come says so, and can be loaded again", async ({ page }) => {
  const scripts = "**/_keepstuff/assets/*.js";
  const loading = page.getByRole("main").getByRole("status", { name: "Loading" });
  const reload = page.getByRole("link", { name: "Reload" });
  await page.route(scripts, (route) => route.abort());
  await page.goto("/settings");
  await expect(loading).toBeVisible();
  await expect(reload).toBeHidden();
  // No script can say it, so the styles do.
  await expect(reload).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("This is taking longer than usual.")).toBeVisible();

  await page.unroute(scripts);
  await reload.click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page).toHaveURL("/settings");
  await expect(reload).toHaveCount(0);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`what is said about a slow start stays until the page is there, motion: ${reducedMotion}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const reload = page.getByRole("link", { name: "Reload" });
    const start = Promise.withResolvers<void>();
    const rest = Promise.withResolvers<void>();
    await page.route("**/_keepstuff/assets/*.js", async (route) => {
      const isRest = route.request().url().includes("/_owner-");
      await (isRest ? rest : start).promise;
      await route.continue();
    });
    const styles = page.waitForEvent("requestfinished", (one) => one.url().endsWith(".css"));
    // It does not count as loaded before its scripts are there.
    await page.goto("/library", { waitUntil: "commit" });
    await styles;
    // WebKit would draw it as soon as Playwright turns to the page, even if only to wait there.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const drawn = () => performance.getEntriesByName("first-contentful-paint").length;
    expect(await page.evaluate(drawn)).toBe(1);
    await expect(reload).toBeHidden();
    await expect(reload).toBeVisible({ timeout: 15_000 });

    /** For each picture that the browser draws from here on, whether the text and the link are in it. */
    const pictures = await page.evaluateHandle(() => {
      const complete: boolean[] = [];
      const look = () => {
        const said = [...document.querySelectorAll("main p, main a")];
        const seen = said.filter((one) => one.checkVisibility({ visibilityProperty: true }));
        complete.push(seen.length === 2);
        requestAnimationFrame(look);
      };
      look();
      return complete;
    });
    // React takes over, but the library is still on its way.
    const before = await page.getByRole("main").elementHandle();
    start.resolve();
    await page.waitForFunction((main) => !main?.checkVisibility(), before);
    await page.waitForTimeout(500);
    expect(await pictures.evaluate((complete) => complete.filter((one) => !one).length)).toBe(0);

    rest.resolve();
    await expect(page.locator("[data-item]").or(page.getByRole("heading")).first()).toBeVisible();
    await expect(reload).toHaveCount(0);
  });
}

test("the library needs no file that the page does not name from the start", async ({ page }) => {
  const response = await page.goto("/library");
  const start = await response?.text();
  await expect(page.locator("[data-item]").or(page.getByRole("heading")).first()).toBeVisible();
  const scripts = await page.evaluate(() =>
    performance.getEntriesByType("resource").map(({ name }) => new URL(name).pathname),
  );
  // One that is only found out about later makes everybody wait for another round trip.
  const late = scripts.filter((path) => path.endsWith(".js") && !start?.includes(path));
  expect(late).toEqual([]);
});

test("an unknown address says so instead of showing the library", async ({ page }) => {
  for (const path of ["/nothing", "/library/lesson/nothing", "/library/Not-an-ID"]) {
    expect((await page.goto(path))?.status(), path).toBe(404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.getByRole("searchbox")).toHaveCount(0);
  }
});

test("the marks of a search leave the title as it is", async ({ page, cli, word, writePage }) => {
  // The first mark is "2", and nothing is between the marks around the twelfth piece.
  const title = `2-2-2-2-2-22 ${word}`;
  await cli.create(await writePage(title));
  await page.goto("/library");
  await find(page, word);
  // Where it is cut off, the row says it again below.
  const marked = rows(page).getByTitle(title, { exact: true });
  await expect(marked).toHaveText(title);
  const search = page.getByRole("searchbox", { name: "Search your library" });
  for (const [query, marks] of [
    [`${word} 2`, 8],
    [word, 1],
    [`${word} 22`, 2],
  ] as const) {
    await search.fill(query);
    await expect(marked.locator("mark")).toHaveCount(marks);
    await expect(marked).toHaveText(title);
  }
});

test("the way back from Google leads to a button that works", async ({ page }) => {
  await page.route("**/api/auth/google", (route) =>
    route.fulfill({ json: { url: `${SITE_ORIGIN}/to-google` } }),
  );
  // The browser stays where it is, as if it had gone and come back.
  await page.route("**/to-google", (route) => route.fulfill({ status: 204 }));
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  const opening = page.getByRole("button", { name: "Opening Google…" });
  await expect(opening).toBeDisabled();
  // Whoever uses the keyboard does not have to look for it again if it fails.
  await expect(opening).toBeFocused();
  await page.evaluate(() =>
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeEnabled();
});

test("nobody gets in without signing in", async ({ request }) => {
  // The local sign-in works for localhost only, so this address stands for a stranger.
  const stranger = SITE_ORIGIN.replace("localhost", "127.0.0.1");
  for (const path of ["/admin/api/items", "/api/v1/items"]) {
    expect((await request.get(stranger + path)).status(), path).toBe(401);
  }
  for (const [path, instead] of [
    ["/library", "/sign-in?to=%2Flibrary"],
    ["/settings", "/sign-in?to=%2Fsettings"],
  ]) {
    const response = await request.get(stranger + path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(302);
    expect(response.headers().location).toBe(instead);
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test("a preview that nobody has seen yet shows the latest", async ({
    page,
    cli,
    word,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage(`${word} 舊的`));
    await page.clock.install();
    await page.goto("/library");
    await find(page, word);
    await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
    // It is there already, but behind the list.
    const frame = page.locator("[data-part=preview] iframe").contentFrame();
    const heading = frame.getByRole("heading", { includeHidden: true });
    await expect(heading).toHaveText(`${word} 舊的`);
    await cli.publish(id, await writePage(`${word} 新的`), 1);
    await later(page);
    await expect(page.locator(`[data-item="${id}"]`)).toContainText("v2");
    await expect(heading).toHaveText(`${word} 新的`);
    const renewed = page.waitForResponse(PREVIEWS);
    await later(page);
    await renewed;
    await page.waitForTimeout(200);
    await page.locator(`[data-item="${id}"]`).click();
    await expect(preview(page)).toHaveText(`${word} 新的`);
    await expect(panel(page).getByRole("button", { name: /^(Update|Reload)$/ })).toHaveCount(0);
  });

  test("a page stays when its next address was already on its way", async ({
    page,
    cli,
    word,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage(word, '<input aria-label="Notes">'));
    await page.clock.install();
    await page.goto("/library");
    await find(page, word);
    const row = page.locator(`[data-item="${id}"]`);
    const frame = page.locator("[data-part=preview] iframe");
    await expect(frame.contentFrame().getByLabel("Notes")).toBeAttached();
    let answer = () => {};
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let asked = 0;
    await page.route(PREVIEWS, async (route) => {
      asked++;
      await slow;
      await route.continue();
    });
    await later(page);
    await expect.poll(() => asked).toBeGreaterThan(0);
    await row.click();
    const field = frame.contentFrame().getByLabel("Notes");
    await field.fill("half done");
    answer();
    await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
    await expect(field).toHaveValue("half done");
  });

  test("links inside a page do not get in the way back to the list", async ({
    page,
    cli,
    word,
    writePage,
  }) => {
    const links = '<a href="#end">Down</a><p id="end">End</p>';
    const { id } = await cli.create(await writePage(word, links));
    const row = page.locator(`[data-item="${id}"]`);
    await page.goto("/library");
    await find(page, word);
    for (let round = 0; round < 2; round++) {
      await row.click();
      await panel(page).frameLocator("iframe").getByRole("link", { name: "Down" }).click();
      await page.waitForTimeout(200);
      await panel(page).getByRole("button", { name: "Library" }).click();
      await expect(row).toBeVisible();
      await expect(page).toHaveURL(`${SITE_ORIGIN}/library`);
    }
    // And the next step back still closes what is on top.
    await row.click();
    await askToDelete(page);
    await expect(question(page)).toBeVisible();
    await page.goBack();
    await expect(question(page)).toHaveCount(0);
    await expect(page).toHaveURL(`${SITE_ORIGIN}/library/${id}`);
    await page.goBack();
    await expect(row).toBeVisible();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/library`);
  });

  for (const [what, breakIt] of [
    ["is gone", () => {}],
    [
      "cannot be reached",
      () => {
        // A browser that says there is a way back, and then does not take it.
        const never = new Promise<never>(() => {});
        const stuck = { canGoBack: true, back: () => ({ committed: never, finished: never }) };
        for (const [name, value] of Object.entries(stuck))
          Object.defineProperty(window.navigation, name, { value });
      },
    ],
  ] as const)
    test(`the button leads to the list when the step before ${what}`, async ({
      page,
      cli,
      word,
      writePage,
    }) => {
      const { id } = await cli.create(await writePage(word));
      await page.goto(`/library/${id}`);
      const button = panel(page).getByRole("button", { name: "Library" });
      await expect(button).toBeVisible();
      await page.evaluate(() => history.replaceState({ ...history.state, fromList: true }, ""));
      await page.addInitScript(breakIt);
      await page.reload();
      await button.click();
      await expect(page.locator(`[data-item="${id}"]`)).toBeVisible();
      await expect(page).toHaveURL(`${SITE_ORIGIN}/library`);
    });

  test("looking at an older version does not get in the way back to the list", async ({
    page,
    cli,
    word,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage(`${word} 一`));
    await cli.publish(id, await writePage(`${word} 二`), 1);
    await page.goto("/library");
    await find(page, word);
    const steps = await page.evaluate(() => history.length);
    await page.locator(`[data-item="${id}"]`).click();
    await pickVersion(page, "v1");
    await expect(page).toHaveURL(`${SITE_ORIGIN}/library/${id}?version=1`);
    await panel(page).getByRole("button", { name: "Library" }).click();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/library`);
    // It went back, and the list is not there twice.
    await page.goForward();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/library/${id}?version=1`);
    expect(await page.evaluate(() => history.length)).toBe(steps + 1);
  });

  test("a page that moves by itself does not use up the way back", async ({
    page,
    cli,
    writePage,
  }) => {
    const restless =
      '<a href="#link">x</a><output>0</output><script>let count = 0; setInterval(() => { document.querySelector("output").textContent = ++count; if (count % 2) document.querySelector("a").click(); else history.pushState(null, "", "#" + count) }, 300)</script>';
    const { id } = await cli.create(await writePage("自己會動", restless));
    await page.goto("/library");
    // As long as nobody has pressed anything in there.
    await page.locator(`[data-item="${id}"]`).click();
    await expect(page).toHaveURL(`${SITE_ORIGIN}/library/${id}`);
    const count = panel(page).frameLocator("iframe").locator("output");
    const moves = async () => Number(await count.innerText());
    await expect.poll(() => moves()).toBeGreaterThan(3);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(`${SITE_ORIGIN}/library`);
  });
});

test("what scrolls has no scroll bar, and the list fades where it goes on", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const long = '<p style="height: 3000px">x</p>';
  for (let i = 0; i < 9; i++)
    await cli.create(await writePage(`${word} ${i === 0 ? "first" : "other"}`, long));
  await page.setViewportSize({ width: 1000, height: 560 });
  await page.goto("/library");
  await find(page, word, 9);
  const fadesOf = (box: Locator) =>
    box.evaluate((element) => {
      const style = getComputedStyle(element);
      const [above, below] = ["--fade-top", "--fade-bottom"].map((name) =>
        Number.parseFloat(style.getPropertyValue(name)),
      );
      return [!!above, !!below];
    });
  const list = page.getByRole("region", { name: "Pages" }).locator("[data-scroll]");
  await expect(list).toHaveCSS("scrollbar-width", "none");
  await expect.poll(() => fadesOf(list)).toEqual([false, true]);
  await list.evaluate((box) => box.scrollTo(0, 60));
  await expect.poll(() => fadesOf(list)).toEqual([true, true]);
  await list.evaluate((box) => box.scrollTo(0, box.scrollHeight));
  await expect.poll(() => fadesOf(list)).toEqual([true, false]);

  // Next to the list nothing may lie on the page in the preview.
  const pane = panel(page).locator("[data-scroll]");
  const frame = panel(page).locator("iframe");
  const root = panel(page).frameLocator("iframe").locator(":root");
  for (const box of [pane, root]) await expect(box).toHaveCSS("scrollbar-width", "none");
  for (const box of [pane, frame]) await expect(box).toHaveCSS("mask-image", "none");

  // Nothing fades where everything can be seen.
  await find(page, `${word} first`);
  await expect.poll(() => fadesOf(list)).toEqual([false, false]);
});
