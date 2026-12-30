import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
const a = readdirSync("dist/assets"), get = (e) => readFileSync("dist/assets/" + a.find((f) => f.endsWith(e)), "utf8");
let h = readFileSync("dist/index.html", "utf8").replace(/<script type="module"[^>]*><\/script>/, "").replace(/<link rel="stylesheet" crossorigin[^>]*>/, "");
h = h.replace("</head>", () => `<style>${get(".css")}</style></head>`).replace("</body>", () => `<script type="module">${get(".js").replaceAll("</script", "<\\/script")}</script></body>`);
mkdirSync("out/shots", { recursive: true }); writeFileSync("out/index.html", h); console.log(a, Math.round(h.length / 1024) + " KB", "vh units in css:", (get(".css").match(/\d+[dsl]?v[hb]\b/g) ?? []).join());
// The thread preview adds its own base styles, so the app runs in its own document there.
const esc = h.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
writeFileSync("out/embed.html", `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>KeepStuff</title></head><body><iframe title="KeepStuff" style="display:block;width:100%;height:760px;border:1px solid var(--border);border-radius:10px;color-scheme:normal" srcdoc="${esc}"></iframe></body></html>`);
