import { chromium } from "playwright-core"; import { homedir } from "node:os";
const b = await chromium.launch({ executablePath: homedir() + "/Library/Caches/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-mac-arm64/chrome-headless-shell" });
const url = "file://" + import.meta.dirname + "/out/index.html", out = import.meta.dirname + "/out/shots/";
const p = await b.newPage({ viewport: { width: 1360, height: 850 } }); const errs = []; p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => ["error", "warning"].includes(m.type()) && errs.push(m.text()));
await p.goto(url + "#full&theme=light"); const h2 = () => p.locator("h2").first().textContent(), log = (...a) => console.log(...a);
await p.keyboard.press("/"); await p.keyboard.type("css"); log("search", await p.locator("main button[aria-current]").count(), await h2()); await p.getByRole("searchbox").fill("zzz"); log("empty", await p.getByText("Nothing found").isVisible()); await p.getByRole("searchbox").fill("");
await p.getByRole("button", { name: /Kana flash/ }).click(); log("select", await h2());
await p.getByRole("combobox", { name: "Who can view" }).click(); await p.waitForTimeout(300); await p.screenshot({ path: out + "light-select.png" }); await p.getByRole("option", { name: "Private" }).click();
await p.waitForTimeout(300); log("dialog", await p.getByRole("alertdialog").innerText()); await p.keyboard.press("Escape"); await p.waitForTimeout(300); log("after esc", await p.getByRole("combobox").innerText());
await p.getByRole("button", { name: "Restore" }).first().click(); await p.getByRole("button", { name: "Publish as v5" }).click(); await p.waitForTimeout(300); log("restored", (await p.locator("aside ol li").first().innerText()).replace(/\n/g, " "));
await p.getByRole("button", { name: "Switch to dark" }).click(); await p.mouse.move(700, 840); log("theme", await p.evaluate(() => document.body.dataset.ks));
await p.getByRole("button", { name: "Grid", exact: true }).click(); await p.getByRole("button", { name: "More actions" }).click(); await p.waitForTimeout(300); await p.screenshot({ path: out + "dark-menu.png" });
await p.getByRole("menuitem", { name: "Delete" }).click(); await p.waitForTimeout(400); await p.screenshot({ path: out + "dark-dialog.png" }); await p.getByRole("button", { name: "Delete" }).click(); await p.waitForTimeout(300); log("deleted", await p.getByText("8 items").isVisible(), "still listed", await p.getByRole("button", { name: /Kana flash/ }).count());
// contrast, measured on painted colours
for (const t of ["light", "dark"]) { const q = await b.newPage({ viewport: { width: 1360, height: 850 } }); await q.goto(url + "#full&theme=" + t); await q.reload(); log(t, JSON.stringify(await q.evaluate(() => {
  const c = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const lum = (d) => [0, 1, 2].map((i) => d[i] / 255).map((x) => (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [.2126, .7152, .0722][i], 0);
  const paint = (cols) => { c.clearRect(0, 0, 1, 1); for (const x of cols) { c.fillStyle = x; c.fillRect(0, 0, 1, 1); } return [...c.getImageData(0, 0, 1, 1).data]; };
  const v = (n) => getComputedStyle(document.body).getPropertyValue("--" + n);
  const k = (f, g) => { const [a, z] = [lum(paint([g, f])), lum(paint([g]))].sort((x, y) => y - x); return +((a + .05) / (z + .05)).toFixed(1); };
  return { button: k(v("primary-foreground"), v("primary")), mutedOnSide: k(v("muted-foreground"), v("side")), mutedOnSelected: k(v("muted-foreground"), v("accent")), draftOnSelected: k(v("primary"), v("accent")), draftOnSide: k(v("primary"), v("side")), text: k(v("foreground"), v("background")) };
}))); }
for (const [w, h] of [[390, 800], [728, 720]]) for (const v of ["list", "grid"]) { const m = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 }); await m.goto(url + `#full&theme=${v === "list" ? "light" : "dark"}&view=${v}`); await m.waitForTimeout(500); log(w, v, "overflow", await m.evaluate(() => document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll("header,main,section,aside")].some((e) => e.scrollWidth > e.clientWidth + 1))); await m.screenshot({ path: `${out}m-${w}-${v}.png` }); if (w === 390 && v === "list") { await m.getByRole("button", { name: /Kana flash/ }).click(); await m.waitForTimeout(400); await m.screenshot({ path: `${out}m-390-panel.png` }); } }
log("errors", errs); await b.close();
