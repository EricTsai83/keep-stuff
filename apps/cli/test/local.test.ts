import { once } from "node:events";
import { chmod, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildContent, readPage, startPreview } from "./promised.ts";

async function folder(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "keepstuff-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}
const codes = async (files: Record<string, string>) =>
  (await readPage(await folder(files))).issues.map((issue) => `${issue.level} ${issue.code}`);

describe("checking a page", () => {
  it("accepts a complete folder", async () => {
    const files = {
      "index.html": `<!doctype html><title>T</title><meta name="description" content="D">
        <link rel="stylesheet" href="css/a.css?v=1"><link rel="canonical" href="https://x.example/">
        <img src="./img/a%20b.png" srcset="img/a%20b.png 1x, img/2.png 2x">
        <a href="https://example.com">out</a><a href="#top">top</a><a href="sub/">sub</a>
        <script type="module" src="app.js"></script><img src="data:image/png;base64,AA">`,
      "css/a.css": `/* url(gone.png) */ @import "b.css"; a { background: url('../img/2.png') }`,
      "css/b.css": "",
      "img/a b.png": "",
      "img/2.png": "",
      "sub/index.html": `<a href="../">up</a>`,
      "app.js": `fetch("./data.json")`,
      ".DS_Store": "",
    };
    const page = await readPage(await folder(files));
    expect(page.issues).toEqual([]);
    expect(page.metadata).toEqual({ title: "T", description: "D" });
    expect(page.files.map((file) => file.path)).not.toContain(".DS_Store");
  });

  it.each([
    [`<script src="gone.js"></script>`, "error MISSING_FILE"],
    [`<script src="/assets/app.js"></script>`, "error ABSOLUTE_PATH"],
    [`<script src="https://cdn.example.com/x.js"></script>`, "error EXTERNAL_RESOURCE"],
    [`<link rel="stylesheet" href="//fonts.example.com/css">`, "error EXTERNAL_RESOURCE"],
    [`<script src="../index.html"></script>`, "error MISSING_FILE"],
    [`<script src="../the.page.itself/index.html"></script>`, "error MISSING_FILE"],
    [`<img srcset="data:image/png;base64,AA 1x, gone.png 2x">`, "error MISSING_FILE"],
    [`<style>@import url(https://x.example/a.css);</style>`, "error EXTERNAL_RESOURCE"],
    [`<p style="background:url(gone.png)">`, "error MISSING_FILE"],
    [`<template><img src="gone.png"></template>`, "error MISSING_FILE"],
    [`<base href="/x/">`, "error BASE_BLOCKED"],
    [`<a href="gone.html">x</a>`, "warning BROKEN_LINK"],
    [`<script>localStorage.a = 1</script>`, "warning STORAGE_UNAVAILABLE"],
    [`<script>eval("1")</script>`, "warning EVAL_BLOCKED"],
    [`<script>alert(1)</script>`, "warning DIALOG_BLOCKED"],
    [
      `<script type="module">import x from "https://esm.example/x"</script>`,
      "warning EXTERNAL_REQUEST",
    ],
    [`<form action="/submit"></form>`, "warning FORM_BLOCKED"],
  ])("reports %s", async (html, expected) => {
    expect(await codes({ "index.html": html })).toEqual([expected]);
  });

  it("reads an image list as browsers do, and elements with odd names", async () => {
    const html = `<img srcset="index.html 1x, data:image/png;base64,A/A 2x,index.html, index.html">
      <constructor>x</constructor>`;
    expect(await codes({ "index.html": html })).toEqual([]);
  });

  it("does not mistake methods for browser dialogs", async () => {
    expect(await codes({ "index.html": "<script>ui.alert(1); myAlert(2)</script>" })).toEqual([]);
  });

  it("rejects folders that would leak or break", async () => {
    expect(await codes({ "a.html": "" })).toEqual(["error MISSING_ENTRY"]);
    expect(await codes({ "index.html": "", ".env": "SECRET=1" })).toEqual(["error FORBIDDEN_FILE"]);
    expect(await codes({ "index.html": "", "run.sh": "" })).toEqual(["error FORBIDDEN_FILE"]);
    expect(await codes({ "index.html": "", "node_modules/a/b.js": "" })).toEqual([
      "error FORBIDDEN_FILE",
    ]);

    const linked = await folder({ "index.html": "" });
    await symlink("/etc/hosts", join(linked, "hosts.txt"));
    expect((await readPage(linked)).issues).toMatchObject([{ code: "FORBIDDEN_FILE" }]);

    const target = await folder({ "index.html": "" });
    await symlink(target, join(linked, "link"));
    expect((await readPage(`${linked}/link`)).issues[0]?.message).toContain("not a file or");
    expect((await readPage(target, `${linked}/link`)).issues[0]?.message).toContain(
      "not a file or",
    );
    // As everywhere, a slash at the end asks for the folder that it leads to. Shells add it.
    for (const name of ["link/", "link//", "link/."]) {
      expect((await readPage(`${linked}/${name}`)).issues).toEqual([]);
      expect((await readPage(target, `${linked}/${name}`)).issues).toEqual([]);
    }

    // What was looked at is what is read, also where the way to it leads through a link.
    const root = await folder({ "page.html": "<title>Seen</title>", "real/sub/x": "" });
    await writeFile(join(root, "secret.html"), "<title>Behind</title>");
    await symlink(join(root, "secret.html"), join(root, "real/page.html"));
    await symlink(join(root, "real/sub"), join(root, "alias"));
    for (const way of ["alias", "missing"]) {
      const { issues } = await readPage(`${root}/${way}/../page.html`);
      expect(issues[0]?.message).toContain("not a file or");
    }
    expect((await readPage(`${root}/real/../page.html`)).metadata.title).toBe("Seen");
  });

  it("rejects what other disks could not hold", async () => {
    const files = { "index.html": "", [`${"x".repeat(252)}.js`]: "" };
    expect(await codes(files)).toEqual([]);
    // Linux takes no such name, and a Mac no such folder next to the file.
    const [other, code] =
      process.platform === "darwin"
        ? [`${"圖".repeat(90)}.js`, "FORBIDDEN_FILE"]
        : ["INDEX.HTML/a.js", "PATH_COLLISION"];
    expect(await codes({ ...files, [other]: "" })).toEqual([`error ${code}`]);
  });

  it("leaves private files out of the source with a warning", async () => {
    const site = await folder({ "index.html": "" });
    const source = await folder({ "App.tsx": "x", ".env": "SECRET=1", "node_modules/a.js": "" });
    const page = await readPage(site, source);
    expect(page.files.map((file) => `${file.kind}:${file.path}`)).toEqual([
      "site:index.html",
      "source:App.tsx",
    ]);
    expect(page.issues.map((issue) => issue.level)).toEqual(["warning", "warning"]);
  });

  it("publishes a single HTML file as the entry", async () => {
    const root = await folder({ "lesson.html": "<title>L</title>", "secret.txt": "x" });
    const page = await readPage(join(root, "lesson.html"));
    expect(page.files.map((file) => file.path)).toEqual(["index.html"]);
    expect(await buildContent(page, { tag: ["b", "a"] }, null)).toMatchObject({
      title: "L",
      tags: ["a", "b"],
    });
    const existing = { title: "Kept", summary: "S", tags: ["t"] };
    expect(await buildContent(page, {}, existing)).toMatchObject(existing);
    const untitled = { ...page, metadata: { title: null, description: null } };
    await expect(buildContent(untitled, {}, null)).rejects.toThrow("--title");
  });

  it("reports a folder that is far too big without reading its files", async () => {
    const files = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`f${i}.txt`, "x"]));
    const root = await folder({ "index.html": "", ...files });
    await chmod(join(root, "f0.txt"), 0); // Reading it would fail.
    const page = await readPage(root);
    expect(page.files).toEqual([]);
    expect(page.issues.map((issue) => issue.code)).toContain("TOO_MANY_FILES");
  });

  it("counts the source with the page, because both are published together", async () => {
    const files = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`f${i}.ts`, "x"]));
    const page = await readPage(await folder({ "index.html": "" }), await folder(files));
    expect(page.issues.map((issue) => issue.code)).toContain("TOO_MANY_FILES");
  });

  it("previews go on when a file cannot be read", async () => {
    const root = await folder({ "index.html": "page", "locked.txt": "x" });
    await chmod(join(root, "locked.txt"), 0);
    const { url, server } = await startPreview(root);
    expect((await fetch(`${url}locked.txt`)).status).toBe(400);
    expect(await (await fetch(url)).text()).toBe("page");
    server.close();
  });

  it("previews end although a browser has not read what it asked for", async () => {
    const root = await folder({ "index.html": "page", "large.txt": "x".repeat(8_000_000) });
    const { url, server } = await startPreview(root);
    const { port, pathname } = new URL(url);
    const browser = createConnection(Number(port), "127.0.0.1");
    browser.on("error", () => {});
    browser.write(`GET ${pathname}large.txt HTTP/1.1\r\nHost: localhost\r\n\r\n`);
    await once(browser, "readable");
    expect(String(browser.read(12))).toBe("HTTP/1.1 200");
    await server.close();
    browser.resume();
    await once(browser, "close");
  });

  it("explains input that does not exist", async () => {
    expect((await readPage("/nowhere/at/all")).issues[0]?.code).toBe("INVALID_INPUT");
  });
});

describe("the local preview", async () => {
  const root = await folder({ "index.html": "<p>hi</p>", "a.js": "1", ".env": "SECRET" });
  const { url, server } = await startPreview(root);
  afterAll(() => server.close());

  it("applies the published restrictions", async () => {
    const response = await fetch(url);
    expect(await response.text()).toBe("<p>hi</p>");
    expect(response.headers.get("Content-Security-Policy")).toContain(
      `script-src 'unsafe-inline' 'wasm-unsafe-eval' ${url}`,
    );
  });

  it("serves only what would be published", async () => {
    for (const path of [".env", "..%2f..%2fetc%2fpasswd", "gone.js"]) {
      expect((await fetch(url + path)).status).toBe(404);
    }
  });

  it("finds the page without the slash at the end", async () => {
    const response = await fetch(`${url.slice(0, -1)}?a=1`);
    expect(response.url).toBe(`${url}?a=1`);
    expect(await response.text()).toBe("<p>hi</p>");
  });

  it("answers nobody who does not know the address", async () => {
    const { origin, pathname } = new URL(url);
    expect(pathname).toMatch(/^\/[\w-]{22}\/$/);
    for (const path of [
      "/",
      "/index.html",
      "/a.js",
      `${pathname.slice(0, -2)}/`,
      `/x${pathname}`,
    ]) {
      const response = await fetch(origin + path);
      expect(response.status).toBe(404);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }
    const another = await startPreview(root);
    expect(new URL(another.url).pathname).not.toBe(pathname);
    await another.server.close();
  });
});
