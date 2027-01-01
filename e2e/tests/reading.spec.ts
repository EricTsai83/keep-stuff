import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FrameLocator, Page } from "@playwright/test";
import { CONTENT_ORIGIN, expect, goBack, SITE, SITE_ORIGIN, test } from "../support/keepstuff.ts";

const work = (page: Page) => page.frameLocator("iframe");
const result = (frame: FrameLocator | Page, name: string) => frame.locator(`[data-name="${name}"]`);

async function expectWorkingSite(frame: FrameLocator | Page) {
  await expect(result(frame, "done")).toHaveText("yes");
  await expect(result(frame, "data")).toHaveText("相對路徑");
  await expect(result(frame, "module")).toHaveText("延後載入");
  await expect(result(frame, "font")).toHaveText("loaded");
  await expect(result(frame, "image")).toHaveText("loaded");
  await expect(frame.locator("h1")).toHaveCSS("color", "rgb(1, 2, 3)");
  await frame.getByRole("button", { name: "加一" }).click();
  await expect(frame.locator("#count")).toHaveText("1");
}

async function expectIsolated(frame: FrameLocator | Page) {
  for (const name of ["storage", "cookie", "external", "outside-folder", "parent"]) {
    await expect(result(frame, name), name).toHaveText("blocked");
  }
}

test("a folder with modules, fonts, images and data works directly and through its share link", async ({
  page,
  cli,
}) => {
  const { id } = await cli.create(SITE);
  const { shareUrl } = await cli.share(id, "link");
  const [version] = (await cli.run("history", id)).versions;

  await page.goto(version.versionUrl);
  await expectWorkingSite(page);
  await expectIsolated(page);
  await page.getByRole("link", { name: "第二頁" }).click();
  await expect(page.getByRole("heading", { name: "第二頁" })).toBeVisible();

  // Readers see the site's address. The page itself runs on the content host.
  expect(shareUrl).toMatch(`${SITE_ORIGIN}/a/`);
  expect(version.versionUrl).toMatch(`${CONTENT_ORIGIN}/a/`);
  await page.goto(shareUrl);
  await expect(page.locator("iframe")).toHaveAttribute("src", version.versionUrl);
  await expectWorkingSite(work(page));
  await expectIsolated(work(page));
  await expect(page).toHaveURL(shareUrl);
});

test("another site can embed a version, and the version cannot touch that site", async ({
  page,
  cli,
  embed,
}) => {
  const { id } = await cli.create(SITE);
  await cli.share(id, "link");
  const [version] = (await cli.run("history", id)).versions;

  await embed(version.versionUrl);
  await expectWorkingSite(work(page));
  await expectIsolated(work(page));
  await expect(page).toHaveURL("https://blog.example/article");
});

test("another site can embed the share link", async ({
  page,
  browserName,
  cli,
  writePage,
  embed,
}) => {
  const { id } = await cli.create(await writePage("嵌入共同連結"));
  const { shareUrl } = await cli.share(id, "link");
  await embed(shareUrl);
  await expect(work(page).frameLocator("iframe").getByRole("heading")).toHaveText("嵌入共同連結");

  // Chromium lets no frame copy, so the reader does it by hand.
  if (browserName !== "chromium") return;
  await work(page).getByRole("button", { name: "Copy link" }).click();
  const dialog = work(page).getByRole("dialog");
  await expect(dialog.getByLabel("Text to copy")).toHaveValue(shareUrl);
});

test("the share page copies its own address", async ({ page, context, cli, writePage }, info) => {
  test.skip(info.project.name !== "chromium", "Only Chromium lets a test read the clipboard");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { id } = await cli.create(await writePage("複製"));
  const { shareUrl } = await cli.share(id, "link");
  await page.goto(shareUrl);
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByRole("status").getByText("Copied")).toBeAttached();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shareUrl);
});

test("the management UI cannot be embedded", async ({ page, embed }) => {
  // Browsers show a refused frame in different ways, but the UI always starts with this request.
  let started = 0;
  page.on("request", (request) => {
    if (request.url().startsWith(`${SITE_ORIGIN}/admin/api/`)) started++;
  });
  await page.goto("/dashboard");
  await expect.poll(() => started).toBeGreaterThan(0);
  await page.goto("about:blank");

  started = 0;
  await embed(`${SITE_ORIGIN}/dashboard`);
  await expect(page.getByRole("heading", { name: "部落格" })).toBeVisible();
  await page.waitForTimeout(1000);
  expect(started).toBe(0);
});

test("only public items appear in the public list, and search finds them", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const { id } = await cli.create(await writePage(`公開 ${word}`));
  await cli.share(id, "public");
  const hidden = await cli.create(await writePage(`連結 ${word}`));
  await cli.share(hidden.id, "link");

  await page.goto(`${SITE_ORIGIN}/explore/`);
  const search = page.getByLabel("Search public pages");
  await search.fill(word);
  await search.press("Enter");
  const cards = page.getByRole("listitem");
  await expect(cards).toHaveCount(1);
  await expect(cards.getByRole("link")).toBeFocused();
  // Whoever types on right after Enter stays in the field.
  await search.evaluate((input: HTMLInputElement, word) => {
    const type = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    input.focus();
    type("");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    type(word);
  }, word);
  await expect(cards).toHaveCount(1);
  await expect(search).toBeFocused();
  await expect(page.getByRole("status")).toHaveText("1 page");
  // The page itself is the picture, and does not get in the way of the link.
  const picture = cards.locator("iframe");
  await expect(picture.contentFrame().getByRole("heading")).toHaveText(`公開 ${word}`);
  await expect(picture).toHaveAttribute("src", /\/still\/a\//);
  await cards.click({ position: { x: 40, y: 40 } });
  await expect(page).toHaveURL(`${SITE_ORIGIN}/a/${id}`);

  await goBack(page);
  await expect(search).toHaveValue(word);
  await expect(cards).toHaveCount(1);
  await search.fill(`${word} missing`);
  await expect(cards).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(
    `Nothing found for “${word} missing”`,
  );
  await search.press("ArrowDown");
  await expect(page.getByRole("link", { name: "Show all pages" })).toBeFocused();
  await page.getByRole("link", { name: "Show all pages" }).click();
  await expect(search).toBeFocused();
  await expect(cards.filter({ hasText: word })).toHaveCount(1);
});

test("the home page follows the theme, and leads the owner to the dashboard", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const { id } = await cli.create(await writePage(`歡迎 ${word}`));
  const { shareUrl } = await cli.share(id, "public");
  const refused: string[] = [];
  page.on("console", (said) => {
    if (said.text().includes("Content Security Policy")) refused.push(said.text());
  });
  await page.goto(shareUrl);
  await page.getByRole("link", { name: "KeepStuff" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const [light, dark] = ["rgb(252, 252, 252)", "rgb(10, 10, 10)"];
  for (const [colorScheme, color] of [
    ["dark", dark],
    ["light", light],
  ] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await ground()).toBe(color);
    await expect(page.getByRole("img", { name: "KeepStuff" })).toHaveCount(1);
  }
  // Only once React has started does anybody listen to it.
  await expect(async () => {
    // On a slow computer a click can work and still run out of time. The button then has another name.
    if ((await ground()) !== dark)
      await page.getByRole("button", { name: "Switch to dark mode" }).click({ timeout: 500 });
    expect(await ground()).toBe(dark);
  }).toPass();
  await page.reload();
  expect(await ground()).toBe(dark);

  for (const width of [1920, 1280, 800, 375, 320]) {
    await page.setViewportSize({ width, height: 700 });
    const extra = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
    expect(await extra(), `${width}`).toBe(0);
  }
  expect(refused).toEqual([]);

  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL("/dashboard");
  await expect(page.getByRole("link", { name: "Library" })).toBeVisible();
  // This browser is known to be the owner's as soon as the API has said who is signed in.
  const mark = () => page.evaluate(() => localStorage.getItem("keepstuff-owner"));
  await expect.poll(mark).toBe("1");
  await page.goto("/explore/");
  await expect(page.getByRole("link", { name: "About" })).toHaveCount(0);
  await page.getByRole("link", { name: "Library" }).click();
  await expect(page).toHaveURL("/dashboard");

  // The local sign-in needs no cookie. With one, as after a real sign-in, the home page is skipped.
  await page.context().addCookies([{ name: "session", value: "any", url: SITE_ORIGIN }]);
  await page.goto("/");
  await expect(page).toHaveURL("/dashboard");
  await expect(page.getByRole("link", { name: "Library" })).toBeVisible();
});

test("the examples on the home page take turns until somebody chooses one", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  const examples = page.getByRole("region", { name: "Examples" });
  const example = (name: string) => examples.getByRole("button", { name, exact: true });
  const shown = (name: string) => expect(example(name)).toHaveAttribute("aria-pressed", "true");
  /** Everything is in the page from the start, only not to be seen. */
  const card = examples
    .getByText(/^(Only you|Anyone with the link)$/)
    .locator("xpath=ancestor::div[1]");
  /** In steps, because each moment starts the timer for the next only once it is on the screen. */
  const seconds = async (count: number) => {
    for (let second = 0; second < count; second++) await page.clock.runFor(1000);
  };
  const rest = () => seconds(6);
  /** Longer than any of them takes, with the rest after it. */
  const play = () => seconds(120);

  await shown("Keep");
  await expect(card).toHaveCSS("opacity", "1");
  await expect(async () => {
    await page.clock.runFor(1000);
    await expect(example("Share")).toHaveAttribute("aria-pressed", "true", { timeout: 200 });
  }).toPass();
  await expect(card).toHaveCSS("opacity", "0");

  // It waits for somebody who looks at it, also with the keyboard alone.
  await example("Share").focus();
  await examples.hover();
  await page.mouse.move(0, 0);
  await play();
  await shown("Share");
  await expect(card).toHaveCSS("opacity", "1");
  await examples.hover();
  await example("Share").blur();
  await rest();
  await shown("Share");
  await page.mouse.move(0, 0);
  await rest();
  await shown("Update");

  // The chosen one plays, and stays.
  await example("Find again").click();
  await expect(card).toHaveCSS("opacity", "0");
  await example("Find again").blur();
  await page.mouse.move(0, 0);
  await play();
  await shown("Find again");
  await expect(card).toHaveCSS("opacity", "1");

  // Without motion everything is there at once, even in the middle of one.
  await example("Update").click();
  await expect(card).toHaveCSS("opacity", "0");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(card).toHaveCSS("opacity", "1");
  await example("Keep").click();
  await shown("Keep");
  await expect(examples.getByText("Draft", { exact: true })).toBeVisible();
  await expect(card).toHaveCSS("opacity", "1");
});

test("the page about privacy is there for everybody, on any screen and in both themes", async ({
  page,
}) => {
  const refused: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") refused.push(message.text());
  });
  const requests: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).origin));
  await page.goto("/sign-in");
  await page.getByRole("link", { name: "What is stored about you" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/privacy");
  await expect(page).toHaveTitle("Privacy · KeepStuff");
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toHaveText("Privacy");
  await expect(page.getByRole("heading", { level: 2 })).toHaveCount(6);

  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const before = await ground();
  // On a busy computer it takes a while until React has started and the button does something.
  await expect(async () => {
    if ((await ground()) === before) await page.getByRole("button", { name: /^Switch to/ }).click();
    await expect.poll(ground, { timeout: 500 }).not.toBe(before);
  }).toPass();
  for (const width of [1280, 800, 375, 320]) {
    await page.setViewportSize({ width, height: 700 });
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(extra, `${width}`).toBe(0);
  }
  // What it says about looking around: nothing from elsewhere, and only the theme that was chosen.
  expect(new Set(requests)).toEqual(new Set([SITE_ORIGIN]));
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]),
  ).toEqual(["keepstuff-theme"]);
  expect(refused).toEqual([]);

  await page.getByRole("link", { name: "host your own" }).click();
  await expect(page.getByRole("heading", { name: "Host your own." })).toBeInViewport();
  await page.getByRole("contentinfo").getByRole("link", { name: "Privacy" }).click();
  await expect(page).toHaveURL("/privacy");
});

test("the public list can be looked through by tag, and the address keeps it", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  const [both, one] = [`甲 ${word}`, `乙 ${word}`];
  const first = await cli.create(await writePage(`一 ${word}`), "--tag", both, "--tag", one);
  await cli.share(first.id, "public");
  const second = await cli.create(await writePage(`二 ${word}`), "--tag", both);
  await cli.share(second.id, "public");
  // Nobody else sees that there is such a tag.
  const hidden = await cli.create(await writePage(`三 ${word}`), "--tag", `丙 ${word}`);
  await cli.share(hidden.id, "link");
  const refused: string[] = [];
  page.on("console", (said) => {
    if (said.text().includes("Content Security Policy")) refused.push(said.text());
  });

  await page.goto(`/explore/?q=${word}`);
  const cards = page.getByRole("listitem");
  const tags = page.getByRole("group", { name: "Tags" });
  const chip = (name: string) => tags.getByRole("button", { name });
  await expect(cards).toHaveCount(2);
  await expect(tags.getByRole("button")).toHaveText([`${both}2`, `${one}1`]);
  await expect(chip(both)).toHaveAccessibleDescription("2 pages");
  // Only once React has started does anybody listen to it.
  await expect(async () => {
    if ((await chip(one).getAttribute("aria-pressed")) !== "true") await chip(one).click();
    await expect(cards).toHaveCount(1, { timeout: 500 });
  }).toPass();
  await expect(cards).toContainText(`一 ${word}`);
  await expect(page.getByRole("status")).toHaveText("1 page");

  // Where they do not fit, a menu has them too. Its room is there before it is.
  let load = () => {};
  const asked = new Promise<void>((resolve) => {
    load = resolve;
  });
  await page.route(/tag-menu/, async (route) => {
    await asked;
    await route.continue();
  });
  const loading = page.waitForRequest(/tag-menu/);
  await page.setViewportSize({ width: 260, height: 600 });
  await loading;
  const wide = async () => (await tags.boundingBox())?.width;
  const before = await wide();
  load();
  await expect(page.getByRole("button", { name: "Browse tags" })).toBeVisible();
  expect(await wide()).toBe(before);
  await chip(both).focus();
  for (let i = 0; i < 2; i++) await page.keyboard.press("End");
  await expect(chip(one)).toBeFocused();
  await expect(chip(one)).toBeInViewport({ ratio: 1 });
  for (let i = 0; i < 2; i++) await page.keyboard.press("Home");
  await expect(chip(both)).toBeFocused();
  await expect(chip(both)).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Browse tags" }).click();
  await page.getByRole("menuitemradio", { name: both }).click();
  await expect(cards).toHaveCount(2);
  await page.getByRole("button", { name: "Browse tags" }).click();
  await page.getByRole("menuitemradio", { name: one }).click();
  await expect(cards).toHaveCount(1);
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(refused).toEqual([]);

  // Opened again, and on the way back from a page.
  const { searchParams } = new URL(page.url());
  expect([searchParams.get("q"), searchParams.get("tag")]).toEqual([word, one]);
  await page.reload();
  await expect(chip(one)).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveCount(1);
  await cards.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/a/${first.id}`));
  await goBack(page);
  await expect(chip(one)).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveCount(1);

  // Nothing has both. The tag stays, so that it can be let go, and is gone after that.
  const search = page.getByLabel("Search public pages");
  await search.fill(`二 ${word}`);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(
    `Nothing found for “二 ${word}” tagged “${one}”`,
  );
  await chip(one).press("Enter");
  await expect(cards).toHaveCount(1);
  await expect(chip(one)).toHaveCount(0);
  await expect(cards.getByRole("link")).toBeFocused();

  await page.goto("/explore/?tag=");
  await expect(cards.filter({ hasText: word })).toHaveCount(2);
  await page.goto(`/explore/?tag=${encodeURIComponent(`無 ${word}`)}`);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(`Nothing tagged “無 ${word}”`);
  await page.getByRole("link", { name: "Show all pages" }).click();
  await expect(tags.locator("[aria-pressed='true']")).toHaveCount(0);
  await expect(cards.filter({ hasText: word })).toHaveCount(2);
  await expect(page).toHaveURL(/\/explore\/?$/);
});

test("a link works while the page is still loading its scripts", async ({ page }) => {
  // Breaks off when the page is left, which WebKit reports as a script that is missing.
  await page.route(/\/explore-[^/]+\.js$/, () => {});
  await page.goto("/explore/", { waitUntil: "commit" });
  // The browser asks for that script early on. This is when the router waits for it as well.
  await page.waitForFunction(() => Reflect.get(window, "$_TSR")?.initialized);
  await page.getByRole("link", { name: "About" }).click();
  await expect(page).toHaveURL("/");
});

test("the public list finds what was typed before the page had started", async ({
  page,
  cli,
  word,
  writePage,
}) => {
  // A browser in Chinese has another order for these than the server.
  const tags = ["--tag", `甲 ${word}`, "--tag", `a ${word}`];
  const { id } = await cli.create(await writePage(`公開 ${word}`), ...tags);
  await cli.share(id, "public");
  let start = () => {};
  const typed = new Promise<void>((resolve) => {
    start = resolve;
  });
  await page.route("**/_keepstuff/assets/*.js", async (route) => {
    await typed;
    await route.continue();
  });
  await page.goto(`${SITE_ORIGIN}/explore/`, { waitUntil: "commit" });
  const search = page.getByLabel("Search public pages");
  await search.fill(`${word} missing`);
  await expect(page.getByRole("listitem").filter({ hasText: word })).toHaveCount(1);
  start();
  await expect(page.getByRole("listitem")).toHaveCount(0);
  await expect(search).toHaveValue(`${word} missing`);
  await expect(page).toHaveURL(/\?q=/);
});

test("a page is laid out the same next to others as on its own", async ({ page, cli, folder }) => {
  const pages = {
    "index.html":
      '<!doctype html>\n<html lang="en">\n<head data-mode="example"><title>x</title></head><body class="b"><h1>一</h1></body></html>',
    "late.html": `<!--${"a".repeat(1050)}--><!doctype html><title>x</title><p>一`,
    "bare.html": "<h1>一</h1>",
    "inert.html": "<!doctype html><html inert><head><!-- 一 --><title>x</title></head><p>一",
    "old.html": '<?xml version="1.0"?><!doctype html><html><head/><p>一',
  };
  for (const [name, text] of Object.entries(pages)) await writeFile(join(folder, name), text);
  await writeFile(
    join(folder, "wide.html"),
    Buffer.from("\uFEFF<!doctype html><h1>一</h1>", "utf16le"),
  );
  const { id } = await cli.create(folder);
  const { versionUrl } = await cli.share(id, "link");
  const { origin, pathname } = new URL(versionUrl);
  const look = async (path: string) => {
    await page.goto(origin + path);
    return page.evaluate(() => {
      const { compatMode, characterSet, documentElement } = document;
      return [compatMode, characterSet, documentElement.outerHTML];
    });
  };
  const still = ([mode, encoding, markup = ""]: (string | undefined)[]) => [
    mode,
    encoding,
    markup.replace(/^<html([^>]*?)(?: inert="")?>/, '<html$1 inert="">'),
  ];
  for (const name of [...Object.keys(pages), "wide.html"]) {
    const own = await look(pathname + name);
    expect(own[2], name).toContain("一");
    expect(await look(`/calm${pathname}${name}`), name).toEqual(own);
    expect(await look(`/still${pathname}${name}`), name).toEqual(
      name === "wide.html" ? own : still(own), // That one is left alone.
    );
  }
});

test("a page looks as the system does until somebody chooses", async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/explore/");
  const ground = (of = page) => of.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const [light, dark] = ["rgb(252, 252, 252)", "rgb(10, 10, 10)"];
  const press = (mode: string) =>
    page.getByRole("button", { name: `Switch to ${mode} mode` }).press("Enter", { timeout: 5000 });
  expect(await ground()).toBe(light);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => ground()).toBe(dark);
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => ground()).toBe(light);

  // Only once React has started does anybody listen to the button.
  await expect(async () => {
    await press("dark");
    await expect.poll(() => ground(), { timeout: 200 }).toBe(dark);
  }).toPass();
  // Before React is there, and in another tab as well.
  const other = await context.newPage();
  await other.emulateMedia({ colorScheme: "light" });
  await other.route("**/_keepstuff/assets/*.js", (route) => route.abort());
  await other.goto("/explore/");
  expect(await ground(other)).toBe(dark);

  await press("light");
  await expect.poll(() => ground()).toBe(light);
  await expect.poll(() => ground(other)).toBe(light);
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await ground()).toBe(light);

  // There are only these two, and the system no longer has a say.
  await press("dark");
  await expect.poll(() => ground()).toBe(dark);
  await page.emulateMedia({ colorScheme: "light" });
  expect(await ground()).toBe(dark);
  await page.reload();
  expect(await ground()).toBe(dark);
  await expect(page.getByRole("button", { name: "Switch to light mode" })).toBeVisible();
});

test.describe("in dark mode", () => {
  test.use({ colorScheme: "dark" });
  test("a page keeps the background its text was made for", async ({ page, cli, folder }) => {
    const publish = async (name: string, head: string) => {
      const path = join(folder, `${name}.html`);
      await writeFile(
        path,
        `<!doctype html><html lang="en"><title>${name}</title>${head}<h1>Text</h1>`,
      );
      const { id } = await cli.create(path);
      return (await cli.share(id, "link")).shareUrl;
    };
    // Neither sets a background. The browser picks one to go with the text color.
    const dark = await publish("dark", '<meta name="color-scheme" content="light dark">');
    const light = await publish("light", "");
    expect(await cornerBrightness(page, dark)).toBeLessThan(60);
    expect(await cornerBrightness(page, light)).toBe(255);
  });
});

/** Brightness, from 0 to 255, of an empty spot in the framed page as the reader sees it. */
async function cornerBrightness(page: Page, shareUrl: string): Promise<number> {
  await page.goto(shareUrl);
  await expect(work(page).getByRole("heading")).toBeVisible();
  const png = (await page.locator("iframe").screenshot()).toString("base64");
  // A share page may not load the picture, so another page reads it.
  const reader = await page.context().newPage();
  const brightness = await reader.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = new OffscreenCanvas(1, 1).getContext("2d");
    context?.drawImage(image, image.width - 5, image.height - 5, 1, 1, 0, 0, 1, 1);
    return context?.getImageData(0, 0, 1, 1).data[0] ?? -1;
  }, png);
  await reader.close();
  return brightness;
}
