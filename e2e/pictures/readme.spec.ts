// Takes the pictures in the README, of a library with the sample pages below.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SITE_ORIGIN, test } from "../support/keepstuff.ts";

const IMAGES = join(import.meta.dirname, "../../docs/images");
const CSS = `*{box-sizing:border-box}body{margin:0;background:#fffdf8;color:#1b1b2f;font:16px/1.6 Inter,system-ui,sans-serif}
main{max-width:900px;margin:0 auto;padding:40px 24px}h1{font-size:34px;line-height:1.15;letter-spacing:-.045em;margin:0 0 8px}
.lead{color:#4b5068;margin:0 0 20px}.card{background:#fff;border:1px solid #e9e6dd;border-radius:14px;padding:24px}
h2{font-size:20px;letter-spacing:-.02em;margin:28px 0 8px}.note{color:#4b5068;font-size:14px;margin:16px 0 0}code,pre{font:14px/1.7 ui-monospace,Menlo,monospace}pre{margin:16px 0 0}
label{font-size:15px;margin-right:24px}input{accent-color:#2f6fe0;vertical-align:middle;width:130px}svg{display:block;width:100%}svg text{font:600 14px Inter,system-ui,sans-serif;fill:#1b1b2f}
@media(max-width:600px){main{padding:36px 22px}}`;
/** A whole page. */
const html = (title: string, lead: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>${CSS}</style><main><h1>${title}</h1><p class="lead">${lead}</p>${body}</main></html>`;

const B = "#4a7de0",
  G = "#2f9467",
  O = "#cc7529",
  P = "#a94fc0";
const grid = `<div class="card"><label>Columns <input id="c" type="range" min="2" max="6" value="4"></label><label>Gap <input id="g" type="range" min="0" max="30" value="12"></label>
<div id="b" style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:16px">${[B, G, O, B, G, O, B].map((c, i) => `<div style="background:${c};color:#fff;font-weight:600;border-radius:6px;padding:24px 0;text-align:center${i ? "" : ";grid-column:span 2"}">${i + 1}</div>`).join("")}</div>
<pre id="o">grid-template-columns: repeat(4, 1fr);\ngap: 12px;</pre></div><p class="note">The first box spans two columns. All the others take the next free cell.</p><h2>How it works</h2><p>Each column gets one share of the room that is left once the gaps are taken away.</p>
<script>const s=()=>{b.style.gridTemplateColumns="repeat("+c.value+",1fr)";b.style.gap=g.value+"px";o.textContent="grid-template-columns: repeat("+c.value+", 1fr);\\ngap: "+g.value+"px;"};c.oninput=g.oninput=s</script>`;
const bar = (name: string, x: number, w: number, c: string) =>
  `<div style="display:flex;align-items:center;margin:7px 0"><code style="width:120px;font-size:12px">${name}</code><div style="flex:1;background:#efede6;height:18px;border-radius:3px"><div style="margin-left:${x}%;width:${w}%;background:${c};height:18px;border-radius:3px"></div></div></div>`;
const fonts = `<div class="card"><label>Connection <input type="range" value="20"></label><b>8 Mbit/s</b><div style="margin-top:14px">${bar("index.html", 0, 7, B)}${bar("styles.css", 7, 10, P)}${bar("inter.woff2", 17, 19, O)}${bar("app.js", 7, 23, B)}${bar("hero.avif", 7, 44, G)}${bar("photo-1.avif", 30, 27, G)}${bar("photo-2.avif", 30, 32, G)}</div><p style="margin:14px 0 0">First paint waits for the stylesheet: <b>278 ms</b>. The font is only found after that, so text appears in Inter at <b>582 ms</b>.</p></div><h2>What helps</h2><p>Preload the font, and give every picture its size.</p>`;
const arrow = (x1: number, y1: number, x2: number, y2: number, c: string, text: string) => {
  const d = x2 > x1 ? -1 : 1;
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="2.5"/><path d="M${x2} ${y2}l${14 * d} -9v14z" fill="${c}"/><text x="400" y="${(y1 + y2) / 2 - 12}" text-anchor="middle" style="font:13px ui-monospace,Menlo,monospace">${text}</text>`;
};
const tcp = `<div class="card"><svg viewBox="0 0 800 400"><text x="140" y="22" text-anchor="middle">Browser</text><text x="660" y="22" text-anchor="middle">Server</text><path d="M140 40V390M660 40V390" stroke="#c9c6bc" stroke-width="2"/>${arrow(140, 75, 658, 130, B, "SYN seq=100")}${arrow(660, 165, 142, 220, O, "SYN-ACK seq=300 ack=101")}${arrow(140, 255, 658, 310, G, "ACK ack=301")}</svg></div><h2>Why three?</h2><p>Both sides have to know that the other one hears them.</p>`;
// The ratio is worked out here, so that the page tells the truth.
const light = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (one: string, other: string) => {
  const [a = 0, b = 0] = [light(one), light(other)].sort((x, y) => y - x);
  return Math.floor(((a + 0.05) / (b + 0.05)) * 10) / 10;
};
const colors = `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px">${(
  [
    ["#f5d565", "#1b1b2f"],
    ["#2f6fe0", "#ffffff"],
    ["#207a50", "#ffffff"],
    ["#f5b0cb", "#1b1b2f"],
    ["#a63d31", "#ffffff"],
    ["#a2e2e6", "#1b1b2f"],
    ["#5d3fa8", "#ffffff"],
    ["#e5d8b0", "#1b1b2f"],
  ] as const
)
  .map(([b, f]) => {
    const r = ratio(b, f);
    return `<div style="background:${b};color:${f};border-radius:10px;padding:22px"><b style="font-size:20px">Aa</b><div style="font-size:14px;margin-top:22px">${r} : 1 · ${r >= 7 ? "AAA" : "AA"}</div></div>`;
  })
  .join(
    "",
  )}</div><p class="note">The ratio compares the brightness of text and background. It runs from 1 : 1 to 21 : 1.</p><h2>How to read the numbers</h2><p>Body text needs at least 4.5 : 1, which is AA. From 7 : 1 on it is AAA, and easy to read for nearly everyone.</p>`;
const N = [3, 7, 11, 14, 19, 23, 28, 31, 36, 42, 47, 55, 61, 68, 74];
const look = (title: string, lo: number, hi: number, at: number, c: string) =>
  `<b style="font-size:14px">${title}</b><div style="display:grid;grid-template-columns:repeat(15,1fr);gap:5px;margin:8px 0 20px">${N.map((n, i) => `<span style="border:1px solid #e9e6dd;border-radius:5px;text-align:center;padding:5px 0;font-size:13px;font-weight:600;${i === at ? `background:${c};color:#fff` : i < lo || i > hi ? "color:#b9b7b0" : ""}">${n}</span>`).join("")}</div>`;
const search = `<div class="card" style="padding-bottom:4px">${look("Look 1: 31 is too small", 0, 14, 7, O)}${look("Look 2: 55 is too big", 8, 14, 11, O)}${look("Look 3: 42 is it", 8, 10, 9, G)}</div><p class="note">Orange is the number being looked at, and green is the one we want. Faded numbers are ruled out.</p><h2>Why it is fast</h2><p>Every look rules out half of what is left. A million numbers take at most 20 looks.</p>`;
const kana = `<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px">${[..."あいうえおかきくけこさしすせそ"].map((k) => `<div style="background:#fff;border:1px solid #e9e6dd;border-radius:10px;text-align:center;padding:26px 0;font-size:24px;font-weight:600">${k}</div>`).join("")}</div><p class="note">Tap a card to see how it is read, and tap it again to turn it back.</p><h2>How to practice</h2><p>Say the sound aloud before you turn the card. Go through one row a day, and start with the row from the day before.</p>`;
const room = (name: string, inside: string) =>
  `<div class="card"><svg viewBox="0 0 360 230"><rect x="10" y="10" width="340" height="210" fill="#fff" stroke="#1b1b2f" stroke-width="4"/>${inside}</svg><p style="text-align:center;font-weight:600;margin:12px 0 0">${name}</p></div>`;
const box = (x: number, y: number, w: number, h: number, c: string, t = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}" rx="2"/><text x="${x + w / 2}" y="${y + h / 2 + 5}" text-anchor="middle" style="font-size:12px">${t}</text>`;
const table = (x: number, y: number) =>
  `<circle cx="${x}" cy="${y}" r="48" fill="#f5e1cf"/><circle cx="${x}" cy="${y}" r="24" fill="#7fb894"/><text x="${x}" y="${y + 4}" text-anchor="middle" style="font-size:12px">Table</text>`;
const living = `<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">${room("Layout A", box(110, 14, 130, 12, "#bbb") + box(296, 30, 48, 76, "#cf97da", "Desk") + table(175, 112) + box(115, 176, 122, 38, "#93b2ec", "Sofa"))}${room("Layout B", box(16, 60, 44, 112, "#93b2ec", "Sofa") + table(124, 114) + box(334, 38, 12, 112, "#bbb") + box(222, 184, 112, 32, "#cf97da", "Desk"))}</div><h2>Which one to choose</h2><p>Layout A keeps the way to the window free. Layout B has light from the side at the desk.</p>`;
const line = (f: (y: number) => number) =>
  Array.from(
    { length: 31 },
    (_, y) => `${y ? "L" : "M"}${80 + y * 21} ${(350 - ((f(y) - 1000) / 4743) * 270).toFixed(1)}`,
  ).join("");
const interest = `<div class="card"><svg viewBox="0 0 800 380"><path d="M80 120H710M80 235H710M80 350H710" stroke="#ece9e0" stroke-width="2"/><path d="${line((y) => 1000 * 1.06 ** y)}" fill="none" stroke="${B}" stroke-width="3.5"/><path d="${line((y) => 1000 + 60 * y)}" fill="none" stroke="${O}" stroke-width="3.5"/><text x="560" y="130" text-anchor="end">Compound: 5,743</text><text x="690" y="300" text-anchor="end">Simple: 2,800</text></svg></div><h2>Where the difference comes from</h2><p>With compound interest, each year also earns on what the years before have earned.</p>`;
const wave = (y: number, c: string, f: (x: number) => number) =>
  `<path d="M70 ${y}H730" stroke="#ece9e0" stroke-width="2"/><path d="${Array.from({ length: 331 }, (_, i) => `${i ? "L" : "M"}${70 + i * 2} ${(y - f(i * 2)).toFixed(1)}`).join("")}" fill="none" stroke="${c}" stroke-width="3.5"/>`;
const one = (x: number) => 24 * Math.sin(x / 20),
  two = (x: number) => 20 * Math.sin(x / 16.5);
const sound = `<div class="card"><svg viewBox="0 0 800 380">${wave(60, B, one)}${wave(145, O, two)}${wave(265, G, (x) => one(x) + two(x))}</svg></div><h2>What you hear</h2><p>The two tones drift apart and meet again, so the sum swells and fades. These are beats.</p>`;

// The last one is the newest, and stands first.
const PAGES: [
  title: string,
  lead: string,
  summary: string,
  tags: string[],
  to: "public" | "link" | "private",
  body: string,
][] = [
  [
    "How sound waves add up",
    "Two tones, and what the ear hears when both play at once.",
    "Two tones and their sum.",
    ["physics", "diagram"],
    "public",
    sound,
  ],
  [
    "Compound interest, year by year",
    "What 1,000 becomes in 30 years at 6 percent.",
    "Compound and simple interest side by side.",
    ["money"],
    "link",
    interest,
  ],
  [
    "Living room layout",
    "Two ways to fit a sofa, a table and a desk into one small room.",
    "Two layouts for one room.",
    ["home"],
    "private",
    living,
  ],
  [
    "Kana flash cards",
    "The first fifteen hiragana. Turn a card to check yourself.",
    "Hiragana to practice.",
    ["japanese", "learning"],
    "link",
    kana,
  ],
  [
    "Binary search, one guess at a time",
    "Find 42 among 15 sorted numbers in at most four looks.",
    "Every look of a binary search.",
    ["algorithms", "diagram"],
    "public",
    search,
  ],
  [
    "Readable color pairs",
    "Eight pairs from one palette, with the contrast ratio that WCAG asks for.",
    "Color pairs with enough contrast.",
    ["accessibility", "design"],
    "private",
    colors,
  ],
  [
    "TCP handshake, step by step",
    "How a browser and a server agree to talk, in three messages.",
    "The three messages that open a connection.",
    ["network", "diagram"],
    "public",
    tcp,
  ],
  [
    "How web fonts and images load",
    "Change the connection speed and see what holds back the first paint.",
    "What a page waits for.",
    ["performance", "tutorial"],
    "link",
    fonts,
  ],
  [
    "CSS Grid playground",
    "Change the columns and the gap, and read the CSS that makes the layout.",
    "Move the sliders and read the CSS that makes the layout.",
    ["css", "tutorial"],
    "public",
    grid,
  ],
];

test("README pictures", async ({ browser, cli, folder }) => {
  test.setTimeout(120_000);
  // As large as the real thumbnails, which need a browser of Cloudflare.
  const camera = await browser.newPage({ viewport: { width: 900, height: 576 }, locale: "en-US" });
  const pictures = new Map<string, Buffer>();
  let newest = "";
  for (const [i, [title, lead, summary, tags, to, body]] of PAGES.entries()) {
    const path = join(folder, `sample-${i}.html`);
    await writeFile(path, html(title, lead, body));
    const { id } = await cli.create(
      path,
      "--summary",
      summary,
      ...tags.flatMap((tag) => ["--tag", tag]),
    );
    if (title.startsWith("CSS")) await cli.publish(id, path, 1);
    if (to !== "private") await cli.share(id, to, title.startsWith("CSS") ? 2 : 1);
    await camera.setContent(html(title, lead, body));
    pictures.set(id, await camera.screenshot({ type: "png" }));
    newest = id;
  }
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await browser.newPage({
      colorScheme,
      deviceScaleFactor: 2,
      viewport: { width: 1280, height: 800 },
      locale: "en-US",
    });
    await page.route("**/admin/api/items?*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      for (const item of json.items ?? [])
        item.thumbnailUrl = `${SITE_ORIGIN}/admin/api/items/${item.id}/thumbnails/one.webp`;
      await route.fulfill({ response, json });
    });
    await page.route("**/thumbnails/one.webp", (route) =>
      route.fulfill({
        contentType: "image/png",
        body: pictures.get(route.request().url().split("/").at(-3) ?? "") ?? "",
      }),
    );
    await page.goto(`/artifact/${newest}`);
    await page.getByRole("button", { name: "Thumbnails" }).click();
    // What is new in this installation is nothing for the README.
    await page.getByRole("button", { name: /^Inbox/ }).click();
    await page.getByRole("dialog").waitFor();
    await page.waitForTimeout(500);
    await page.mouse.move(1270, 790);
    await page.goto(`/artifact/${newest}`);
    await page.mouse.move(1270, 790);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${IMAGES}/library-${colorScheme}.png` });
  }
});
