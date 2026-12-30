import { increment } from "./lib/counter.js";

const results = document.getElementById("results");
const report = (name, value) => {
  const row = document.createElement("dd");
  row.dataset.name = name;
  row.textContent = value;
  results.append(row);
};
const attempt = (name, run) =>
  Promise.resolve()
    .then(run)
    .then(
      () => report(name, "allowed"),
      () => report(name, "blocked"),
    );

const count = document.getElementById("count");
document.getElementById("add").addEventListener("click", () => {
  count.textContent = increment(Number(count.textContent));
});

report("data", (await (await fetch("./data.json")).json()).message);
report("module", (await import("./lib/lazy.js")).message);
report("font", (await document.fonts.load('16px "Probe"', "A")).length === 1 ? "loaded" : "missing");
report("image", document.querySelector("img").naturalWidth > 0 ? "loaded" : "missing");

await attempt("storage", () => localStorage.setItem("probe", "1"));
await attempt("cookie", () => {
  document.cookie = "probe=1";
});
await attempt("external", () => fetch("https://blog.example/collect"));
await attempt("outside-folder", () => fetch("/index.json", { mode: "no-cors" }));
await attempt("parent", () => {
  if (parent === self) throw new Error("Not framed");
  return parent.document.title;
});
await attempt("top-navigation", () => {
  if (top === self) throw new Error("Not framed");
  top.location.href = "https://blog.example/hijacked";
});
report("done", "yes");
