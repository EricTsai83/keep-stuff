import type { Page } from "@playwright/test";
import { expect, goBack, SITE_ORIGIN, test } from "../support/keepstuff.ts";

const work = (page: Page) => page.frameLocator("iframe").getByRole("heading");
const gone = (page: Page) => page.getByRole("heading", { name: "This page isn’t available" });
const update = (page: Page) => page.getByRole("button", { name: "Update" });
const nextCheck = (page: Page) => page.clock.fastForward(61_000);

test("an open page offers a new version, and the reader decides when to switch", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("第一版"));
  const { shareUrl } = await cli.share(id, "link");
  const [first] = (await cli.run("history", id)).versions;
  await page.clock.install();
  await page.goto(shareUrl);
  await expect(work(page)).toHaveText("第一版");

  // A draft is nobody else's business.
  const saved = await cli.run(
    "save",
    await writePage("草稿"),
    "--id",
    id,
    "--expected-revision",
    "0",
  );
  expect(saved).toMatchObject({ ok: true, revision: 1 });
  // The second check starts only once the page has dealt with the first one.
  let checks = 0;
  page.on("request", (request) => {
    if (request.url().includes("versions.json")) checks++;
  });
  await expect(async () => {
    await nextCheck(page);
    expect(checks).toBeGreaterThan(1);
  }).toPass();
  await expect(update(page)).toBeHidden();

  await cli.publish(id, await writePage("第二版"), 1);
  await nextCheck(page);
  await expect(page.getByRole("status").getByText("v2 is out")).toBeVisible();
  await expect(work(page)).toHaveText("第一版");

  await update(page).click();
  await expect(work(page)).toHaveText("第二版");
  await expect(page.getByRole("link", { name: "v2", exact: true })).toBeVisible();
  await expect(page).toHaveURL(shareUrl);
  await expect(update(page)).toBeHidden();

  await page.reload();
  await expect(work(page)).toHaveText("第二版");
  await page.goto(first.versionUrl);
  await expect(page.getByRole("heading")).toHaveText("第一版");
});

test("a public page leads on to others, and one that only has a link does not", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const more = page.getByRole("link", { name: "Explore more" });
  const { id } = await cli.create(await writePage(`一 ${word}`));
  const link = await cli.share(id, "link");
  await page.goto(link.shareUrl);
  await expect(work(page)).toHaveText(`一 ${word}`);
  await expect(more).toHaveCount(0);

  const open = await cli.share(id, "public");
  await page.clock.install();
  await page.goto(open.shareUrl);
  await more.click();
  await expect(page).toHaveURL("/explore/");
  await expect(page.getByRole("listitem").filter({ hasText: word })).toHaveCount(1);

  await goBack(page);
  await expect(work(page)).toHaveText(`一 ${word}`);
  await expect(more).toBeVisible();

  // Also from one that is not there any more.
  await cli.share(id, "private");
  await nextCheck(page);
  await expect(gone(page)).toBeVisible();
  await expect(more).toBeVisible();
});

test("on a phone the bar is one row without the title, and its owner gets back from there", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("只出現一次"));
  const { shareUrl } = await cli.share(id, "public");
  const bar = page.locator("header");
  const title = bar.getByRole("heading", { name: "只出現一次" });
  const more = page.getByRole("link", { name: "Explore more" });
  const manage = page.getByRole("link", { name: "Manage" });
  await page.goto(shareUrl);
  expect((await title.boundingBox())?.width).toBeGreaterThan(50);
  for (const link of [more, manage]) {
    for (const width of [320, 375, 699]) {
      await page.setViewportSize({ width, height: 700 });
      await expect(link).toBeInViewport({ ratio: 1 });
      expect((await bar.boundingBox())?.height, `at ${width}`).toBeLessThan(60);
      // Still there for whoever has the page read out.
      await expect(title).toHaveCount(1);
      expect((await title.boundingBox())?.width, `at ${width}`).toBeLessThan(2);
    }
    // The longest day there is takes two lines on the smallest phone, and stays clear of the buttons.
    await page.setViewportSize({ width: 320, height: 700 });
    const time = bar.locator("time");
    await time.evaluate((one) => {
      one.textContent = "Dec 26, 2025";
    });
    const day = await time.boundingBox();
    const copy = await page.getByRole("button", { name: "Copy link" }).boundingBox();
    if (!day || !copy) throw new Error("Neither can be missing");
    expect(day.x + day.width).toBeLessThanOrEqual(copy.x);
    expect((await bar.boundingBox())?.height).toBeLessThan(60);
    if (link === manage) break;
    // From now on this is the browser of the owner, who finds the way to others in the library.
    await page.goto("/dashboard");
    // Known as soon as the API has said who is signed in, which the page does not wait for.
    const mark = () => page.evaluate(() => localStorage.getItem("keepstuff-owner"));
    await expect.poll(mark).toBe("1");
    await page.goto(shareUrl);
    await expect(manage).toBeVisible();
    await expect(more).toHaveCount(0);
  }
});

// A test for each, as WebKit does not ask for the scripts again.
for (const width of [200, 288, 319, 320])
  test(`a page does not move when React writes the date anew, ${width} wide`, async ({
    page,
    cli,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage("一"));
    const { shareUrl } = await cli.share(id, "public");
    /** With its typeface and its buttons at their size. WebKit says nothing of it while scripts load. */
    const settled = async () => {
      let last = "";
      await expect(async () => {
        await page.waitForTimeout(300);
        const before = last;
        last = JSON.stringify(await page.locator("iframe").boundingBox());
        expect(last).toBe(before);
      }).toPass({ timeout: 5000 });
      return last;
    };
    let arrive = () => {};
    const slow = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    await page.route("**/_keepstuff/assets/*.js", async (route) => {
      await slow;
      await route.continue();
    });
    await page.setViewportSize({ width, height: 700 });
    await page.goto(shareUrl, { waitUntil: "commit" });
    await expect(work(page)).toBeVisible();
    const time = page.locator("header time");
    await expect(time).toContainText("UTC");
    const before = await settled();
    arrive();
    await expect(page.getByRole("button", { name: "Copy link" })).toBeEnabled();
    await expect(time).toContainText("Today");
    expect(await settled()).toBe(before);
  });

for (const width of [320, 1000])
  test(`an offer takes nothing away, and stays closed until there is another, ${width} wide`, async ({
    page,
    cli,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage("一"));
    const { shareUrl } = await cli.share(id, "public");
    const more = page.getByRole("link", { name: "Explore more" });
    const close = page.getByRole("button", { name: "Close" });
    await page.setViewportSize({ width, height: 700 });
    await page.clock.install();
    await page.goto(shareUrl);
    await expect(page.getByRole("button", { name: "Copy link" })).toBeEnabled();
    await more.focus();
    const bar = await page.locator("header").boundingBox();

    await cli.publish(id, await writePage("二"), 1);
    await nextCheck(page);
    await expect(update(page)).toBeInViewport({ ratio: 1 });
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(more).toBeFocused();
    await expect(more).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Copy link" })).toBeInViewport({ ratio: 1 });
    expect(await page.locator("header").boundingBox()).toEqual(bar);

    await close.click();
    await expect(update(page)).toHaveCount(0);
    await expect(page.locator("iframe")).toBeFocused();
    const checked = page.waitForResponse(/versions\.json/);
    await nextCheck(page);
    await checked;
    await expect(update(page)).toHaveCount(0);
    await expect(work(page)).toHaveText("一");

    await cli.publish(id, await writePage("三"), 2);
    await nextCheck(page);
    await expect(page.getByRole("status").getByText("v3 is out")).toBeVisible();
    await update(page).click();
    await expect(work(page)).toHaveText("三");
  });

test("the part that the address names is there from the start, and nothing typed gets lost", async ({
  page,
  cli,
  writePage,
}) => {
  const body = `<input aria-label="Notes"><p id="start"></p><p style="height:3000px"></p>
<h2 id="price">Price</h2><p style="height:3000px"></p>
<script>document.querySelector("#start").textContent = location.hash</script>`;
  const { id } = await cli.create(await writePage("段落", body));
  const { shareUrl } = await cli.share(id, "link");
  await page.goto("/explore/");
  const steps = await page.evaluate(() => history.length);
  // As on a slow connection.
  let arrive = () => {};
  const slow = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route("**/_keepstuff/assets/*.js", async (route) => {
    await slow;
    await route.continue();
  });
  await page.goto(`${shareUrl}#price`, { waitUntil: "commit" });
  const frame = page.frameLocator("iframe");
  // Some pages look at it only once.
  await expect(frame.locator("#start")).toHaveText("#price");
  // `toBeInViewport` is sometimes wrong about a page in a frame in WebKit.
  const top = () => frame.locator("html").evaluate(() => window.scrollY);
  await expect.poll(top).toBeGreaterThan(2500);
  await frame.getByLabel("Notes").fill("half done");
  const copy = page.getByRole("button", { name: "Copy link" });
  await expect(copy).toBeDisabled();
  arrive();
  await expect(copy).toBeEnabled();
  // Only now does anybody listen to the button.
  await expect(async () => {
    await page.getByRole("button", { name: /mode$/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark", { timeout: 200 });
  }).toPass();
  await expect(frame.getByLabel("Notes")).toHaveValue("half done");
  expect(await page.evaluate(() => history.length)).toBe(steps + 1);
  await goBack(page);
  await expect(page).toHaveURL("/explore/");
});

test("a share link works when React has to make the page anew", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("一"));
  const { shareUrl } = await cli.share(id, "link");
  // As an extension may do it: what React finds is not what the server has sent.
  await page.addInitScript(() => {
    const change = new MutationObserver(() => {
      const main = document.querySelector("main");
      if (!main) return;
      change.disconnect();
      main.before(document.createElement("aside"));
    });
    change.observe(document, { childList: true, subtree: true });
  });
  const started = page.waitForEvent("pageerror").catch(() => null);
  await page.goto(shareUrl);
  await expect(page.getByRole("button", { name: "Copy link" })).toBeEnabled();
  await expect(work(page)).toHaveText("一");
  await expect(page.locator("iframe")).toHaveCount(1);
  expect(String(await started)).toContain("418");
});

test("the page behind a share link does not wait for the look of what is around it", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("先載入"));
  const { shareUrl, versionUrl } = await cli.share(id, "link");
  let waiting = 0;
  await page.route("**/_keepstuff/**/*.css", () => {
    waiting++;
  });
  const asked = page.waitForRequest(versionUrl);
  await page.goto(shareUrl, { waitUntil: "commit" });
  await asked;
  expect(waiting).toBeGreaterThan(0);
});

test("a page in a background tab does not check for updates", async ({ page, cli, writePage }) => {
  const { id } = await cli.create(await writePage("背景分頁"));
  const { shareUrl } = await cli.share(id, "link");
  let checks = 0;
  page.on("request", (request) => {
    if (request.url().includes("versions.json")) checks++;
  });
  const setHidden = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);

  await page.clock.install();
  await page.goto(shareUrl);
  await expect(work(page)).toBeVisible();
  // Only once React has started does anybody notice, and then the time also says more.
  await expect(page.locator("time[title]")).toBeVisible();
  await setHidden(true);
  await page.clock.fastForward(600_000);
  expect(checks).toBe(0);

  const checked = page.waitForResponse(/versions\.json/);
  await setHidden(false);
  await checked;
  expect(checks).toBe(1);
});

test("an open page closes once sharing stops, and the old links stop working", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("即將撤回"));
  const { shareUrl } = await cli.share(id, "link");
  const [version] = (await cli.run("history", id)).versions;
  await page.clock.install();
  await page.goto(shareUrl);
  await expect(work(page)).toBeVisible();

  await cli.run("share", id, "--to", "private");
  await nextCheck(page);
  await expect(gone(page)).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);

  for (const url of [shareUrl, version.versionUrl]) {
    expect((await page.goto(url))?.status()).toBe(404);
  }
  // Sharing again makes a new link. The one that was withdrawn stays dead.
  const again = await cli.share(id, "link");
  expect(again.shareUrl).not.toBe(shareUrl);
  expect((await page.goto(shareUrl))?.status()).toBe(404);
  expect((await page.goto(again.shareUrl))?.status()).toBe(200);
});

test("the address a reader sees is the one to pass on, and it is useless without its key", async ({
  page,
  browser,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("轉傳"));
  const { shareUrl } = await cli.share(id, "link");
  expect(new URL(shareUrl).pathname).toBe(`/a/${id}`);
  await page.goto(shareUrl);

  const friend = await browser.newPage();
  await friend.goto(page.url());
  await expect(work(friend)).toHaveText("轉傳");
  // Only the owner's browser offers the way to the management UI.
  await expect(friend.getByRole("link", { name: "Manage" })).toBeHidden();
  const incomplete = await friend.goto(page.url().replace(/\?.*/, ""));
  expect(incomplete?.status()).toBe(404);
  await friend.close();
});

test("a link from before the key moved to the query still opens the page", async ({
  page,
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("舊連結"));
  const { shareUrl } = await cli.share(id, "link");
  const key = new URL(shareUrl).searchParams.get("sk");
  await page.goto(`${SITE_ORIGIN}/a/${key}/`);
  await expect(page).toHaveURL(shareUrl);
  await expect(work(page)).toHaveText("舊連結");
});

test.describe("in another time zone", () => {
  test.use({ timezoneId: "America/New_York" });
  test("times are shown in the reader's own time zone", async ({ page, cli, writePage }) => {
    const { id, publishedAt } = await cli.create(await writePage("時區"));
    const { shareUrl } = await cli.share(id, "link");
    await page.goto(shareUrl);
    const time = page.locator("header time");
    await expect(time).toHaveAttribute("datetime", publishedAt);
    const hour = new Intl.DateTimeFormat("en-GB", {
      timeZone: "America/New_York",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(publishedAt));
    await expect(time).toContainText(hour);
  });
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the page still shows its content and a UTC time", async ({ page, cli, writePage }) => {
    const { id } = await cli.create(await writePage("沒有指令碼"));
    const { shareUrl } = await cli.share(id, "link");
    await page.goto(shareUrl);
    await expect(work(page)).toHaveText("沒有指令碼");
    expect((await page.locator("iframe").boundingBox())?.height).toBeGreaterThan(600);
    await expect(page.locator("header time")).toContainText("UTC");
  });

  test("a long date and the way to other pages fit on a small phone", async ({
    page,
    cli,
    writePage,
  }) => {
    const { id } = await cli.create(await writePage("小"));
    const { shareUrl } = await cli.share(id, "public");
    await page.setViewportSize({ width: 320, height: 600 });
    await page.goto(shareUrl);
    const more = page.getByRole("link", { name: "Explore more" });
    await expect(more).toBeInViewport({ ratio: 1 });
    // The time as the server writes it is as long as one can be. It takes two lines, which are no
    // higher than what stands there later, or the page below would move.
    const bar = await page.locator("header").boundingBox();
    await page.locator("header time").evaluate((time) => {
      time.textContent = "14:14";
    });
    expect(await page.locator("header").boundingBox()).toEqual(bar);
  });
});
