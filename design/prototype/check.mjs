// Clicks through the built prototype and fails if something does not work.
import assert from "node:assert/strict"
import { chromium } from "playwright-core"
import { executablePath } from "./shots.mjs"

const url = `file://${import.meta.dirname}/out/index.html`
const browser = await chromium.launch({ executablePath })
const problems = []

/** Runs the work on a few pages at a time: too many at once only make each other time out. */
async function pool(size, all, work) {
  const queue = [...all.entries()]
  const results = []
  const next = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) results[job[0]] = await work(job[1])
  }
  await Promise.all(Array.from({ length: size }, next))
  return results
}

/** `text` is the size set in the browser, where 16 is usual. */
async function open(options, [width, height] = [1360, 850], text = 16) {
  const context = await browser.newContext({
    viewport: { width, height },
    permissions: ["clipboard-read", "clipboard-write"],
  })
  const page = await context.newPage()
  // The real one is shared by all pages, and they run at the same time.
  await page.addInitScript(() => {
    let text = ""
    navigator.clipboard.writeText = async (next) => void (text = next)
    navigator.clipboard.readText = async () => text
  })
  page.setDefaultTimeout(5000)
  page.on("pageerror", (error) => problems.push(error.message))
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) problems.push(message.text())
  })
  await page.goto(`${url}#${options}`)
  if (text !== 16) {
    const session = await context.newCDPSession(page)
    await session.send("Page.enable")
    await session.send("Page.setFontSizes", { fontSizes: { standard: text } })
    await page.reload()
  }
  const button = (name) => page.getByRole("button", { name, exact: true })
  return {
    page,
    button,
    title: () => page.locator("[data-heading]").innerText(),
    items: () => page.locator("[data-item]").count(),
    focused: () => page.evaluate(() => document.activeElement?.textContent ?? ""),
    dialog: () => page.getByRole("alertdialog"),
    menu: (name) => page.getByRole("menuitem", { name }).click(),
    pasted: () => page.evaluate(() => navigator.clipboard.readText()),
    status: (text) => page.getByText(text).first().waitFor(),
  }
}

const checks = {
  async "search, filter and sort"() {
    const { page, button, title, items, status } = await open("theme=light")
    await page.keyboard.press("/")
    await page.keyboard.type("grid css")
    assert.equal(await items(), 1)
    assert.equal(await title(), "CSS Grid playground")
    await page.getByRole("searchbox").fill("zzz")
    await status("Nothing found for “zzz”")
    await button("Show all items").click()
    assert.equal(await items(), 10)
    await button("Show: All items").click()
    await page.getByRole("menuitemradio", { name: /Public/ }).click()
    assert.equal(await items(), 4)
    await status("4 of 10")
    await button("Sort by: Last updated").click()
    await page.getByRole("menuitemradio", { name: "Title" }).click()
    assert.match(await page.locator("[data-item]").first().innerText(), /^Binary/)
  },

  async "keyboard in the list"() {
    const { page, title, focused } = await open("theme=light&view=grid")
    await page.locator("[data-item][aria-current]").focus()
    await page.keyboard.press("ArrowDown")
    assert.equal(await title(), "Living room layout prototype")
    await page.keyboard.press("ArrowRight")
    assert.match(await focused(), /Kana/)
    await page.keyboard.press("End")
    assert.equal(await title(), "Commute time comparison")
  },

  async "versions: preview, then restore"() {
    const { page, button, dialog, status } = await open("theme=light&item=c9f3hm8rza")
    await page.getByRole("button", { name: /^v3/ }).click()
    await page.getByRole("link", { name: "Open v3" }).waitFor()
    await button("Restore…").click()
    assert.match(await dialog().innerText(), /readers see the restored version right away/)
    await button("Publish as v6").click()
    await button("Publishing…").waitFor()
    await status("v3 restored as v6")
    await page.getByRole("button", { name: /^v6\s*Current/ }).waitFor()
    assert.match(
      await page.locator("[data-item][aria-current]").innerText(),
      /v6[\s\S]*Today|Today[\s\S]*v6/,
    )
  },

  async "sharing says what changes"() {
    const { page, button, dialog, status, pasted } = await open("theme=dark&item=d8m2ua7vxr")
    const choose = async (name) => {
      await page.getByRole("combobox", { name: "Who can view" }).click()
      await page.getByRole("option", { name }).click()
      await dialog().waitFor()
    }
    await choose(/^Private/).catch(() => page.keyboard.press("Escape"))
    await choose(/^Public/)
    assert.match(await dialog().innerText(), /appears in the public list/)
    await button("Make public").click()
    await status("Public now: “")
    await choose(/^Link only/)
    assert.match(await dialog().innerText(), /public address and its embeds stop working/)
    await button("Cancel").click()
    await dialog().waitFor({ state: "hidden" })
    await button("Copy link").first().click()
    assert.match(await pasted(), /\/a\/d8m2ua7vxr$/)
  },

  async "a failure keeps the question open"() {
    const { button, dialog, menu, items } = await open("theme=light&item=b3q9ze6tlp&state=fail")
    await button("More actions").click()
    await menu("Delete…")
    await button("Delete").click()
    await dialog().getByRole("alert").waitFor()
    await button("Cancel").click()
    assert.equal(await items(), 10)
  },

  async "delete until nothing is left"() {
    const { page, button, menu, focused, status } = await open("theme=light&item=g1t4pc8sdy")
    for (let left = 10; left > 0; left--) {
      await button("More actions").click()
      await menu("Delete…")
      await button("Delete").click()
      await page.getByRole("alertdialog").waitFor({ state: "detached" })
      if (left === 10) assert.match(await focused(), /Choosing a database/)
    }
    await status("Keep your first page")
  },

  async "phone: list, item and back"() {
    const { page, button, title, focused } = await open("theme=light", [390, 844])
    await page.getByRole("button", { name: /Kana/ }).click()
    assert.equal(await title(), "Kana flash cards")
    assert.equal(await focused(), "Kana flash cards")
    assert.equal(await page.getByRole("searchbox").isVisible(), false)
    await button("Library").click()
    await page.getByRole("searchbox").waitFor()
    await page.waitForTimeout(50)
    assert.match(await focused(), /Kana/)
    await page.getByRole("button", { name: /Kana/ }).click()
    await page.goBack()
    assert.equal(await page.getByRole("searchbox").isVisible(), true)
  },

  async "phone: every way back ends in the list"() {
    const { page, button } = await open("theme=light&state=damaged", [390, 844])
    const link = (name) => page.getByRole("link", { name, exact: true })
    const list = () => page.getByRole("searchbox", { name: "Search your library" }).waitFor()
    await page.getByRole("button", { name: /Kana/ }).click()
    await link("Open").click()
    await link("Manage").click()
    await button("Library").click()
    await list()
    await link("Settings").click()
    await link("TCP handshake, animated").first().click()
    await button("Library").click()
    await list()
  },

  async "coming back finds everything as it was"() {
    const { page, button, items } = await open("theme=light")
    await button("Show: All items").click()
    await page.getByRole("menuitemradio", { name: /Public/ }).click()
    await page.getByRole("searchbox").fill("css")
    await page.keyboard.press("Enter")
    await page.getByRole("button", { name: /^v3/ }).click()
    await page.getByRole("link", { name: "Open v3" }).click()
    await page.getByText("This is an older version.").waitFor()
    await page.goBack()
    await page.getByRole("link", { name: "Open v3" }).waitFor()
    assert.equal(await items(), 1)
    assert.equal(await page.getByRole("searchbox").inputValue(), "css")
  },

  async "an item stays open when it leaves the list"() {
    const { page, button, title, items } = await open("theme=light&item=c9f3hm8rza")
    await button("Show: All items").click()
    await page.getByRole("menuitemradio", { name: /Public/ }).click()
    await page.getByRole("combobox").click()
    await page.getByRole("option", { name: /^Private/ }).click()
    await button("Stop sharing").click()
    await page.getByText("Private now: “CSS Grid playground”").waitFor()
    assert.equal(await title(), "CSS Grid playground")
    assert.equal(await items(), 3)
  },

  async "the bar under the preview keeps the focus"() {
    const { page, button } = await open("theme=light&item=n4k7wq2xbt")
    await button("View draft").click()
    const focus = (name) =>
      page.waitForFunction((name) => document.activeElement.textContent === name, name)
    await focus("Back to v2")
    await button("Back to v2").click()
    await focus("View draft")
    const plain = await open("theme=light&item=k7b5yw9cfh&version=2")
    await plain.button("Back to v4").click()
    await plain.page.waitForFunction(() => document.activeElement.tagName === "FIGCAPTION")
  },

  async "maintenance only lets sharing stop"() {
    const { page, button } = await open("theme=light&item=c9f3hm8rza&state=maintenance")
    await page.getByRole("button", { name: /^v3/ }).click()
    assert.equal(await button("Restore…").isDisabled(), true)
    await page.getByRole("combobox").click()
    const option = (name) => page.getByRole("option", { name })
    assert.equal(await option(/^Link only/).getAttribute("aria-disabled"), "true")
    await option(/^Private/).click()
    await button("Stop sharing").waitFor()
  },

  async "a new token is hard to lose on a phone"() {
    const { page, button } = await open("theme=light&page=settings", [390, 844])
    await button("New token").click()
    await page.getByLabel("Name").fill("Phone")
    await page.getByRole("checkbox", { name: "Import a backup" }).click()
    await button("Create token").click()
    const copy = button("Copy token")
    await copy.waitFor()
    const box = await copy.boundingBox()
    assert.ok(box.x >= 16 && box.x + box.width <= 374, JSON.stringify(box))
    await page.mouse.click(5, 5)
    await page.keyboard.press("Escape")
    await page.getByText("Have you saved the token?").waitFor()
    await page.waitForTimeout(300)
    assert.equal(await copy.isVisible(), true)
  },

  async "tokens: create and revoke"() {
    const { page, button, status, pasted } = await open("theme=dark&page=settings")
    await button("New token").click()
    await button("Create token").click()
    await status("Enter a name.")
    await page.getByLabel("Name").fill("Laptop")
    await button("Create token").click()
    await status("Sign in with your new token")
    await button("Copy token").click()
    assert.match(await pasted(), /^ks_/)
    await button("Done").click()
    await button("Revoke Laptop").click()
    await button("Revoke").click()
    await status("Revoked: “Laptop”")
  },

  async "picking an old version shows it"() {
    for (const size of [
      [1360, 850],
      [720, 450],
      [390, 844],
    ]) {
      const { page } = await open("theme=light&item=c9f3hm8rza&detail", size)
      await page.getByRole("button", { name: /^v2/ }).click()
      const line = page.locator("figcaption")
      await line.getByText("v2").waitFor()
      const box = await line.boundingBox()
      const top = await page.locator("[data-heading]").boundingBox()
      assert.ok(box.y >= 0 && box.y + box.height <= size[1], `${size}: ${JSON.stringify(box)}`)
      assert.ok(box.y > top.y + top.height || top.y + top.height < 0, `${size}: under the header`)
    }
  },

  async "a reader can update, and goes back to the same place"() {
    const reader = await open("theme=light&page=read&item=c9f3hm8rza&state=update")
    await reader.button("Update").click()
    await reader.status("v6 · Published today, 10:00")
    await reader.button("Copy link").click()
    assert.match(await reader.pasted(), /\/a\/c9f3hm8rza$/)

    const { page } = await open("theme=light&page=public", [390, 844])
    const search = page.getByRole("searchbox")
    await search.fill("public")
    await page.getByText("Nothing found for").waitFor()
    await search.fill("c")
    const last = page.getByRole("main").getByRole("link").last()
    const name = await last.innerText()
    await last.click()
    await page.getByRole("link", { name: "Manage" }).waitFor()
    await page.goBack()
    assert.equal(await search.inputValue(), "c")
    assert.equal(await page.evaluate(() => document.activeElement.innerText), name)
  },

  async "a conflict leads to the latest version"() {
    const { button, dialog, menu, status } = await open(
      "theme=light&item=c9f3hm8rza&state=conflict",
    )
    await button("More actions").click()
    await menu("Delete…")
    await button("Delete").click()
    await dialog().getByText("Nothing was changed").waitFor()
    // Even without looking, the next question is about what is there now.
    await button("Cancel").click()
    await status("Published today, 10:00")
    await button("More actions").click()
    await menu("Delete…")
    await dialog().getByText("All 6 versions").waitFor()
  },

  async "without the clipboard the text can be copied by hand"() {
    const { page, button } = await open("theme=light&item=c9f3hm8rza")
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error("blocked"))
    })
    await button("Copy link").click()
    assert.match(await page.getByLabel("Text to copy").inputValue(), /\/a\/c9f3hm8rza$/)
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.activeElement.textContent.includes("Copy link"))
    await page.getByRole("button", { name: "Actions for v5" }).click()
    await page.getByRole("menuitem", { name: "Copy v5 link" }).click()
    await page.getByLabel("Text to copy").waitFor()
    await page.waitForTimeout(200)
    assert.equal(await page.evaluate(() => document.activeElement.ariaLabel), "Text to copy")
    await button("Close").first().click()
    await page.waitForFunction(() => document.activeElement.ariaLabel === "Actions for v5")
  },

  async "a restored version brings its title, and numbers stay whole"() {
    const { page, button, dialog, title } = await open("theme=light&item=t6p1vd5jke", [1024, 768])
    await button("Show 4 older versions").click()
    await page.waitForFunction(() => document.activeElement.textContent.startsWith("v4"))
    await page.getByRole("button", { name: /^v2/ }).click()
    assert.equal(await title(), "TCP three-way handshake")
    await button("Restore…").click()
    await dialog().getByText("the title goes back to “TCP three-way handshake”.").waitFor()
    await button("Publish as v10").click()
    await page.getByRole("button", { name: /^v10/ }).waitFor()
    assert.match(await page.locator("[data-item][aria-current]").innerText(), /^TCP three-way/)
    const heights = await page
      .locator("ol li button[aria-pressed] > span:first-child")
      .evaluateAll((all) => all.map((e) => e.offsetHeight))
    assert.ok(heights.length > 5 && heights.every((height) => height <= 24), String(heights))
  },

  async "another page and back: same place, and the focus is somewhere"() {
    const focus = (page) => page.evaluate(() => document.activeElement.tagName)
    const { page } = await open("theme=light&item=t6p1vd5jke", [1024, 560])
    const list = page.getByRole("region", { name: "Items" }).locator("> div").last()
    const pane = page.getByRole("article")
    await list.evaluate((e) => (e.scrollTop = 90))
    await pane.evaluate((e) => (e.scrollTop = 210))
    await page.waitForTimeout(100)
    for (const name of ["Settings", "Open"]) {
      await page.getByRole("link", { name, exact: true }).evaluate((e) => e.click())
      await page.waitForTimeout(50)
      await page.goBack()
      await pane.waitFor()
      assert.equal(await list.evaluate((e) => e.scrollTop), 90, name)
      assert.equal(await pane.evaluate((e) => e.scrollTop), 210, name)
      assert.equal(await focus(page), name === "Open" ? "A" : "BUTTON", name)
    }
    await page.getByRole("searchbox").fill("css")
    await page.getByRole("button", { name: "Clear search" }).click()
    assert.equal(await focus(page), "INPUT")
    const phone = await open("theme=light", [390, 500])
    const rows = phone.page.getByRole("region", { name: "Items" }).locator("> div").last()
    await rows.evaluate((e) => (e.scrollTop = 150))
    await phone.page.waitForTimeout(100)
    await phone.page.getByRole("button", { name: /Binary/ }).click()
    await phone.button("Library").click()
    await phone.page.getByRole("searchbox").waitFor()
    assert.equal(await rows.evaluate((e) => e.scrollTop), 150)
  },

  async "a version that does not exist"() {
    const { status } = await open("theme=light&page=read&item=c9f3hm8rza&version=99")
    await status("This page isn’t available")
  },

  async "actions stay with the page that is shown"() {
    const { page, button, title, focused, dialog } = await open("theme=light", [1024, 768])
    await button("Show: All items").click()
    await page.getByRole("menuitemradio", { name: /Link only/ }).click()
    const before = await title()
    await page.getByRole("combobox").click()
    await page.getByRole("option", { name: /^Public/ }).click()
    await button("Make public").click()
    await page.getByText("Public now").waitFor()
    assert.equal(await title(), before)
    await page.getByText("The open item isn’t in this list.").waitFor()
    // The message must not cover the next question.
    await page.getByRole("combobox").click()
    await page.getByRole("option", { name: /^Private/ }).click()
    await dialog().waitFor()
    await page.waitForFunction(() => !document.querySelector("[data-sonner-toast]"))
    await button("Cancel").click()
    await button("Show: Link only").click()
    await page.getByRole("menuitemradio", { name: /All/ }).click()
    await page.getByRole("searchbox").fill("kana")
    await page.keyboard.press("Enter")
    assert.match(await focused(), /Kana/)
    assert.equal(await title(), "Kana flash cards")
  },

  async "the token survives copying the command, and by hand"() {
    const { page, button, pasted } = await open("theme=light&page=settings", [390, 844])
    await button("New token").click()
    await page.getByLabel("Name").fill("nightly Backup")
    await button("Create token").click()
    await page.getByText("Another token has this name.").waitFor()
    await page.getByLabel("Name").fill("Phone")
    await button("Create token").click()
    await button("Copy token").click()
    await button("Copied").waitFor()
    await button("Copy command").click()
    assert.match(await pasted(), /^keepstuff login/)
    await button("Copy token").waitFor()
    await page.keyboard.press("Escape")
    await page.waitForTimeout(250)
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error("blocked"))
    })
    await button("Copy token").click()
    await page.getByLabel("Text to copy").waitFor()
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.activeElement.textContent.includes("Copy token"))
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab")
      const inside = await page.evaluate(
        () =>
          document.activeElement === document.body ||
          !!document.activeElement.closest("[role=dialog],[data-base-ui-focus-guard]"),
      )
      assert.ok(inside, `Tab ${i + 1} left the dialog`)
    }
  },

  async "the focus goes to the preview that was brought into view"() {
    const { page, button, focused } = await open(
      "theme=dark&view=grid&item=t6p1vd5jke&state=conflict",
      [1024, 600],
    )
    const caption = () =>
      page.waitForFunction(() => document.activeElement.tagName === "FIGCAPTION")
    const visible = async () => {
      const line = await page.locator("figcaption").boundingBox()
      const head = await page.locator("article header").boundingBox()
      assert.ok(line.y > head.y + head.height && line.y + line.height <= 600, JSON.stringify(line))
    }
    await page.getByRole("button", { name: /^v5/ }).click()
    await caption()
    await visible()
    await button("Actions for v6").click()
    await page.getByRole("menuitem", { name: "Preview" }).click()
    await caption()
    await page.waitForTimeout(200)
    assert.match(await focused(), /^v6/)
    await button("Actions for v6").click()
    await page.getByRole("menuitem", { name: "Restore…" }).click()
    await button("Publish as v10").click()
    await button("Show the latest").click()
    await caption()
    await visible()
    assert.match(await focused(), /^v10/)
  },

  async "a new version found while reading is there in the library too"() {
    const { page, button, status } = await open(
      "theme=light&page=read&item=c9f3hm8rza&version=2&state=update",
    )
    assert.equal(await button("Update").count(), 0)
    await page.getByRole("link", { name: "See the latest, v6" }).click()
    await status("Published today, 10:00")
    await page.getByRole("link", { name: "Manage" }).click()
    await page.getByRole("button", { name: /^v6\s*Current/ }).waitFor()
  },

  async "questions fit, however long the names are"() {
    const asks = [
      ["item=c9f3hm8rza", /^Link/],
      ["item=c9f3hm8rza", /^Private/],
      ["item=c9f3hm8rza", "Delete…"],
      ["page=settings", "Revoke"],
    ]
    await pool(
      4,
      [320, 390, 768, 1440].flatMap((width) => asks.map((ask) => [width, ...ask])),
      async ([width, options, what]) => {
        const { page, button, dialog } = await open(`theme=light&state=long&detail&${options}`, [
          width,
          700,
        ])
        if (what === "Revoke") {
          await button("New token").click()
          await page.getByLabel("Name").fill("W".repeat(80))
          await button("Create token").click()
          await button("Copy token").click()
          await button("Done").click()
          await page.getByRole("button", { name: /^Revoke WWW/ }).click()
        } else if (what === "Delete…") {
          await button("More actions").click()
          await page.getByRole("menuitem", { name: what }).click()
        } else {
          await page.getByRole("combobox").click()
          await page.getByRole("option", { name: what }).click()
        }
        await dialog().waitFor()
        const wide = await dialog().evaluate((box) =>
          [box, ...box.querySelectorAll("div, p, ul, li")]
            .filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth)
            .map((e) => `${e.className} ${e.scrollWidth} > ${e.clientWidth}`),
        )
        assert.deepEqual(wide, [], `${width} ${what}`)
        await page.close()
      },
    )
  },

  async "a sharing change stays where it was made"() {
    const { page, button } = await open("theme=light&item=c9f3hm8rza&detail", [390, 664])
    const field = page.locator("article [role=combobox]")
    await field.scrollIntoViewIfNeeded()
    await field.click()
    await page.getByRole("option", { name: /^Link/ }).click()
    const before = await field.evaluate((e) => e.getBoundingClientRect().top)
    await button("Share by link").click()
    await page.waitForFunction(() => document.activeElement.role === "combobox")
    await page.waitForTimeout(250)
    assert.equal(await field.evaluate((e) => e.getBoundingClientRect().top), before)
  },

  async "the date in the list belongs to the word next to it"() {
    const { page, button } = await open("theme=light&item=n4k7wq2xbt&version=1")
    const row = page.locator("[data-item][aria-current]")
    assert.match(await row.innerText(), /v2\s+Draft\s*Yesterday$/)
    await button("Restore…").click()
    await button("Publish as v3").click()
    await page.getByText("v1 restored as v3").waitFor()
    assert.match(await row.innerText(), /v3\s+Today\s*·\s*Draft$/)
  },

  async "deleting the only result on a phone leads back to the list"() {
    const { page, button, menu } = await open("theme=light", [390, 844])
    const search = page.getByRole("searchbox")
    await search.fill("kana")
    await page.getByRole("button", { name: /Kana/ }).click()
    await button("More actions").click()
    await menu("Delete…")
    await button("Delete").click()
    await search.waitFor()
    await page.waitForFunction(() => document.activeElement.type === "search")
  },

  async "deleting an item that is not in the list opens the first result"() {
    const { page, button, menu, title } = await open("theme=light&item=n4k7wq2xbt")
    await page.getByRole("searchbox").fill("diagram")
    const first = await page.locator("[data-item]").first().getAttribute("data-item")
    await button("More actions").click()
    await menu("Delete…")
    await button("Delete").click()
    await page.getByRole("alertdialog").waitFor({ state: "detached" })
    assert.notEqual(await title(), "Next.js image and font loading")
    assert.equal(await page.locator("[data-item][aria-current]").getAttribute("data-item"), first)
  },

  async "every page takes the focus"() {
    const { page } = await open("theme=light&item=c9f3hm8rza")
    const link = (name) => page.getByRole("link", { name, exact: true }).first()
    const focus = (what) =>
      page.waitForFunction(
        (what) =>
          document.activeElement !== document.body &&
          document.activeElement.textContent.startsWith(what),
        what,
      )
    await link("Settings").click()
    await focus("Settings")
    await link("Public list").click()
    await focus("Public list")
    await page.getByRole("link", { name: /Color contrast/ }).click()
    await focus("Color contrast")
    await link("Manage").click()
    await focus("Color contrast")
    await page.getByRole("button", { name: /^v1/ }).click()
    await link("Open v1").click()
    await focus("Color contrast")
    await page.getByRole("link", { name: /^See the latest/ }).click()
    await focus("Color contrast")
  },

  async "the public list starts with the newest"() {
    const { page, button } = await open("theme=light&item=a5j6rk3hwn&version=1")
    await button("Restore…").click()
    await button("Publish as v3").click()
    await page.getByText("v1 restored as v3").waitFor()
    await page.getByRole("link", { name: "Public list" }).click()
    assert.match(await page.locator("main li").first().innerText(), /^Color contrast/)
  },

  async "the bar under the preview stays on one line"() {
    for (const [options, size] of [
      ["view=grid&item=t6p1vd5jke&version=8", [1024, 768]],
      ["view=grid&item=n4k7wq2xbt", [768, 1024]],
      ["view=grid&item=n4k7wq2xbt&version=draft", [768, 1024]],
      ["detail&item=t6p1vd5jke&version=8", [320, 640]],
      ["detail&item=t6p1vd5jke&version=8", [390, 844]],
      ["detail&item=n4k7wq2xbt&version=draft", [390, 844]],
    ]) {
      const { page } = await open(`theme=light&${options}`, size)
      const { height } = await page.locator("figcaption").boundingBox()
      assert.ok(height <= 54, `${options} at ${size}: ${height}`)
      await page.close()
    }
  },

  async "a question from the menu keeps the keyboard inside"() {
    const { page, title, dialog } = await open("theme=light&item=t6p1vd5jke", [1024, 768])
    await page.getByRole("button", { name: "Actions for v8" }).focus()
    await page.keyboard.press("Enter")
    await page.getByRole("menu").waitFor()
    await page.waitForFunction(() => document.activeElement.closest("[role=menu]"))
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
    await dialog().waitFor()
    await page.waitForTimeout(250)
    for (let i = 0; i < 6; i++) {
      const inside = await page.evaluate(
        () => !!document.activeElement.closest("[role=alertdialog],[data-base-ui-focus-guard]"),
      )
      assert.ok(inside, `outside after ${i} tabs`)
      await page.keyboard.press("Tab")
    }
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.activeElement.ariaLabel === "Actions for v8")
    await page.keyboard.press("Enter")
    await page.getByRole("menu").waitFor()
    await page.keyboard.press("Escape")
    await page.waitForFunction(() => document.activeElement.ariaLabel === "Actions for v8")
    assert.equal(await title(), "TCP handshake, animated")
  },

  async "notices, numbers and advice agree after a rebuild"() {
    const all = await open("theme=light&page=settings&state=maintenance,damaged,behind")
    await all.page.getByText("2 files are missing.").waitFor()
    await all.button("Start rebuild").click()
    await all.status("no files are missing")
    assert.equal(await all.page.getByText("2 files are missing.").count(), 0)
    assert.equal(await all.page.getByText("The database is older").count(), 0)
    const { page, button, status } = await open("theme=light&page=settings&state=maintenance,gaps")
    await button("Start rebuild").click()
    await status("Finished, but 2 files are missing.")
    await page.getByRole("link", { name: "Library" }).click()
    await status("2 files are missing.")
    await page.getByRole("link", { name: "Settings" }).first().click()
    await status("Finished, but 2 files are missing.")
    assert.match(await page.locator("dl").innerText(), /Missing files\s+2/)
  },

  async "a link in the notices makes room for where it leads"() {
    const { page } = await open("theme=light&state=maintenance,damaged,behind", [320, 640])
    await page.locator("summary").click()
    await page.getByRole("link", { name: "TCP handshake, animated" }).click()
    await page.waitForFunction(() => document.activeElement.matches("[data-heading]"))
    assert.equal(await page.locator("details").evaluate((e) => e.open), false)
  },

  async "an unknown version says so in the library too"() {
    const { page, button, status } = await open("theme=light&item=c9f3hm8rza&version=99")
    await status("This page has no v99.")
    assert.equal(await button("Open").isDisabled(), true)
    await button("Back to v5").click()
    await page.getByRole("link", { name: "Open", exact: true }).waitFor()
  },

  async "the whole bar is in view on a low screen"() {
    const { page, button } = await open("theme=dark&item=t6p1vd5jke&detail", [640, 400])
    await button("Show 4 older versions").click()
    await page.getByRole("button", { name: /^v1/ }).click()
    const box = await page.locator("figcaption").boundingBox()
    assert.ok(box.y >= 0 && box.y + box.height <= 400, JSON.stringify(box))
  },

  async "back leads to the item opened last"() {
    const { page, button, focused } = await open("theme=light&view=grid", [390, 844])
    const search = page.getByRole("searchbox")
    await search.fill("css")
    await page.keyboard.press("Enter")
    await page.keyboard.press("Enter")
    await button("Library").click()
    await search.fill("")
    await page.getByRole("button", { name: /Color contrast/ }).click()
    await button("Library").click()
    await search.waitFor()
    await page.waitForTimeout(50)
    assert.match(await focused(), /Color contrast/)
  },

  async "a fixed link to the last version learns of a new one"() {
    const { page } = await open("theme=light&page=read&item=t6p1vd5jke&version=9&state=update")
    await page.getByText("This is an older version.").waitFor()
    await page.getByRole("link", { name: "See the latest, v10" }).click()
    await page.getByText("v10").first().waitFor()
  },

  async "a new version never holds up a stop"() {
    const { page, button, status } = await open("theme=light&item=c9f3hm8rza&state=conflict")
    await page.getByRole("combobox").click()
    await page.getByRole("option", { name: /^Private/ }).click()
    await button("Stop sharing").click()
    await status("Private now: “CSS Grid playground”")
  },

  async "the focus has a place when its button is gone"() {
    const lands = (page, what) =>
      page.waitForFunction(
        (what) =>
          (document.activeElement.ariaLabel || document.activeElement.textContent).startsWith(what),
        what,
      )
    const tokens = await open("theme=light&page=settings")
    for (const [name, next] of [
      ["Claude Code on MacBook", "Revoke Codex on Mac mini"],
      ["Nightly backup", "Revoke Codex on Mac mini"],
      ["Codex on Mac mini", "New token"],
    ]) {
      await tokens.button(`Revoke ${name}`).click()
      await tokens.button("Revoke").click()
      await lands(tokens.page, next)
    }
    const old = await open("theme=light&item=c9f3hm8rza&version=3&state=conflict")
    await old.button("Restore…").click()
    await old.button("Publish as v6").click()
    await old.page.getByText("Nothing was changed").waitFor()
    await old.button("Cancel").click()
    await lands(old.page, "v6")
    const broken = await open("theme=light&state=broken")
    await broken.button("Try again").click()
    await lands(broken.page, "v2")
    const list = await open("theme=light&page=public")
    await list.page.getByRole("searchbox").fill("zzz")
    await list.button("Show all pages").click()
    await list.page.waitForFunction(() => document.activeElement.type === "search")
  },

  async "what is wrong with a new token is in view"() {
    const inView = async (page, text) => {
      const box = await page.getByText(text).boundingBox()
      const dialog = await page.getByRole("dialog").boundingBox()
      assert.ok(box.y > dialog.y && box.y + box.height < dialog.y + dialog.height, text)
    }
    const { page, button } = await open("theme=light&page=settings&state=fail", [720, 450])
    await button("New token").click()
    await page.getByLabel("Name").fill("Laptop")
    await page.keyboard.press("Enter")
    await page.getByText("can’t be reached").waitFor()
    await inView(page, "can’t be reached")
    for (const name of ["Read", "Save drafts", "Publish"])
      await page.getByRole("checkbox", { name, exact: true }).click()
    await page.getByLabel("Name").focus()
    await page.keyboard.press("Enter")
    await page.getByText("Choose at least one.").waitFor()
    await inView(page, "Choose at least one.")
    assert.equal(await page.evaluate(() => document.activeElement.role), "checkbox")
  },

  async "a message keeps to the list"() {
    for (const width of [768, 1024, 1440]) {
      const { page, button } = await open("theme=light&item=n4k7wq2xbt", [width, 768])
      await page.getByRole("combobox").click()
      await page.getByRole("option", { name: /^Public/ }).click()
      await button("Make public").click()
      const toast = page.locator("[data-sonner-toast]")
      await toast.waitFor()
      const box = await toast.boundingBox()
      const list = await page.getByRole("region", { name: "Items" }).boundingBox()
      assert.ok(box.x + box.width <= list.x + list.width, `${width}: ${box.x + box.width}`)
    }
  },

  async "no text overlaps in a question, however low the window"() {
    for (const state of ["", "long", "fail"]) {
      for (const ask of ["Public", "Delete"]) {
        const { page, button, dialog } = await open(
          `theme=light&item=t6p1vd5jke&detail&state=${state}`,
          [512, 384],
        )
        if (ask === "Delete") {
          await button("More actions").click()
          await page.getByRole("menuitem", { name: "Delete…" }).click()
        } else {
          await page.getByRole("combobox").click()
          await page.getByRole("option", { name: /^Link/ }).click()
        }
        await dialog().waitFor()
        if (state === "fail") {
          await dialog().getByRole("button").last().click()
          await dialog().getByRole("alert").waitFor()
        }
        const [title, text, top] = await dialog().evaluate((box) => {
          const rect = (slot) =>
            box.querySelector(`[data-slot=alert-dialog-${slot}]`).getBoundingClientRect()
          return [
            rect("title").bottom,
            rect("description").top,
            box.querySelector(".overflow-y-auto").scrollTop,
          ]
        })
        assert.ok(title <= text, `${state} ${ask}: ${title} > ${text}`)
        assert.equal(top, 0)
        await page.close()
      }
    }
  },

  async "a version announced to the reader is known in the library"() {
    const { page, button, dialog } = await open(
      "theme=light&page=read&item=t6p1vd5jke&version=9&state=update",
    )
    await page.getByRole("link", { name: "See the latest, v10" }).waitFor()
    await page.getByRole("link", { name: "Manage" }).click()
    await page.getByRole("button", { name: /^v10\s*Current/ }).waitFor()
    await page.getByRole("link", { name: "Open v9" }).waitFor()
    await button("Restore…").click()
    assert.match(await dialog().innerText(), /Publish as v11/)
  },

  async "links after each change are what was said"() {
    const { page, button, pasted } = await open("theme=light&item=n4k7wq2xbt")
    const go = async (option, confirm) => {
      await page.getByRole("combobox").click()
      await page.getByRole("option", { name: option }).click()
      await button(confirm).click()
      await page.getByRole("alertdialog").waitFor({ state: "detached" })
    }
    const link = async () => {
      await page
        .locator("article")
        .getByRole("button", { name: /^(Copy link|Copied)$/ })
        .click()
      return pasted()
    }
    const first = await link()
    await go(/^Public/, "Make public")
    await go(/^Link/, "Share by link")
    assert.equal(await link(), first)
    await go(/^Private/, "Stop sharing")
    await go(/^Link/, "Share by link")
    assert.notEqual(await link(), first)
  },

  async "a token form holds still while it is sent"() {
    const { page, button } = await open("theme=light&page=settings", [512, 384])
    await button("New token").click()
    await page.getByLabel("Name").fill("Phone")
    await page.keyboard.press("Enter")
    const read = page.getByRole("checkbox", { name: "Read", exact: true })
    await read.click({ force: true })
    assert.equal(await read.getAttribute("aria-checked"), "true")
    await button("Done").click()
    await page.waitForFunction(() => document.activeElement.textContent.includes("Copy token"))
    const box = await button("Close anyway").boundingBox()
    const dialog = await page.getByRole("dialog").boundingBox()
    assert.ok(box.y + box.height <= dialog.y + dialog.height)
  },

  async "a notice does not link to a deleted page"() {
    const { page, button, menu, status } = await open("theme=light&item=t6p1vd5jke&state=damaged")
    await button("More actions").click()
    await menu("Delete…")
    await button("Delete").click()
    await status("The page they belong to was deleted.")
    assert.equal(await page.getByRole("link", { name: /^TCP/ }).count(), 0)
  },

  async "Tab follows what is seen in the toolbar"() {
    for (const view of ["list", "grid"]) {
      const { page } = await open(`theme=light&view=${view}`, [1440, 900])
      await page.getByRole("searchbox").focus()
      const names = []
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press("Tab")
        names.push(await page.evaluate(() => document.activeElement.ariaLabel))
      }
      assert.deepEqual(names, [
        view === "list" ? "List" : "Thumbnails",
        "Show: All items",
        "Sort by: Last updated",
      ])
    }
  },

  async "a search inside a filter tells what else there is"() {
    const { page, button, items, status } = await open("theme=light")
    await button("Show: All items").click()
    await page.getByRole("menuitemradio", { name: /Private/ }).click()
    await page.getByRole("searchbox").fill("kana")
    await status("Nothing found for “kana” in “Private”")
    await status("One item outside this filter matches.")
    await button("Search all items").click()
    assert.equal(await page.getByRole("searchbox").inputValue(), "kana")
    assert.equal(await items(), 1)
  },

  async "the button in a message gives the focus back"() {
    for (const size of [
      [1360, 850],
      [390, 844],
    ]) {
      const { page, button, pasted } = await open("theme=light&item=d8m2ua7vxr&detail", size)
      await page.getByRole("combobox").click()
      await page
        .getByRole("option")
        .filter({ hasText: size[0] > 700 ? /^Link only/ : /^Public/ })
        .click()
      await page.getByRole("alertdialog").getByRole("button").last().click()
      // The question gives the focus back when it is gone, which nobody is quick enough to precede.
      await page.waitForFunction(() => document.activeElement.role === "combobox")
      await button("Copy link").last().press("Enter")
      await page.waitForTimeout(600)
      assert.equal(await page.evaluate(() => document.activeElement.role), "combobox")
      assert.match(await pasted(), /^https/)
      await page.close()
    }
  },

  async "the versions stay under the pointer"() {
    for (const [options, size] of [
      ["view=grid", [1024, 768]],
      ["view=grid", [1440, 900]],
      ["view=list", [1440, 900]],
      ["detail", [390, 844]],
    ]) {
      const { page } = await open(`theme=light&item=t6p1vd5jke&${options}`, size)
      const row = page.getByRole("button", { name: /^v7/ })
      await row.scrollIntoViewIfNeeded()
      // Against the figure, as the page itself may scroll to show the preview.
      const place = () =>
        row.evaluate(
          (e) =>
            e.getBoundingClientRect().top -
            document.querySelector("figure").getBoundingClientRect().top,
        )
      const before = await place()
      await row.click()
      await page.getByRole("button", { name: "Back to v9" }).waitFor()
      assert.ok(Math.abs((await place()) - before) < 0.5, `${options}: ${(await place()) - before}`)
      await page.close()
    }
  },

  async "sorting keeps the open item in view"() {
    const { page, button } = await open("theme=light&item=t6p1vd5jke", [1440, 500])
    await button("Sort by: Last updated").click()
    await page.getByRole("menuitemradio", { name: "Title" }).click()
    await page.waitForTimeout(100)
    const box = await page.locator("[data-item][aria-current]").boundingBox()
    assert.ok(box.y > 0 && box.y + box.height <= 500, JSON.stringify(box))
  },

  async "a draft and its date are two words"() {
    const { page } = await open("theme=light")
    await page
      .getByRole("button", { name: /Draft Yesterday/ })
      .first()
      .waitFor()
    await page.locator("figcaption").getByText("v2 · Published").waitFor()
  },

  async "the first steps notice a token"() {
    const { page, button } = await open("theme=light&state=empty&page=settings")
    await button("New token").click()
    await page.getByRole("textbox").fill("Laptop")
    await page.getByRole("checkbox").first().click()
    await button("Create token").click()
    await button("Copy token").click()
    await button("Done").click()
    await page.getByRole("link", { name: "Library" }).click()
    await page.locator("ol").getByText("Done").waitFor({ state: "attached" })
  },

  async "an uncopied token stays, however somebody leaves"() {
    for (const size of [
      [390, 844],
      [512, 384],
      [640, 400],
      [320, 400],
    ]) {
      const { page, button } = await open("theme=dark", size)
      await page.getByRole("link", { name: "Settings", exact: true }).click()
      await button("New token").click()
      await page.getByLabel("Name").fill("Phone")
      await button("Create token").click()
      const copy = button("Copy token")
      await copy.waitFor()
      const seen = async (what) => {
        await page.getByText("Have you saved the token?").waitFor()
        await page.waitForTimeout(250)
        const hidden = await copy.evaluate((e) => {
          const own = e.getBoundingClientRect()
          const box = e.closest("[class*=overflow-y-auto]").getBoundingClientRect()
          return (
            document.activeElement !== e || own.top < box.top - 1 || own.bottom > box.bottom + 1
          )
        })
        assert.ok(!hidden, `${what} at ${size}`)
      }
      await button("Done").press("Enter")
      await seen("Done")
      await page.goBack()
      await seen("Back")
      await page.goBack()
      await page.keyboard.press("Escape")
      await page.keyboard.press("Escape")
      await seen("Escape")
      await button("Close anyway").click()
      await page.getByRole("dialog").waitFor({ state: "detached" })
      await page.goBack()
      await page.getByRole("searchbox").waitFor()
      await page.goForward()
      await page.getByRole("heading", { name: "Settings" }).waitFor()
      await page.close()
    }
  },

  async "coming back shows what has the focus, wherever it is now"() {
    const visible = async (page, selector) => {
      await page.waitForTimeout(100)
      const box = await page.locator(selector).boundingBox()
      const { height } = page.viewportSize()
      assert.ok(box.y > 0 && box.y < height, `${selector}: ${JSON.stringify(box)}`)
      assert.ok(await page.locator(selector).evaluate((e) => e === document.activeElement))
    }
    for (const size of [
      [1024, 768],
      [1440, 700],
    ]) {
      const { page } = await open("theme=dark&view=grid", size)
      await page.locator("[data-item]").last().click()
      await page.getByRole("link", { name: "Public list" }).click()
      await page.getByRole("link", { name: /CSS Grid/ }).click()
      await page.getByRole("link", { name: "Manage" }).click()
      await visible(page, "[data-item][aria-current]")
      await page.close()
    }
    const { page } = await open("theme=dark&page=public&state=update", [390, 844])
    await page.locator("[data-id]").last().click()
    await page.getByText("is out").waitFor()
    await page.goBack()
    await visible(page, "[data-id]:focus")
  },

  async "Copied is about the link there is now"() {
    const { page, button } = await open("theme=light&item=c9f3hm8rza", [1024, 768])
    await button("Copy link").click()
    await button("Copied").waitFor()
    await page.getByRole("combobox").click()
    await page.getByRole("option", { name: /^Link only/ }).click()
    await button("Share by link").click()
    await page.getByText("Shared by link now").waitFor()
    assert.equal(await button("Copied").count(), 0)
  },

  async "no advice to export during maintenance"() {
    const { page, button, status } = await open(
      "theme=light&page=settings&state=maintenance,backup",
    )
    await status("Exporting works again once maintenance is off.")
    assert.equal(await button("Copy command").count(), 0)
    await page.close()
  },

  async "wide text spacing stays inside"() {
    await pool(
      3,
      [320, 390, 768, 1024].flatMap((width) =>
        [
          "",
          "view=grid&item=n4k7wq2xbt",
          "detail&item=n4k7wq2xbt&version=draft",
          "detail&item=t6p1vd5jke&version=8",
          "page=settings&state=backup",
          "page=public",
          "page=read&item=c9f3hm8rza&version=2",
        ].map((options) => [width, options]),
      ),
      async ([width, options]) => {
        const { page } = await open(`theme=light&${options}`, [width, 800])
        await page.addStyleTag({
          content:
            "*{letter-spacing:.12em!important;word-spacing:.16em!important;line-height:1.5!important}",
        })
        await page.waitForTimeout(100)
        const out = await page.evaluate(() =>
          [...document.querySelectorAll("button,a,input")]
            .filter((e) => e.offsetParent && !e.closest("[class*=sr-only]"))
            .filter((e) => {
              const { left, right } = e.getBoundingClientRect()
              return right > innerWidth + 0.5 || left < -0.5
            })
            .map((e) => e.ariaLabel || e.textContent),
        )
        assert.deepEqual(out, [], `${options} at ${width}`)
        await page.close()
      },
    )
  },

  async "another version leaves the header as high as it was"() {
    const sizes = [700, 720, 768, 800, 820, 860, 900, 940, 1024, 1280, 1440, 320, 352, 360, 390]
    await pool(
      4,
      sizes.flatMap((width) =>
        [
          "view=list&item=t6p1vd5jke",
          "view=grid&item=t6p1vd5jke",
          "view=list&item=n4k7wq2xbt",
          "view=list&item=m3v7xe2qgk",
        ].map((options) => [width, options]),
      ),
      async ([width, options]) => {
        const { page } = await open(`theme=light&${options}${width < 700 ? "&detail" : ""}`, [
          width,
          900,
        ])
        const seen = new Set()
        for (const row of await page.locator("article li button[aria-pressed]").all()) {
          await row.click()
          // An older version may have a longer or shorter title of its own.
          const [title, height] = await page.evaluate(() => [
            document.querySelector("[data-heading]").textContent,
            document.querySelector("article header").offsetHeight,
          ])
          if (title === "TCP handshake, animated" || !options.includes("t6p1")) seen.add(height)
        }
        assert.equal(seen.size, 1, `${options} at ${width}: ${[...seen]}`)
        await page.close()
      },
    )
  },

  async "deleting on a phone leaves no steps behind"() {
    const { page, button, menu } = await open("theme=light&page=settings", [390, 844])
    await page.getByRole("link", { name: "Library", exact: true }).click()
    for (let left = 10; left > 7; left--) {
      await page.locator("[data-item]").nth(1).click()
      await button("More actions").click()
      await menu("Delete…")
      await button("Delete").click()
      await page.waitForFunction(
        (left) =>
          document.querySelectorAll("[data-item]").length === left &&
          document.activeElement.matches("[data-item][aria-current]") &&
          document.activeElement.offsetParent,
        left - 1,
      )
      assert.ok(page.url().includes(await page.evaluate(() => document.activeElement.dataset.item)))
      await page.getByRole("alertdialog").waitFor({ state: "detached" })
    }
    await page.goBack()
    await page.getByRole("heading", { name: "Settings" }).waitFor()
  },

  async "deleting the last item leads to the first steps"() {
    const { page, button, menu } = await open("theme=light")
    for (let left = 10; left > 0; left--) {
      await button("More actions").click()
      await menu("Delete…")
      await button("Delete").click()
      await page.getByRole("alertdialog").waitFor({ state: "detached" })
    }
    await page.waitForFunction(() => document.activeElement.textContent === "Keep your first page")
  },

  async "a phone says what left the list"() {
    const { page, button, status } = await open("theme=light", [390, 844])
    await button("Show: All items").click()
    await page.getByRole("menuitemradio", { name: /^Public/ }).click()
    await page.getByRole("button", { name: /^TCP/ }).click()
    await page.getByRole("combobox").click()
    await page.getByRole("option", { name: /^Private/ }).click()
    await button("Stop sharing").click()
    await page.getByRole("alertdialog").waitFor({ state: "detached" })
    await button("Library").click()
    await status("“TCP handshake, animated” is no longer in this list.")
    await page.waitForFunction(() => document.activeElement.textContent.startsWith("Binary"))
    await page.getByRole("searchbox").fill("css")
    await page.getByText("is no longer in this list").waitFor({ state: "detached" })
  },

  async "the focus is not cut off at the edge"() {
    const { page } = await open("theme=light&item=t6p1vd5jke", [1440, 800])
    await page.getByRole("combobox").focus()
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab")
      const room = await page.evaluate(() => {
        const e = document.activeElement
        return e.closest("article") ? innerHeight - e.getBoundingClientRect().bottom : 99
      })
      assert.ok(room >= 4, `${i}: ${room}`)
    }
  },

  async "copying after the warning moves nothing"() {
    const { page, button } = await open("theme=light&page=settings", [390, 844])
    await button("New token").click()
    await page.getByLabel("Name").fill("Phone")
    await button("Create token").click()
    await button("Done").click()
    const place = () => page.locator("[data-token] button").boundingBox()
    await page.waitForTimeout(250)
    const before = await place()
    await button("Copy token").click()
    await page.getByText("Copied. You can close this now.").waitFor()
    assert.equal((await place()).y, before.y)
    await button("Done").click()
    await page.getByRole("dialog").waitFor({ state: "detached" })
  },

  async "arrow down reaches a last row that is not full"() {
    const { page, focused } = await open("theme=light&view=grid", [1440, 900])
    await page.locator("[data-item]").nth(8).click()
    await page.keyboard.press("ArrowDown")
    assert.match(await focused(), /^Commute/)
  },

  async "two long token names can be told apart"() {
    const { page, button, dialog } = await open("theme=dark&page=settings", [390, 700])
    const names = ["1", "2"].map(
      (end) => `${"Codex on the MacBook in the office ".repeat(3).slice(0, 79)}${end}`,
    )
    for (const name of names) {
      await button("New token").click()
      await page.getByLabel("Name").fill(name)
      await button("Create token").click()
      await button("Copy token").click()
      await button("Done").click()
      await page.getByRole("dialog").waitFor({ state: "detached" })
    }
    for (const name of names) {
      await button(`Revoke ${name}`).click()
      const cut = await dialog()
        .getByRole("heading")
        .evaluate((e) => e.scrollHeight > e.clientHeight + 1)
      assert.equal(cut, false)
      await button("Cancel").click()
      await dialog().waitFor({ state: "detached" })
      const row = page.locator("li p").filter({ hasText: name })
      assert.ok(await row.evaluate((e) => e.scrollWidth <= e.clientWidth))
    }
  },

  async "only a link that works is said to go on working"() {
    const { page, button, dialog } = await open("theme=light&item=n4k7wq2xbt", [1024, 768])
    const set = async (to) => {
      await page.getByRole("combobox").click()
      await page.getByRole("option", { name: new RegExp(`^${to}`) }).click()
      const text = await dialog().innerText()
      await dialog().getByRole("button").last().click()
      await dialog().waitFor({ state: "detached" })
      return text
    }
    await set("Public")
    assert.match(await set("Link only"), /The link you shared before/)
    await set("Private")
    await set("Public")
    assert.doesNotMatch(await set("Link only"), /shared before/)
  },

  async "the way back from an older version ends in view"() {
    for (const size of [
      [512, 384],
      [640, 400],
      [720, 450],
      [1024, 768],
    ]) {
      const { page } = await open("theme=light&item=t6p1vd5jke&version=1&detail", size)
      const link = page.getByRole("link", { name: "Open v1" })
      await link.focus()
      await page.keyboard.press("Enter")
      await page.getByText("This is an older version.").waitFor()
      await page.goBack()
      await link.waitFor()
      await page.waitForTimeout(150)
      const { y, height } = await page.locator(":focus").boundingBox()
      assert.ok(y >= 0 && y + height <= size[1], `${size}: ${y}`)
      await page.close()
    }
  },

  async "a message never covers the focus"() {
    for (const [size, tabs] of [
      [[512, 384], 6],
      [[390, 844], 9],
    ]) {
      const { page, button } = await open("theme=dark&item=t6p1vd5jke&detail", size)
      await page.getByRole("combobox").press("Enter")
      await page.getByRole("option", { name: /^Link only/ }).waitFor()
      await page.keyboard.press("Home")
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("Enter")
      await button("Share by link").press("Enter")
      await page.locator("[data-sonner-toast]").waitFor()
      await page.waitForTimeout(550)
      for (let i = 0; i <= tabs; i++) {
        const covered = await page.evaluate(() => {
          const own = document.activeElement.getBoundingClientRect()
          const inside = document.activeElement.closest("[data-sonner-toast]")
          return [...document.querySelectorAll("[data-sonner-toast]:not([data-removed=true])")]
            .map((e) => e.getBoundingClientRect())
            .some(
              (e) =>
                !inside &&
                own.left < e.right &&
                own.right > e.left &&
                own.top < e.bottom &&
                own.bottom > e.top,
            )
        })
        assert.ok(!covered, `${size} after ${i} tabs`)
        await page.keyboard.press("Tab")
        await page.waitForTimeout(80)
      }
      await page.close()
    }
  },

  async "what was found can be seen"() {
    for (const [options, size, words] of [
      ["view=grid", [390, 844], ["layout", "first", "lookups"]],
      ["view=grid", [512, 384], ["layout", "first", "lookups"]],
      ["view=list", [1024, 768], ["layout", "first", "lookups", "covering"]],
    ]) {
      const { page } = await open(`theme=light&${options}`, size)
      for (const word of words) {
        await page.getByRole("searchbox").fill(word)
        await page.waitForTimeout(100)
        const hidden = await page.evaluate(() =>
          [...document.querySelectorAll("[data-item]")]
            .filter((item) => {
              const { right } = item.getBoundingClientRect()
              return ![...item.querySelectorAll("mark")].some((mark) => {
                const box = mark.parentElement.getBoundingClientRect()
                const own = mark.getBoundingClientRect()
                return own.right <= Math.min(box.right, right) + 1 && own.bottom <= box.bottom + 2
              })
            })
            .map((item) => item.innerText),
        )
        assert.deepEqual(hidden, [], `${word} at ${size}`)
      }
      await page.close()
    }
  },

  async "the tab tells no more than the page"() {
    const tab = async (options) => {
      const { page } = await open(`theme=light&item=t6p1vd5jke&${options}`)
      await page.waitForTimeout(50)
      return page.title()
    }
    assert.equal(await tab("page=read"), "TCP handshake, animated · KeepStuff")
    assert.equal(await tab("page=read&state=withdrawn"), "Page not available · KeepStuff")
    assert.equal(await tab("page=read&version=99"), "Page not available · KeepStuff")
    assert.equal(await tab("page=read&state=maintenance"), "Closed for maintenance · KeepStuff")
    assert.equal(await tab("page=public&state=maintenance"), "Closed for maintenance · KeepStuff")
  },

  async "Back closes what is on top first"() {
    const open_ = {
      menu: async ({ button }) => button("More actions").click(),
      choices: async ({ page }) => page.getByRole("combobox").click(),
      "version menu": async ({ button }) => button("Actions for v8").click(),
      delete: async ({ button, menu }) => {
        await button("More actions").click()
        await menu("Delete…")
      },
      restore: async ({ button, menu }) => {
        await button("Actions for v8").click()
        await menu("Restore…")
      },
      share: async ({ page }) => {
        await page.getByRole("combobox").click()
        await page.getByRole("option", { name: /^Link only/ }).click()
      },
      stop: async ({ page }) => {
        await page.getByRole("combobox").click()
        await page.getByRole("option", { name: /^Private/ }).click()
      },
      "by hand": async ({ page, button, menu }) => {
        await page.evaluate(() => {
          navigator.clipboard.writeText = () => Promise.reject(new Error("blocked"))
        })
        await button("More actions").click()
        await menu("Copy ID")
      },
    }
    const popup = "[role=menu],[role=listbox],[role=dialog],[role=alertdialog]"
    await pool(4, Object.entries(open_), async ([name, show]) => {
      const it = await open("theme=light", [390, 844])
      const { page } = it
      await page.getByRole("button", { name: /^TCP/ }).click()
      await show(it)
      await page.locator(popup).last().waitFor()
      await page.waitForTimeout(350)
      await page.goBack()
      await page.waitForFunction(
        (popup) => ![...document.querySelectorAll(popup)].some((e) => e.checkVisibility()),
        popup,
      )
      assert.equal(await it.title(), "TCP handshake, animated", name)
      const inside = () =>
        page.evaluate(() => !!document.activeElement.closest("article")?.offsetParent)
      await page.waitForTimeout(100)
      assert.ok(await inside(), `${name}: focus`)
      await page.goBack()
      await page.getByRole("searchbox").waitFor()
      assert.equal(await it.items(), 10)
      await page.close()
    })
  },

  async "a half-filled token form survives Back, and says what is too long"() {
    const { page, button, status } = await open("theme=light", [1024, 768])
    await page.getByRole("link", { name: "Settings", exact: true }).click()
    await button("New token").click()
    await page.getByLabel("Name").fill("x".repeat(120))
    await button("Create token").click()
    await status("Use at most 80 characters. This has 120.")
    await page.getByLabel("Name").fill("Laptop")
    await page.goBack()
    await page.getByRole("dialog").waitFor({ state: "detached" })
    await button("New token").click()
    assert.equal(await page.getByLabel("Name").inputValue(), "Laptop")
    await button("Cancel").click()
    await page.getByRole("dialog").waitFor({ state: "detached" })
    await button("New token").click()
    assert.equal(await page.getByLabel("Name").inputValue(), "")
  },

  async "a match is shown with all the words that fit"() {
    const reason = async (page, words) => {
      await page.getByRole("searchbox").fill(words)
      await page.waitForTimeout(100)
      return page.locator("[data-item] > span").first().innerText()
    }
    const { page } = await open("theme=light", [1440, 900])
    assert.match(await reason(page, "layout drag"), /Drag the lines|…[^\n]*layout/)
    assert.match(await reason(page, "drag tutorial"), /Drag[^\n]*\s*·\s*tutorial/)
    await page.getByRole("searchbox").fill("order")
    await page.waitForTimeout(100)
    const cut = await page.locator("[data-item]").evaluateAll((items) =>
      items
        .filter((item) => item.querySelector("mark"))
        .map((item) => item.innerText)
        .filter((text) => text.includes("…")),
    )
    assert.deepEqual(cut, [])
    await page.getByRole("searchbox").fill("public")
    await page.waitForTimeout(100)
    assert.equal(await page.locator("[data-item]:not(:has(mark))").count(), 0)
  },

  async "turning a phone keeps the item that was opened"() {
    const { page, button, title } = await open("theme=light", [390, 844])
    await page.getByRole("button", { name: /^TCP/ }).click()
    await page.setViewportSize({ width: 844, height: 390 })
    await page.locator("[data-item]").nth(1).click()
    await page.setViewportSize({ width: 390, height: 844 })
    await button("Library").waitFor()
    assert.equal(await title(), "CSS Grid playground")
    await page.goBack()
    await page.getByRole("searchbox").waitFor()
    const now = page.locator("[data-item][aria-current]")
    assert.match(await now.innerText(), /^CSS Grid/)
  },

  async "Enter opens the selected item, and Back returns to its row"() {
    const { page, focused } = await open("theme=light", [1024, 768])
    await page.locator("[data-item][aria-current]").focus()
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await page.getByRole("heading", { name: "CSS Grid playground" }).waitFor()
    await page.goBack()
    await page.getByRole("searchbox").waitFor()
    await page.waitForTimeout(50)
    assert.match(await focused(), /^CSS Grid/)
  },

  async "the reader says what only the owner sees"() {
    for (const [options, words] of [
      ["item=d8m2ua7vxr", "Only you can see this"],
      ["item=n4k7wq2xbt&version=draft", "Only you can see this"],
    ]) {
      const { page } = await open(`theme=light&page=read&${options}`)
      await page.locator("header p").filter({ hasText: words }).waitFor()
    }
    const { page } = await open("theme=light&page=read&item=c9f3hm8rza")
    assert.doesNotMatch(await page.locator("header p").innerText(), /Only you/)
  },

  async "every permission of a new token is in view before it is made"() {
    for (const size of [
      [512, 384],
      [844, 390],
      [320, 480],
      [390, 844],
      [1440, 900],
    ]) {
      const { page, button } = await open("theme=light&page=settings", size)
      await button("New token").click()
      await page.getByLabel("Name").fill("Laptop")
      await page.waitForTimeout(200)
      const seen = await page.evaluate(() => {
        const box = document.querySelector("form .overflow-y-auto")
        const { top, bottom } = box.getBoundingClientRect()
        const listed = document.getElementById("token-can")?.innerText ?? ""
        return [...document.querySelectorAll("[role=checkbox][aria-checked=true]")].every((e) => {
          const own = e.getBoundingClientRect()
          const name = e.closest("[data-slot=field]").querySelector("label").innerText
          return (own.top >= top && own.bottom <= bottom) || listed.includes(name)
        })
      })
      assert.ok(seen, String(size))
      // Only where something is out of view.
      if (size[1] >= 844) assert.equal(await page.locator("#token-can").count(), 0, String(size))
      const create = await button("Create token").boundingBox()
      assert.ok(create.y + create.height <= size[1] - 16, String(size))
      if (size[1] === 384) {
        const can = page.locator("#token-can")
        assert.equal(await can.innerText(), "This token can: Read, Save drafts, Publish")
        await page.getByRole("checkbox", { name: "Publish" }).click()
        assert.equal(await can.innerText(), "This token can: Read, Save drafts")
      }
      await page.close()
    }
  },

  async "names that look the same count as the same"() {
    const { page, button, status } = await open("theme=light&page=settings")
    const make = async (name) => {
      await button("New token").click()
      await page.getByLabel("Name").fill(name)
      await button("Create token").click()
    }
    await make("  Agent  Mac ")
    await button("Copy token").click()
    await button("Done").click()
    await button("Revoke Agent Mac").waitFor()
    for (const name of ["Agent   Mac", "agent\u00a0mac", "Agent\u200b Mac"]) {
      await make(name)
      await status("Another token has this name.")
      await button("Cancel").click()
      await page.getByRole("dialog").waitFor({ state: "detached" })
    }
  },

  async "keys that choose characters stay with the input method"() {
    const { page } = await open("theme=light")
    const search = page.getByRole("searchbox")
    await search.focus()
    const typing = await page.context().newCDPSession(page)
    await typing.send("Input.imeSetComposition", {
      text: "かな",
      selectionStart: 2,
      selectionEnd: 2,
    })
    for (const key of ["ArrowDown", "Enter", "Escape"]) {
      await search.evaluate((e, key) => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, isComposing: true })
        e.dispatchEvent(event)
      }, key)
      assert.equal(await page.evaluate(() => document.activeElement.type), "search", key)
      assert.equal(await search.inputValue(), "かな", key)
    }
  },

  async "the public list shows what was found too"() {
    for (const size of [
      [390, 844],
      [512, 384],
      [1024, 768],
    ]) {
      const { page } = await open("theme=light&page=public&state=long", size)
      for (const word of ["diagram", "layout", "tutorial"]) {
        await page.getByRole("searchbox").fill(word)
        await page.waitForTimeout(120)
        const hidden = await page.evaluate(() =>
          [...document.querySelectorAll("[data-id]")]
            .filter(
              (card) =>
                ![...card.querySelectorAll("mark")].some((mark) => {
                  const box = mark.parentElement.getBoundingClientRect()
                  const own = mark.getBoundingClientRect()
                  return (
                    own.right <= Math.min(box.right, card.getBoundingClientRect().right) + 1 &&
                    own.bottom <= box.bottom + 2
                  )
                }),
            )
            .map((card) => card.dataset.id),
        )
        assert.deepEqual(hidden, [], `${word} at ${size}`)
      }
      await page.close()
    }
  },

  async "a message leaves the way out of an empty list free"() {
    for (const size of [
      [512, 384],
      [720, 450],
      [390, 500],
      [1024, 768],
    ]) {
      const { page, button, menu } = await open("theme=light&view=grid", size)
      await page.getByRole("searchbox").fill("tcp")
      if (size[0] < 700) await page.getByRole("button", { name: /^TCP/ }).click()
      await button("More actions").click()
      await menu("Delete…")
      await button("Delete").click()
      await page.getByText("Deleted: “TCP").waitFor()
      await page.waitForTimeout(700)
      const free = await button("Show all items").evaluate((e) => {
        const { x, y, width, height } = e.getBoundingClientRect()
        return [0.1, 0.5, 0.9].every((part) =>
          e.contains(document.elementFromPoint(x + width / 2, y + height * part)),
        )
      })
      assert.ok(free, String(size))
      await page.close()
    }
  },

  async "every way to open an item leads to the version that is shown"() {
    for (const [options, words] of [
      ["item=n4k7wq2xbt&version=draft", /^Draft/],
      ["item=t6p1vd5jke&version=1", /^v1 /],
      ["item=t6p1vd5jke", /^(Open\s*)?v9 /],
    ])
      for (const way of ["Enter", "double click"]) {
        const { page } = await open(`theme=light&${options}`, [1024, 768])
        const row = page.locator("[data-item][aria-current]")
        if (way === "Enter") await row.press("Enter")
        else await row.dblclick()
        await page.getByRole("link", { name: "Manage" }).waitFor()
        assert.match(await page.locator("header p").innerText(), words, `${way} ${options}`)
        await page.close()
      }
    const { page } = await open("theme=light&item=n4k7wq2xbt&version=draft", [1024, 768])
    await page.getByRole("button", { name: /^TCP/ }).dblclick()
    await page.getByRole("link", { name: "Manage" }).waitFor()
    assert.match(await page.locator("header p").innerText(), /^(Open\s*)?v9 /)
  },

  async "a fixed link stays fixed on the way through the library"() {
    const { page, button, pasted } = await open("theme=light&page=read&item=t6p1vd5jke&version=9")
    const copied = async () => {
      await button("Copy v9 link").click()
      assert.match(await pasted(), /\/v9$/)
      await page.evaluate(() => navigator.clipboard.writeText(""))
    }
    await copied()
    await page.getByRole("link", { name: "Manage" }).click()
    await copied()
    await page.getByRole("link", { name: "Open v9" }).click()
    await copied()
    // The library says so, and has the way out of it.
    await page.getByRole("link", { name: "Manage" }).click()
    await button("Use main link").click()
    await button("Copy link").waitFor()
    assert.equal(await button("Use main link").count(), 0)
  },

  async "what has the focus is in view where there is hardly any room"() {
    const seen = (page) =>
      page.evaluate(async () => {
        await new Promise((done) => setTimeout(done, 250))
        const part = document.activeElement
        const { top, left, width, height } = part.getBoundingClientRect()
        // Its first line, as a card may be higher than all the room there is.
        const [x, y] = [left + width / 2, Math.max(top, 0) + Math.min(height / 2, 16)]
        const hit = document.elementFromPoint(x, y)
        return part.contains(hit) || !!hit?.contains(part)
      })
    for (const [size, text] of [
      [[844, 390], 32],
      [[422, 195], 16],
      [[320, 568], 32],
    ])
      for (const view of ["list", "grid"]) {
        const where = `${size} ${text} ${view}`
        const { page } = await open(`theme=light&state=behind,damaged&view=${view}`, size, text)
        await page.keyboard.press("/")
        await page.keyboard.type("css")
        await page.keyboard.press("Enter")
        assert.ok(await seen(page), where)
      }
    for (const [size, text] of [
      [[390, 844], 32],
      [[320, 568], 32],
      [[844, 260], 16],
      [[512, 384], 16],
      [[720, 450], 16],
    ]) {
      const where = `${size} ${text}`
      const { page, button } = await open("theme=light&page=settings", size, text)
      await button("New token").click()
      assert.ok(await seen(page), `${where} name`)
      for (const name of ["Change sharing", "Import a backup"]) {
        await page.getByRole("checkbox", { name }).focus()
        await page.keyboard.press("Space")
        assert.ok(await seen(page), `${where} ${name}`)
      }
      // The summary below has a line more now, which must not cover the note.
      const clear = await page.evaluate(() => {
        const line = document.activeElement.closest("[data-slot=field]").getBoundingClientRect()
        const summary = document.querySelector("#token-can")?.getBoundingClientRect()
        return line.bottom <= (summary?.top ?? innerHeight)
      })
      assert.ok(clear, `${where} note`)
      await page.locator("#token-name").fill("Test")
      await button("Create token").click()
      await page.locator("[data-token]").waitFor()
      await page.keyboard.press("Escape")
      assert.ok(await seen(page), `${where} copy`)
    }
  },

  async "a newer version leaves room for the page that is open"() {
    for (const options of ["state=update", "version=2"]) {
      const at = `theme=light&page=read&item=c9f3hm8rza&${options}`
      const { page } = await open(at, [320, 568], 32)
      const picture = page.locator("main img")
      await picture.scrollIntoViewIfNeeded()
      const { y, height } = await picture.boundingBox()
      assert.ok(height > 150 && y >= 0 && y + height <= 569, `${options} ${y} ${height}`)
    }
    // On a phone too, the button says which of the two links it copies.
    const { page, button, pasted } = await open(
      "theme=light&page=read&item=c9f3hm8rza&state=update",
      [390, 844],
    )
    assert.equal(
      await button("Copy latest link")
        .innerText()
        .then((t) => t.split("\n")[0]),
      "Copy latest link",
    )
    await button("Copy latest link").click()
    assert.doesNotMatch(await pasted(), /\/v\d+$/)
    await page.getByRole("link", { name: /^Open v5/ }).click()
    await button("Copy v5 link").click()
    assert.match(await pasted(), /\/v5$/)
  },

  async "a visit to another page leaves both lists where they were"() {
    for (const [options, box, size] of [
      ["view=grid", "[data-part=side] > div:last-child", [390, 844]],
      ["view=list", "[data-part=side] > div:last-child", [390, 600]],
      ["page=public", "[class*=fixed]", [390, 844]],
      ["page=public", "[class*=fixed]", [1024, 600]],
    ]) {
      const { page } = await open(`theme=light&${options}`, size)
      const top = () =>
        page
          .locator(box)
          .first()
          .evaluate((e) => e.scrollTop)
      await page
        .locator(box)
        .first()
        .evaluate((e) => e.scrollTo(0, 230))
      await page.waitForTimeout(100)
      const before = await top()
      assert.ok(before > 80, `${options} ${before}`)
      // Its button may be out of view, and pressing it there would scroll as well.
      await page.evaluate(
        (other) => {
          const next = new URLSearchParams(location.hash.slice(1))
          next.set("page", other)
          location.hash = next.toString()
        },
        options.includes("public") ? "library" : "settings",
      )
      await page.locator(options.includes("public") ? "[data-part=side]" : "dl").waitFor()
      await page.goBack()
      await page.locator(box).first().waitFor()
      await page.waitForTimeout(150)
      assert.equal(await top(), before, options)
      assert.notEqual(await page.evaluate(() => document.activeElement.tagName), "BODY")
      const focus = await page.evaluate(() => {
        const { top, bottom, left } = document.activeElement.getBoundingClientRect()
        const hit = document.elementFromPoint(left + 8, (top + bottom) / 2)
        return document.activeElement.tagName === "H1" || document.activeElement.contains(hit)
      })
      assert.ok(focus, `${options} focus`)
    }
  },

  async "the keyboard scrolls the page that is read"() {
    const { page, button } = await open(
      "theme=light&page=read&item=t6p1vd5jke&state=update",
      [844, 390],
    )
    const top = () => page.locator("main").evaluate((e) => e.scrollTop)
    const until = (fits) =>
      page.waitForFunction(fits, null, { timeout: 2000 }).then(
        () => true,
        () => false,
      )
    await page.locator("main[tabindex='0']").waitFor()
    // From anywhere, and with Tab too.
    await page.keyboard.press("End")
    assert.ok(await until(() => document.querySelector("main").scrollTop > 100), "End")
    await page.keyboard.press("Home")
    assert.ok(await until(() => document.querySelector("main").scrollTop === 0), "Home")
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab")
      if (await page.evaluate(() => document.activeElement.tagName === "MAIN")) break
    }
    const line = await page.evaluate(() => {
      const { outlineStyle, outlineWidth } = getComputedStyle(document.activeElement)
      return `${document.activeElement.tagName} ${outlineStyle} ${outlineWidth}`
    })
    assert.equal(line, "MAIN solid 2px")
    await page.keyboard.press("End")
    assert.ok(await until(() => document.querySelector("main").scrollTop > 100), "End in it")
    // Browsers glide to the end, which takes a moment.
    const end = () => {
      const { scrollTop, scrollHeight, clientHeight } = document.querySelector("main")
      return scrollHeight - scrollTop - clientHeight <= 1
    }
    assert.ok(await until(end), "the end")
    // A new version starts over, as the notice says.
    await button("Update").click()
    await page.getByRole("link", { name: /^Open v10/ }).waitFor()
    assert.equal(await top(), 0)
  },

  async "a question can be read and answered in a tight window"() {
    await Promise.all(
      [
        [[422, 195], 16],
        [[568, 320], 32],
        [[320, 568], 32],
      ].flatMap(([size, text]) =>
        ["share", "delete"].map(async (what) => {
          const where = `${size} ${text} ${what}`
          const { page, button, dialog } = await open(
            "theme=light&state=fail&detail&item=k7b5yw9cfh",
            size,
            text,
          )
          const inside = (part) =>
            part.evaluate(async (e) => {
              await new Promise((done) => setTimeout(done, 200))
              const own = e.getBoundingClientRect()
              const box = e.closest("[role=alertdialog]").getBoundingClientRect()
              return own.top >= box.top - 1 && own.bottom <= box.bottom + 1
            })
          if (what === "share") {
            await page.getByRole("combobox").click()
            await page.getByRole("option", { name: /^Public/ }).click()
          } else {
            await button("More actions").click()
            await page.getByRole("menuitem", { name: "Delete…" }).click()
          }
          await dialog().waitFor()
          assert.ok(await inside(dialog().locator("h2").first()), `${where} title`)
          const go = dialog().getByRole("button", { name: /^(Make public|Delete)$/ })
          const cancel = dialog().getByRole("button", { name: "Cancel" })
          await go.focus()
          assert.ok(await inside(go), `${where} button`)
          await page.keyboard.press("Enter")
          await dialog().getByRole("alert").waitFor()
          await cancel.focus()
          assert.ok(await inside(cancel), `${where} cancel`)
          await page.keyboard.press("Enter")
          await dialog().waitFor({ state: "detached" })
        }),
      ),
    )
  },

  async "no field lies under the button that closes the token dialog"() {
    const { page, button } = await open("theme=light&page=settings", [512, 384])
    await button("New token").click()
    await page.locator("#token-name").fill("A name that goes on and on ".repeat(3))
    await page.keyboard.press("Tab")
    await page.waitForTimeout(200)
    const close = await button("Close").boundingBox()
    const scroller = await page
      .locator("#token-name")
      .evaluate((e) => e.closest(".overflow-y-auto").getBoundingClientRect().top)
    assert.ok(scroller >= close.y + close.height - 8, `${scroller} ${close.y + close.height}`)
  },

  async "every page scrolls with the keyboard right after loading"() {
    for (const options of [
      "page=public",
      "page=settings",
      "state=empty",
      "view=list",
      "view=grid",
    ]) {
      const { page } = await open(`theme=light&${options}`, [1024, 420])
      await page.waitForTimeout(150)
      const top = async () => {
        await page.waitForTimeout(120)
        return page.evaluate(() =>
          Math.max(...[...document.querySelectorAll("[data-scroll]")].map((e) => e.scrollTop)),
        )
      }
      for (const [there, back] of [
        ["PageDown", "PageUp"],
        ["End", "Home"],
        ["Space", "Shift+Space"],
        ["ArrowDown", "ArrowUp"],
      ]) {
        await page.keyboard.press(there)
        assert.ok((await top()) >= 40, `${options} ${there}`)
        await page.keyboard.press(back)
        assert.equal(await top(), 0, `${options} ${back}`)
      }
      // Tab still starts at the beginning.
      await page.keyboard.press("Tab")
      assert.ok(await page.evaluate(() => document.activeElement.matches("header *")), options)
    }
  },

  async "what follows is in view where there is hardly any room"() {
    const seen = (part) =>
      part.evaluate(async (e) => {
        await new Promise((done) => setTimeout(done, 200))
        const { top, bottom } = e.getBoundingClientRect()
        const box = e.closest("[role=dialog]")?.getBoundingClientRect() ?? {
          top: 0,
          bottom: innerHeight,
        }
        return top >= box.top - 1 && bottom <= box.bottom + 1
      })
    for (const [size, text] of [
      [[320, 568], 32],
      [[390, 844], 32],
      [[422, 195], 16],
    ]) {
      const where = `${size} ${text}`
      for (const state of ["", "fail"]) {
        const { page, button } = await open(`theme=light&page=settings&state=${state}`, size, text)
        await button("New token").click()
        await page.locator("#token-name").fill("Test")
        const create = page.getByRole("button", { name: /^Create token/ })
        await create.focus()
        await page.keyboard.press("Enter")
        if (state) {
          await page.getByRole("alert").waitFor()
          assert.ok(await seen(create), `${where} retry`)
        } else {
          const title = page.getByRole("heading", { name: "Sign in with your new token" })
          await title.waitFor()
          assert.ok(await seen(title), `${where} next`)
        }
      }
    }
    // Errors on the page behind a link, down to their last line.
    for (const options of [
      "state=offline&item=c9f3hm8rza",
      "item=nope",
      "state=maintenance&item=nope",
    ])
      for (const [size, text] of [
        [[390, 320], 16],
        [[568, 320], 32],
      ]) {
        const { page } = await open(`theme=light&page=read&${options}`, size, text)
        await page.waitForTimeout(150)
        await page.keyboard.press("End")
        await page.waitForTimeout(150)
        const low = await page.evaluate(() =>
          Math.max(
            ...[
              ...document.querySelectorAll("main button, main [data-slot=empty-description]"),
            ].map((e) => e.getBoundingClientRect().bottom),
          ),
        )
        assert.ok(low <= size[1], `${options} ${size} ${low}`)
      }
  },

  async "links in a sentence have a clear line for the keyboard"() {
    for (const [options, name] of [
      ["page=read&item=c9f3hm8rza", /^Open v5/],
      ["state=damaged", "TCP handshake, animated"],
    ]) {
      const { page } = await open(`theme=light&${options}`)
      const link = page.getByRole("link", { name })
      const at = await link.evaluate((e) => {
        document.querySelector("button")?.focus()
        e.focus({ focusVisible: true })
        const lines = [e, ...e.querySelectorAll("*")].map((part) => getComputedStyle(part))
        return lines
          .filter((s) => s.outlineStyle === "solid" && s.outlineWidth === "2px")
          .map((s) => s.outlineColor)
      })
      assert.deepEqual(at, ["rgb(27, 78, 216)"], options)
    }
  },

  async "on phones the library stays at its top when it is rearranged"() {
    const { page } = await open("theme=light&view=grid", [390, 844], 32)
    const top = () => page.evaluate(() => document.querySelector("[data-part=side]").scrollTop)
    for (const view of ["List", "Thumbnails"]) {
      await page.getByRole("button", { name: view, exact: true }).click()
      assert.equal(await top(), 0, view)
    }
  },

  async "a mark inside a word leaves the word whole"() {
    const { page } = await open("theme=light", [390, 844])
    await page.getByRole("searchbox").fill("iva")
    await page
      .getByRole("button", { name: /\bPrivate\b/ })
      .first()
      .waitFor()
    const [mark, word] = await page.evaluate(() => {
      const mark = document.querySelector("[data-item] mark")
      const next = document.createRange()
      next.selectNode(mark.nextSibling)
      return [mark.getBoundingClientRect().right, next.getBoundingClientRect().left]
    })
    assert.ok(Math.abs(mark - word) < 1, `${mark} ${word}`)
  },

  async "one long notice leaves room for the items"() {
    for (const size of [
      [320, 320],
      [384, 340],
      [512, 384],
    ]) {
      const { page, status } = await open("theme=dark&state=damaged,long", size)
      await page.getByRole("searchbox").fill("diagram")
      await page.keyboard.press("Enter")
      await page.waitForTimeout(100)
      const { y, height } = await page.locator(":focus").boundingBox()
      assert.ok(y >= 0 && y + height <= size[1], `${size}: ${y} ${height}`)
      await page.locator("summary").click()
      await status("may not open.")
      await page.close()
    }
  },

  async "every word of a search is explained"() {
    for (const [options, size] of [
      ["", [390, 844]],
      ["view=grid", [768, 1024]],
      ["view=grid", [390, 844]],
    ]) {
      const { page } = await open(`theme=light&${options}`, size)
      for (const words of ["index covering", "index lookups", "database range lookups"]) {
        await page.getByRole("searchbox").fill(words)
        await page.waitForTimeout(120)
        const seen = await page.evaluate(() =>
          [...document.querySelectorAll("[data-item] mark")]
            .filter((mark) => {
              const own = mark.getBoundingClientRect()
              const box = mark.parentElement.getBoundingClientRect()
              return own.right <= box.right + 1 && own.bottom <= box.bottom + 2
            })
            .map((mark) => mark.textContent.toLowerCase()),
        )
        for (const word of words.split(" ")) assert.ok(seen.includes(word), `${word} at ${size}`)
      }
      await page.close()
    }
  },

  async "a name nobody can see is no name"() {
    const { page, button, status } = await open("theme=light&page=settings")
    await button("New token").click()
    for (const nothing of ["\u200b", "\ufe0f", "\u3164", "\u2800", "\u0301"]) {
      await page.getByLabel("Name").fill(`a`)
      await page.getByLabel("Name").fill(nothing)
      await button("Create token").click()
      await status("Enter a name.")
    }
  },

  async "an item from elsewhere did not leave the list"() {
    const { page, button, status } = await open("theme=light", [390, 844])
    await page.getByRole("searchbox").fill("kana")
    await page.getByRole("link", { name: "Public list" }).click()
    await page.getByRole("link", { name: /CSS Grid/ }).click()
    await page.getByRole("link", { name: "Manage" }).click()
    await button("Library").click()
    await status("“CSS Grid playground” isn’t in this list.")
  },

  async "larger text in the browser changes nothing but the size"() {
    await pool(
      3,
      [
        [1024, 768, 24],
        [800, 700, 20],
        [720, 900, 18],
        [1024, 768, 32],
        [390, 844, 20],
        [390, 844, 32],
        [1440, 900, 24],
      ],
      async ([width, height, standard]) => {
        const { page, title } = await open("theme=light", [width, height])
        const session = await page.context().newCDPSession(page)
        await session.send("Page.enable")
        await session.send("Page.setFontSizes", { fontSizes: { standard } })
        await page.reload()
        await page.getByRole("button", { name: /^Kana/ }).click()
        const what = `${width} at ${standard}`
        assert.ok(await page.locator("[data-heading]").isVisible(), what)
        assert.equal(await title(), "Kana flash cards")
        const small = await page.evaluate(() =>
          [...document.querySelectorAll("body *")]
            .filter((e) => e.checkVisibility() && [...e.childNodes].some((n) => n.data?.trim()))
            .filter((e) => {
              const root = parseFloat(getComputedStyle(document.documentElement).fontSize)
              return parseFloat(getComputedStyle(e).fontSize) < root * 0.74
            })
            .map((e) => e.outerHTML.slice(0, 200)),
        )
        assert.deepEqual(small, [], what)
        const { scrollWidth } = await page.evaluate(() => document.documentElement)
        assert.ok(!scrollWidth || scrollWidth <= width, what)
        for (const options of [
          "",
          "page=public",
          "page=settings",
          "detail&item=t6p1vd5jke&version=4",
          "page=read&item=c9f3hm8rza&version=2",
        ]) {
          await page.goto(`${url}#theme=light&${options}`)
          await page.reload()
          const away = await page.evaluate(() =>
            [...document.querySelectorAll("button, a, input")]
              .filter(
                (e) => e.checkVisibility() && e.getBoundingClientRect().right > innerWidth + 1,
              )
              .map((e) => e.ariaLabel || e.textContent),
          )
          assert.deepEqual(away, [], `${what} ${options}`)
        }
        await page.close()
      },
    )
  },

  async "an item picked on a phone lying down is there when it stands"() {
    const { page, button, title } = await open("theme=light", [844, 390])
    await page.getByRole("button", { name: /^Kana/ }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    await button("Library").waitFor()
    assert.equal(await title(), "Kana flash cards")
    await page.goBack()
    await page.getByRole("searchbox").waitFor()
    await page.setViewportSize({ width: 844, height: 390 })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(100)
    assert.ok(await page.getByRole("searchbox").isVisible())
  },

  async "a version stays with its own item"() {
    const { page, button, title } = await open("theme=light", [844, 390])
    const upright = () => page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole("button", { name: /^CSS Grid/ }).click()
    await page.getByRole("button", { name: /^v4/ }).click()
    await upright()
    await button("Library").click()
    for (const _ of [1, 2]) {
      await page.getByRole("button", { name: /^TCP/ }).click()
      assert.equal(await title(), "TCP handshake, animated")
      await page.getByRole("link", { name: "Open", exact: true }).waitFor()
      await button("Library").click()
    }
    // The first item comes from another entry of the history by now.
    await page.getByRole("button", { name: /^CSS Grid/ }).click()
    await page.getByRole("link", { name: "Open", exact: true }).waitFor()
  },

  async "making a page public names what else can be opened"() {
    const { page, dialog } = await open("theme=light&item=t6p1vd5jke")
    const ask = async (name) => {
      await page.getByRole("combobox", { name: "Who can view" }).click()
      await page.getByRole("option", { name }).click()
      return dialog().innerText()
    }
    assert.doesNotMatch(await ask(/^Link only/), /older version/)
    await page.keyboard.press("Escape")
    await dialog().waitFor({ state: "hidden" })
    const linked = page.locator("[data-item]", { hasText: "Kana" })
    await linked.click()
    assert.match(await ask(/^Public/), /Anyone can also open these 3 older versions/)
  },

  async "the keyboard reaches all of a question"() {
    const { page, dialog } = await open("theme=dark&detail&item=k7b5yw9cfh", [384, 390])
    await page.getByRole("combobox").click()
    await page.getByRole("option", { name: /^Public/ }).click()
    await dialog().waitFor()
    await page.waitForTimeout(200)
    await page.keyboard.press("Tab")
    await page.keyboard.press("Tab")
    const text = dialog().getByRole("group", { name: "Question" })
    assert.ok(await text.evaluate((e) => e === document.activeElement))
    await page.keyboard.press("End")
    await page.waitForTimeout(300)
    assert.ok(await text.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight <= 1))
    // With even less room all of it scrolls, from the start and from the buttons.
    const tight = await open("theme=dark&detail&item=t6p1vd5jke", [384, 300])
    await tight.button("More actions").click()
    await tight.menu("Delete…")
    await tight.dialog().waitFor()
    await tight.page.waitForTimeout(200)
    const top = async () => {
      await tight.page.waitForTimeout(300)
      return tight.dialog().evaluate((e) => e.scrollTop)
    }
    assert.equal(await top(), 0)
    await tight.page.keyboard.press("PageDown")
    assert.ok((await top()) > 40)
    await tight.page.keyboard.press("Tab")
    assert.equal(await tight.focused(), "Cancel")
    await tight.page.keyboard.press("Home")
    assert.equal(await top(), 0)
  },

  async "a draft on a small phone leaves room for the buttons"() {
    const { page } = await open("theme=dark&page=read&item=n4k7wq2xbt&version=draft", [360, 800])
    for (const width of [320, 352, 360, 375, 390, 414, 430, 699]) {
      await page.setViewportSize({ width, height: 800 })
      const gap = await page.evaluate(() => {
        const box = (e) => e.getBoundingClientRect()
        const manage = box([...document.querySelectorAll("a")].find((e) => e.text === "Manage"))
        const parts = [...document.querySelectorAll("header p span")].map(box)
        const beside = parts.filter(
          (b) => b.width && b.bottom > manage.top && b.top < manage.bottom,
        )
        return Math.min(...beside.map((b) => manage.left - b.right), 99)
      })
      assert.ok(gap >= 8, `${width}: ${gap}`)
    }
  },

  async "no page claims anything without an answer from the server"() {
    for (const page of ["library", "settings", "public", "read&item=c9f3hm8rza"]) {
      const offline = await open(`theme=light&state=offline&page=${page}`)
      await offline.button("Try again").waitFor()
      const text = await offline.page.locator("main").innerText()
      assert.match(text, /can’t be reached/)
      assert.doesNotMatch(text, /working|token|CSS Grid/i, page)
      const loading = await open(`theme=light&state=loading&page=${page}`)
      await loading.page.getByRole("status", { name: "Loading" }).first().waitFor()
      assert.doesNotMatch(await loading.page.locator("main").innerText(), /working|MB|Revoke/, page)
    }
  },

  async "settings and the public list do not jump when loading is over"() {
    await pool(
      3,
      ["settings", "public"].flatMap((name) => [390, 768, 1440].map((width) => [name, width])),
      async ([name, width]) => {
        const places = async (state) => {
          const { page } = await open(`theme=light&page=${name}${state}`, [width, 900])
          return page.evaluate(() => {
            const heads = [...document.querySelectorAll("main h1, main section > div:first-child")]
            const card = document.querySelector("main [aria-label=Loading] > div, main ul > li")
            const next = card.nextElementSibling
            return [...heads, card, next].map((e) => Math.round(e.getBoundingClientRect().top))
          })
        }
        const [before, after] = [await places("&state=loading"), await places("")]
        // Permissions and summaries can need more lines, which nobody knows before.
        const all = name === "public" && width === 390 ? after.length - 1 : after.length
        for (let i = 0; i < all; i++)
          assert.ok(
            Math.abs(before[i] - after[i]) <= (width === 390 ? 22 : 1),
            `${name} ${width}: ${before} / ${after}`,
          )
      },
    )
  },

  async "a title fits on a phone, and buttons stand level"() {
    const { page } = await open("theme=light&page=read&item=t6p1vd5jke", [390, 844])
    assert.ok(await page.locator("h1").evaluate((e) => e.scrollHeight <= e.clientHeight + 1))
    assert.ok(await page.locator("h1").evaluate((e) => e.scrollWidth <= e.clientWidth))
    const small = await open("theme=light&detail&item=t6p1vd5jke&version=4", [320, 568])
    await small.page.getByRole("link", { name: "Open v4" }).waitFor()
    assert.match(await small.page.locator("[data-heading] + div").innerText(), /Open v4/)
    const clip = await small.page
      .getByRole("link", { name: "Open v4" })
      .evaluate((e) => getComputedStyle(e).backgroundClip)
    assert.equal(clip, "border-box")
  },

  async "under the pointer is not the same as selected, and stays readable"() {
    for (const theme of ["light", "dark"]) {
      const { page } = await open(`theme=${theme}`)
      const color = (locator) => locator.evaluate((e) => getComputedStyle(e).backgroundColor)
      const row = page.locator("[data-item]").nth(3)
      await row.hover()
      const [hover, selected] = [
        await color(row),
        await color(page.locator("[data-item][aria-current]")),
      ]
      const main = page.getByRole("link", { name: "Open", exact: true })
      await main.hover()
      await page.waitForTimeout(300)
      const pressed = await color(main)
      const [apart, readable] = await page.evaluate(
        ([hover, selected, pressed]) => {
          const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
          const light = (color) => {
            c.fillStyle = color
            c.fillRect(0, 0, 1, 1)
            const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data]
              .map((x) => x / 255)
              .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
          }
          const ratio = (a, b) => {
            const [x, y] = [light(a), light(b)].sort((m, n) => n - m)
            return (x + 0.05) / (y + 0.05)
          }
          return [ratio(hover, selected), ratio("#fff", pressed)]
        },
        [hover, selected, pressed],
      )
      assert.ok(apart >= 1.09, `${theme}: ${hover} and ${selected}, ${apart}`)
      assert.ok(readable >= 4.5, `${theme}: ${pressed}, ${readable}`)
    }
  },

  async "the version on the screen keeps a link of its own"() {
    const { page, button } = await open("theme=light&page=read&item=c9f3hm8rza&state=update")
    await button("Copy latest link").waitFor()
    await page.getByRole("link", { name: /^Open v5/ }).click()
    await page.getByRole("link", { name: "See the latest, v6" }).waitFor()
    await button("Copy v5 link").waitFor()
  },

  async "with text twice as large, everything can be read and used"() {
    for (const [width, height] of [
      [195, 422],
      [160, 422],
    ]) {
      const what = `${width}`
      const { page, button, dialog } = await open("theme=light", [width, height])
      await page.getByRole("searchbox").fill("css")
      assert.ok((await page.getByRole("searchbox").boundingBox()).width >= 55, what)
      await button("Thumbnails").click()
      await button("List").click()
      assert.equal(await page.getByRole("searchbox").inputValue(), "css")
      await page.goto(`${url}#theme=light&item=t6p1vd5jke&detail`)
      await page.reload()
      await page.getByRole("combobox").click()
      await page.getByRole("option", { name: /^Private/ }).click()
      await button("Stop sharing").click()
      await dialog().waitFor({ state: "detached" })
      await page.getByRole("combobox").click()
      await page.getByRole("option", { name: /^Public/ }).click()
      const names = dialog().locator("li [title]")
      await names.first().waitFor()
      const widths = await names.evaluateAll((all) => all.map((e) => e.offsetWidth))
      assert.ok(Math.min(...widths) >= 60, `${what}: ${widths}`)
      const list = dialog().locator("ul")
      assert.ok(await list.evaluate((e) => e.scrollWidth <= e.clientWidth), what)
      const settings = await open("theme=light&page=settings", [width, height])
      const token = settings.page.getByText("Claude Code on MacBook")
      assert.ok((await token.boundingBox()).width >= 60, what)
      await page.close()
    }
  },

  async "a permission is clear of the fade when the keyboard is on it"() {
    for (const size of [
      [720, 450],
      [512, 384],
    ]) {
      const { page, button } = await open("theme=light&page=settings", size)
      await button("New token").click()
      await page.getByLabel("Name").focus()
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press("Tab")
        await page.waitForTimeout(60)
        const [bottom, end, more] = await page.evaluate(() => {
          const box = document.querySelector("[role=dialog] .overflow-y-auto")
          const line = document.activeElement.closest("[data-slot=field]")
          return [
            line?.getBoundingClientRect().bottom ?? 0,
            box.getBoundingClientRect().bottom,
            box.scrollHeight - box.scrollTop - box.clientHeight > 1,
          ]
        })
        assert.ok(!more || bottom <= end - 31, `${size} ${i}: ${bottom} of ${end}`)
      }
    }
  },

  async "a draft stays on one line in the list"() {
    for (const width of [700, 768, 850, 900, 950, 1024, 1100, 1440]) {
      const { page } = await open("theme=light", [width, 700])
      const heights = await page
        .locator("[data-item]")
        .evaluateAll((rows) => rows.map((row) => row.offsetHeight))
      assert.equal(new Set(heights).size, 1, `${width}: ${heights}`)
      await page.close()
    }
  },

  async "nothing leaves its row when it is twice as large"() {
    for (const options of ["", "view=grid"]) {
      for (const width of [160, 195, 250]) {
        const { page } = await open(`theme=light&${options}`, [width, 700])
        const out = await page.evaluate(() =>
          [...document.querySelectorAll("[data-item]")].flatMap((row) => {
            const { right } = row.getBoundingClientRect()
            return [...row.querySelectorAll("span")]
              .filter((e) => !e.closest(".truncate") || e.matches(".truncate"))
              .filter((e) => e.getBoundingClientRect().right > right + 1)
              .map((e) => e.textContent)
          }),
        )
        assert.deepEqual(out, [], `${options} ${width}`)
        await page.close()
      }
    }
  },

  async "nothing jumps when loading is over"() {
    await pool(
      3,
      ["list", "grid"].flatMap((view) => [390, 768, 1024, 1440].map((width) => [view, width])),
      async ([view, width]) => {
        const places = async (state) => {
          const { page } = await open(`theme=light&view=${view}${state}`, [width, 900])
          const found = await page.evaluate(() => {
            const top = (e) => e?.checkVisibility() && Math.round(e.getBoundingClientRect().top)
            const rows = document.querySelector("[aria-label=Loading] > div, [data-item]")
            const all = rows.matches("[data-item]") ? rows.closest("ul") : rows
            const picture = document.querySelector(
              "[aria-label='Selected item'] .overflow-hidden.rounded-lg.border",
            )
            return { rows: [...all.children].slice(0, 3).map(top), picture: top(picture) }
          })
          await page.close()
          return found
        }
        const [before, after] = [await places("&state=loading"), await places("")]
        const what = `${view} ${width}: ${JSON.stringify([before, after])}`
        assert.equal(before.picture, after.picture, what)
        // How many lines a title and a date need in a narrow column is not known before.
        const slack = view === "grid" && width < 1024 ? 20 : 1
        before.rows.forEach((top, i) => assert.ok(Math.abs(top - after.rows[i]) <= slack, what))
      },
    )
  },

  async "nothing sticks out at any width"() {
    await pool(
      4,
      [320, 390, 640, 699, 700, 768, 1024, 1440].flatMap((width) =>
        [
          "",
          "view=grid",
          "detail&item=n4k7wq2xbt",
          "page=settings",
          "page=public",
          "page=read&item=c9f3hm8rza",
          "page=read&item=d8m2ua7vxr",
          "state=long&view=grid&detail&item=c9f3hm8rza",
          "state=long&page=public",
          "state=long&page=read&item=c9f3hm8rza",
          "view=grid&item=n4k7wq2xbt&version=draft",
          "state=maintenance,behind,damaged,pending",
          "state=maintenance&page=public",
        ].map((options) => [width, options]),
      ),
      async ([width, options]) => {
        const { page } = await open(`theme=light&${options}`, [width, 800])
        const wide = await page.evaluate(() =>
          [...document.querySelectorAll("body *")]
            .filter((e) => {
              const box = e.getBoundingClientRect()
              if (!box.width || e.closest(".sr-only,[data-sonner-toaster]")) return false
              const pane = e.closest("article")?.getBoundingClientRect()
              if (pane && (box.right > pane.right + 1 || box.left < pane.left - 1)) return true
              return box.right > innerWidth + 1 || box.left < -1
            })
            .map((e) => `${e.tagName}.${e.className}`.slice(0, 80)),
        )
        if (wide.length && !options.includes("read"))
          problems.push(`${width} ${options}: ${wide[0]}`)
        await page.close()
      },
    )
  },

  async "buttons are big enough for a finger"() {
    await Promise.all(
      [
        "",
        "detail&item=c9f3hm8rza",
        "page=settings",
        "page=public",
        "page=read&item=c9f3hm8rza",
      ].map(async (options) => {
        const { page } = await open(`theme=light&${options}`, [390, 844])
        const small = await page.evaluate(() =>
          [...document.querySelectorAll("button, a, [role=combobox]")]
            .map((e) => {
              const { width, height } = e.getBoundingClientRect()
              // Some links reach further than what is seen of them.
              const more = getComputedStyle(e, "::after")
              const reach = more.position === "absolute" ? more : {}
              const box = {
                width: Math.max(width, parseFloat(reach.width) || 0),
                height: Math.max(height, parseFloat(reach.height) || 0),
              }
              return { box, name: e.ariaLabel || e.textContent }
            })
            .filter(({ box }) => box.width && (box.height < 40 || box.width < 40))
            .map(({ box, name }) => `${name}: ${box.width} x ${box.height}`),
        )
        assert.deepEqual(small, [], options)
      }),
    )
  },

  async contrast() {
    for (const theme of ["light", "dark"]) {
      const { page } = await open(`theme=${theme}`)
      const low = await page.evaluate(() => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 })
        const c = canvas.getContext("2d", { willReadFrequently: true })
        const value = (name) => getComputedStyle(document.body).getPropertyValue(`--${name}`)
        const light = (...names) => {
          c.clearRect(0, 0, 1, 1)
          for (const name of names) {
            c.fillStyle = value(name)
            c.fillRect(0, 0, 1, 1)
          }
          const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data]
            .map((x) => x / 255)
            .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const ratio = (front, back) => {
          const [a, b] = [light(back, front), light(back)].sort((x, y) => y - x)
          return (a + 0.05) / (b + 0.05)
        }
        const pairs = [
          ["primary-foreground", "primary", 4.5],
          ["destructive-foreground", "destructive", 4.5],
          ["destructive", "popover", 4.5],
          ["destructive-foreground", "destructive-hover", 4.5],
          ["foreground", "warning-surface", 4.5],
          ...["background", "side", "muted", "accent", "popover"].map((b) => [
            "muted-foreground",
            b,
            4.5,
          ]),
          ...["background", "side", "accent"].map((b) => ["brand", b, 4.5]),
          ...["background", "side", "accent"].map((b) => ["ring", b, 3]),
          // Not the edges of fields: a label, an icon or a sign for a menu says what they are.
        ]
        return pairs
          .map(([front, back, least]) => ({ front, back, least, got: ratio(front, back) }))
          .filter(({ got, least }) => got < least)
          .map(({ front, back, got }) => `${front} on ${back}: ${got.toFixed(2)}`)
      })
      assert.deepEqual(low, [], theme)
    }
  },
}

// "node check.mjs 1/2" runs the first half only, so that the halves can run side by side. Anything
// else picks the checks with these words in their name.
const [, part = 1, parts = 1] = process.argv[2]?.match(/^(\d+)\/(\d+)$/) ?? []
const words = part === 1 && parts === 1 ? (process.argv[2] ?? "") : ""
const mine = Object.entries(checks).filter(
  ([name], i) => name.includes(words) && i % parts === part - 1,
)
const results = await pool(6, mine, async ([name, run]) => {
  try {
    await run()
    return `ok    ${name}`
  } catch (error) {
    process.exitCode = 1
    return `FAIL  ${name}\n${error.message.slice(0, 900)}`
  }
})
console.log(results.join("\n"))
if (problems.length) {
  process.exitCode = 1
  console.log("Problems:", [...new Set(problems)])
}
await browser.close()
