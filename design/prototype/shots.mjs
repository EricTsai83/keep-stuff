// Saves a screenshot of every page and state to out/shots, to look at after a change.
import { homedir } from "node:os"
import { chromium } from "playwright-core"

const cache = `${homedir()}/Library/Caches/ms-playwright`
export const executablePath =
  process.env.CHROMIUM ??
  `${cache}/chromium_headless_shell-1260/chrome-headless-shell-mac-arm64/chrome-headless-shell`
const url = `file://${import.meta.dirname}/out/index.html`

const wide = [1440, 900]
const phone = [390, 844]
const SHOTS = [
  ["list-light", wide, "theme=light&item=c9f3hm8rza"],
  ["list-dark", wide, "theme=dark&item=c9f3hm8rza"],
  ["grid-light", wide, "theme=light&view=grid&item=k7b5yw9cfh"],
  ["grid-dark", wide, "theme=dark&view=grid&item=k7b5yw9cfh"],
  ["draft-dark", wide, "theme=dark&item=m3v7xe2qgk"],
  ["tablet-list", [768, 1024], "theme=light&item=t6p1vd5jke"],
  ["tablet-grid", [768, 1024], "theme=dark&view=grid&item=t6p1vd5jke"],
  ["zoom-grid", [720, 450], "theme=light&view=grid&item=c9f3hm8rza"],
  ["phone-list", phone, "theme=light"],
  ["phone-grid", phone, "theme=dark&view=grid"],
  ["phone-item", phone, "theme=light&item=t6p1vd5jke&detail"],
  ["phone-settings", phone, "theme=dark&page=settings"],
  ["phone-public", phone, "theme=light&page=public"],
  ["phone-reader", phone, "theme=light&page=read&item=t6p1vd5jke"],
  ["settings-light", wide, "theme=light&page=settings"],
  ["settings-dark", wide, "theme=dark&page=settings&state=maintenance"],
  ["public-light", wide, "theme=light&page=public"],
  ["public-dark", wide, "theme=dark&page=public"],
  ["reader-dark", wide, "theme=dark&page=read&item=c9f3hm8rza&state=update"],
  ["empty", wide, "theme=light&state=empty"],
  ["loading", wide, "theme=dark&state=loading"],
  ["offline", wide, "theme=light&state=offline"],
  ["withdrawn", wide, "theme=light&page=read&item=none"],
  ["select", wide, "theme=light&item=c9f3hm8rza", (p) => p.getByRole("combobox").click()],
  [
    "older",
    wide,
    "theme=dark&item=c9f3hm8rza",
    (p) => p.getByRole("button", { name: /^v3/ }).click(),
  ],
  [
    "filter",
    wide,
    "theme=light&view=grid",
    (p) => p.getByRole("button", { name: /^Show/ }).click(),
  ],
  ["nothing", wide, "theme=light", (p) => p.getByRole("searchbox").fill("postgres")],
  [
    "share",
    wide,
    "theme=dark&item=k7b5yw9cfh",
    async (p) => {
      await p.getByRole("combobox").click()
      await p.getByRole("option", { name: /^Public/ }).click()
    },
  ],
  [
    "delete",
    phone,
    "theme=light&item=n4k7wq2xbt&detail",
    async (p) => {
      await p.getByRole("button", { name: "More actions" }).click()
      await p.getByRole("menuitem", { name: "Delete…" }).click()
    },
  ],
  [
    "token",
    wide,
    "theme=light&page=settings",
    (p) => p.getByRole("button", { name: "New token" }).click(),
  ],
  [
    "token-phone",
    phone,
    "theme=dark&page=settings",
    (p) => p.getByRole("button", { name: "New token" }).click(),
  ],
  ["small-list", [1024, 768], "theme=light&item=c9f3hm8rza"],
  [
    "secret",
    phone,
    "theme=light&page=settings",
    async (p) => {
      await p.getByRole("button", { name: "New token" }).click()
      await p.getByLabel("Name").fill("Phone")
      await p.getByRole("button", { name: "Create token" }).click()
      await p.getByRole("button", { name: "Copy token" }).waitFor()
    },
  ],
  [
    "first-share",
    wide,
    "theme=light&item=t6p1vd5jke",
    async (p) => {
      await p.getByRole("combobox").click()
      await p.getByRole("option", { name: /^Private/ }).click()
      await p.getByRole("button", { name: "Stop sharing" }).click()
      await p.getByRole("alertdialog").waitFor({ state: "detached" })
      await p.getByRole("combobox").click()
      await p.getByRole("option", { name: /^Link/ }).click()
    },
  ],
  ["problems", wide, "theme=dark&page=settings&state=damaged,pending,backup,cleanup"],
  [
    "gaps",
    wide,
    "theme=light&page=settings&state=maintenance,gaps",
    async (p) => {
      await p.getByRole("button", { name: "Start rebuild" }).click()
      await p.getByText("Finished, but").waitFor()
    },
  ],
  ["reader-old", wide, "theme=light&page=read&item=c9f3hm8rza&version=3"],
  ["phone-reader-long", phone, "theme=light&page=read&item=n4k7wq2xbt"],
  ["phone-320", [320, 640], "theme=light&item=n4k7wq2xbt"],
  ["reason", wide, "theme=light", (p) => p.getByRole("searchbox").fill("diagram")],
  ["long", wide, "theme=light&state=long&item=c9f3hm8rza"],
  ["long-phone", phone, "theme=dark&state=long&item=c9f3hm8rza&detail"],
  ["long-public", wide, "theme=light&state=long&page=public"],
  ["draft-grid", [768, 1024], "theme=dark&view=grid&item=n4k7wq2xbt&version=draft"],
  [
    "restore",
    wide,
    "theme=light&item=c9f3hm8rza&version=3",
    (p) => p.getByRole("button", { name: "Restore…" }).click(),
  ],
  [
    "toast",
    wide,
    "theme=dark&item=k7b5yw9cfh",
    async (p) => {
      await p.getByRole("combobox").click()
      await p.getByRole("option", { name: /^Public/ }).click()
      await p.getByRole("button", { name: "Make public" }).click()
      await p.getByText("Public now").waitFor()
    },
  ],
  ["unlisted", wide, "theme=light&item=c9f3hm8rza", (p) => p.getByRole("searchbox").fill("binary")],
  ["phone-old", phone, "theme=light&item=c9f3hm8rza&version=3&detail"],
  ["phone-320-item", [320, 640], "theme=dark&item=t6p1vd5jke&detail"],
  ["phone-320-grid", [320, 640], "theme=light&view=grid"],
  ["notices", [512, 384], "theme=light&state=maintenance,behind,damaged,pending"],
  [
    "delete-draft",
    wide,
    "theme=light&item=n4k7wq2xbt",
    async (p) => {
      await p.getByRole("button", { name: "More actions" }).click()
      await p.getByRole("menuitem", { name: "Delete…" }).click()
    },
  ],
  ["closed", wide, "theme=dark&page=public&state=maintenance"],
  ["reader-320", [320, 640], "theme=light&page=read&item=n4k7wq2xbt"],
  ["grid-old", [1024, 768], "theme=light&view=grid&item=t6p1vd5jke&version=8"],
  [
    "forced",
    [1024, 768],
    "theme=light&item=t6p1vd5jke",
    (p) => p.emulateMedia({ forcedColors: "active" }),
  ],
  [
    "lost-token",
    phone,
    "theme=light&page=settings",
    async (p) => {
      await p.getByRole("button", { name: "New token" }).click()
      await p.getByLabel("Name").fill("Phone")
      await p.getByRole("button", { name: "Create token" }).click()
      await p.getByRole("button", { name: "Done" }).click()
    },
  ],
  ["unknown", [1024, 768], "theme=light&item=c9f3hm8rza&version=99"],
  [
    "conflict",
    wide,
    "theme=light&item=c9f3hm8rza&state=conflict&version=3",
    async (p) => {
      await p.getByRole("button", { name: "Restore…" }).click()
      await p.getByRole("button", { name: "Publish as v6" }).click()
      await p.getByText("Nothing was changed").waitFor()
    },
  ],
  [
    "low-delete",
    [512, 384],
    "theme=light&detail&item=n4k7wq2xbt",
    async (p) => {
      await p.getByRole("button", { name: "More actions" }).click()
      await p.getByRole("menuitem", { name: "Delete…" }).click()
    },
  ],
  [
    "low-notices",
    [512, 384],
    "theme=light&state=maintenance,behind,damaged,pending",
    (p) => p.locator("summary").click(),
  ],
  [
    "toast-tablet",
    [768, 1024],
    "theme=light&item=n4k7wq2xbt",
    async (p) => {
      await p.getByRole("combobox").click()
      await p.getByRole("option", { name: /^Public/ }).click()
      await p.getByRole("button", { name: "Make public" }).click()
      await p.getByText("Public now").waitFor()
    },
  ],
  [
    "low-token",
    [720, 450],
    "theme=light&page=settings&state=fail",
    async (p) => {
      await p.getByRole("button", { name: "New token" }).click()
      await p.getByLabel("Name").fill("Laptop")
      await p.keyboard.press("Enter")
      await p.getByText("can’t be reached").waitFor()
    },
  ],
  [
    "grid-draft-older",
    [768, 1024],
    "theme=dark&view=grid&item=n4k7wq2xbt&version=1",
    async (p) => {
      await p.getByRole("button", { name: "Restore…" }).click()
      await p.getByRole("button", { name: "Publish as v3" }).click()
      await p.getByText("restored as v3").waitFor()
    },
  ],
  ["huge", [2560, 1300], "theme=light&item=c9f3hm8rza"],
]

if (import.meta.main) {
  const browser = await chromium.launch({ executablePath })
  // A few at a time, as too many at once make each other time out.
  const queue = SHOTS.values()
  const work = async () => {
    for (const [name, [width, height], options, act] of queue) {
      const page = await browser.newPage({ viewport: { width, height } })
      await page.goto(`${url}#${options}`)
      await page.waitForTimeout(300)
      await act?.(page)
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${import.meta.dirname}/out/shots/${name}.png` })
      await page.close()
    }
  }
  await Promise.all(Array.from({ length: 8 }, work))
  await browser.close()
}
