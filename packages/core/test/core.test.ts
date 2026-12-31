import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import {
  CreateTokenInput,
  createItemId,
  createShareKey,
  type FileKind,
  findPathConflict,
  fingerprint,
  hasWords,
  isItemId,
  PublishInput,
  pathProblem,
  publicUrls,
  ShareInput,
  signPreviewToken,
  siteMediaType,
  toInvalidInput,
  VersionContent,
  verifyPreviewToken,
  versionsUrl,
  workHeaders,
} from "../src/index.ts";

const run = Effect.runPromise;
const hash = (char: string) => char.repeat(64);
const file = (path: string, sha = hash("a"), kind: "site" | "source" = "site") => ({
  kind,
  path,
  sha256: sha,
});
const content = (over: Partial<VersionContent> = {}): VersionContent => ({
  title: "T",
  summary: "",
  tags: [],
  files: [file("index.html")],
  ...over,
});

describe("item IDs", () => {
  it.each(["a", "nextjs-loading", "a1-b2", "x".repeat(64)])("accepts %s", (id) => {
    expect(isItemId(id)).toBe(true);
  });
  it.each(["", "A", "a--b", "-a", "a-", "a_b", "a/b", "a\n", "x".repeat(65)])(
    "rejects %j",
    (id) => {
      expect(isItemId(id)).toBe(false);
    },
  );
  it.each([createItemId, createShareKey])(
    "makes unguessable codes that are valid IDs",
    (create) => {
      const codes = new Set(Array.from({ length: 200 }, create));
      expect(codes.size).toBe(200);
      for (const code of codes) {
        expect(code).toMatch(/^[0-9a-hjkmnp-tv-z]{16}$/);
        expect(isItemId(code)).toBe(true);
      }
    },
  );
});

it.each(["title", "summary"])("refuses half of an emoji in the %s", (field) => {
  const publish = (text: string) => {
    const input = { expectedVersion: 0, content: content({ [field]: text }) };
    return Exit.isSuccess(Schema.decodeUnknownExit(PublishInput)(input));
  };
  expect(publish("whole 😀")).toBe(true);
  expect(publish("half \ud83d")).toBe(false);
});

describe("paths", () => {
  it.each(["index.html", "assets/app.js", "圖片/瀑布圖.png", "a b.txt", "😀.png"])(
    "accepts %s",
    (path) => {
      expect(pathProblem("site", path)).toBeNull();
    },
  );
  it.each([
    "",
    "/etc/passwd",
    "../x",
    "a/../b",
    "a//b",
    "a/",
    "./a",
    "a\\b",
    "C:/x",
    "a\0b",
    ".env",
    ".git/config",
    "a/.DS_Store",
    "node_modules/x.js",
    "server.pem",
    "id_rsa",
    "manifest.json",
    "e\u0301.txt",
    "half of an emoji \ud83d.txt",
    "x".repeat(401),
  ])("rejects %j", (path) => {
    expect(pathProblem("site", path)).not.toBeNull();
  });
  it("allows a manifest below the top level and harmless dotfiles in source", () => {
    expect(pathProblem("site", "data/manifest.json")).toBeNull();
    expect(pathProblem("source", ".gitignore")).toBeNull();
    expect(pathProblem("source", ".env")).not.toBeNull();
  });
  it("allows no name that is too long for a disk", () => {
    for (const name of ["x".repeat(255), "圖".repeat(85)]) {
      expect(pathProblem("source", name)).toBeNull();
      expect(pathProblem("source", `${name}/a.js`)).toBeNull();
      expect(pathProblem("source", `${name}x`)).not.toBeNull();
      expect(pathProblem("source", `${name}x/a.js`)).not.toBeNull();
    }
  });
  it("finds files that could not be written next to the others", () => {
    const pathOf = (...paths: string[]) => findPathConflict(paths)?.path ?? null;
    expect(pathOf("a/B.js", "a/b.js")).toBe("a/b.js");
    expect(pathOf("straße.js", "strasse.js")).toBe("strasse.js");
    expect(pathOf("data.json", "data.json/part.json")).toBe("data.json/part.json");
    expect(pathOf("a/b/c.js", "A/B")).toBe("a/b/c.js");
    expect(pathOf("store", "ſtore/part.json")).toBe("ſtore/part.json");
    expect(pathOf("a/b.js", "a/c.js", "a.js", "ab/a")).toBeNull();
  });
  it("refuses such files in a page, but keeps the page and its source apart", () => {
    const accepts = (...files: [FileKind, string][]) => {
      const list = [["site", "index.html"] as const, ...files].map(([kind, path]) => ({
        kind,
        path,
        sha256: "a".repeat(64),
      }));
      return Exit.isSuccess(Schema.decodeUnknownExit(VersionContent)(content({ files: list })));
    };
    expect(accepts(["source", "data"], ["source", "data/part.json"])).toBe(false);
    expect(accepts(["source", "x".repeat(256)])).toBe(false);
    expect(accepts(["source", "data"], ["site", "data/part.json"])).toBe(true);
  });
  it("only serves known file types", () => {
    expect(siteMediaType("a/B.HTML")).toBe("text/html; charset=utf-8");
    expect(siteMediaType("run.sh")).toBeNull();
    expect(siteMediaType("folder.js/README")).toBeNull();
    expect(siteMediaType("constructor")).toBeNull();
    expect(siteMediaType("a.constructor")).toBeNull();
  });
});

it("finds words whatever their case, in any alphabet", () => {
  for (const query of ["Über", "über UNS", "ÜBER", ""]) {
    expect(hasWords(["Über", "uns"], query)).toBe(true);
  }
  expect(hasWords(["Über", "uns"], "über euch")).toBe(false);
  expect(hasWords(["ΚΟΣΜΟΣ"], "ΚΟΣ")).toBe(true);
  expect(hasWords(["Straße"], "STRASSE")).toBe(true);
});

describe("fingerprint", () => {
  it("ignores file order", async () => {
    const files = [file("index.html"), file("b.js", hash("b"))];
    expect(await run(fingerprint(content({ files })))).toBe(
      await run(fingerprint(content({ files: files.toReversed() }))),
    );
  });
  it("changes with content, metadata, paths and source files", async () => {
    const all = await Promise.all(
      [
        content(),
        content({ title: "U" }),
        content({ summary: "s" }),
        content({ tags: ["t"] }),
        content({ files: [file("index.html", hash("b"))] }),
        content({ files: [file("index.html"), file("x.ts", hash("c"), "source")] }),
      ].map((value) => run(fingerprint(value))),
    );
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("input schemas", () => {
  const parse = (value: unknown) =>
    Schema.decodeUnknownExit(PublishInput)({ expectedVersion: 0, content: value });
  it("normalizes tags and fills defaults", () => {
    const result = parse({ title: " T ", tags: ["b", "a", "b"], files: [file("index.html")] });
    expect(result).toMatchObject({
      value: { content: { title: "T", summary: "", tags: ["a", "b"] } },
    });
  });
  it.each([
    ["no entry file", { title: "T", files: [file("a.html")] }],
    ["blank title", { title: "  ", files: [file("index.html")] }],
    ["bad hash", { title: "T", files: [file("index.html", "nope")] }],
    ["unsupported type", { title: "T", files: [file("index.html"), file("x.exe")] }],
    ["traversal", { title: "T", files: [file("index.html"), file("../x.js")] }],
    ["case collision", { title: "T", files: [file("index.html"), file("Index.html")] }],
  ])("rejects %s", (_name, value) => {
    expect(Exit.isFailure(parse(value))).toBe(true);
  });
  it("needs the reviewed version when widening access, but not when revoking it", () => {
    const isValid = Schema.is(ShareInput);
    expect(isValid({ visibility: "public" })).toBe(false);
    expect(isValid({ visibility: "private" })).toBe(true);
  });
  it("names a token with something that can be seen", () => {
    const isValid = Schema.is(CreateTokenInput);
    const named = (name: string) => isValid({ name, scopes: ["read"] });
    expect(named("備份 é")).toBe(true);
    expect(named("n".repeat(80))).toBe(true);
    for (const name of ["", "\u200b", "\u2800", "\u0301", "n".repeat(81)]) {
      expect(named(name), JSON.stringify(name)).toBe(false);
    }
  });
});

describe("preview tokens", () => {
  const claims = {
    itemId: "lesson",
    target: { type: "draft" as const, number: 3 },
    expiresAt: 100,
  };
  it("round-trips", async () => {
    const token = await run(signPreviewToken(claims, "secret"));
    expect(token).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(await run(verifyPreviewToken(token, "secret", 99))).toEqual(claims);
  });
  it("rejects expired, forged and malformed tokens", async () => {
    const token = await run(signPreviewToken(claims, "secret"));
    const other = await run(signPreviewToken({ ...claims, itemId: "other" }, "wrong"));
    const spliced = `${other.split(".")[0]}.${token.split(".")[1]}`;
    expect(await run(verifyPreviewToken(token, "secret", 100))).toBeNull();
    for (const bad of [other, spliced, "", "a", "a.b", "a.b.c", "!.!", `${token}.x`]) {
      expect(await run(verifyPreviewToken(bad, "secret", 0))).toBeNull();
    }
  });
  it("never takes one of a guest for one of the owner, or the other way round", async () => {
    const own = await run(signPreviewToken(claims, "secret"));
    const guest = { ...claims, guest: "9f0e" };
    const token = await run(signPreviewToken(guest, "secret"));
    expect(token).toMatch(/^guest\.[\w-]+\.[\w-]+$/);
    expect(await run(verifyPreviewToken(token, "secret", 99))).toEqual(guest);
    for (const bad of [token.slice("guest.".length), `guest.${own}`, `guest.${token}`]) {
      expect(await run(verifyPreviewToken(bad, "secret", 0))).toBeNull();
    }
  });
});

describe("security headers", () => {
  const policy = { baseUrl: "https://pages.example/a/x/v/1/" };
  it("sandboxes everything the browser can render as a document", () => {
    for (const type of [
      "text/html; charset=utf-8",
      "image/svg+xml",
      "application/xml; charset=utf-8",
    ]) {
      const csp = workHeaders(type, policy).get("Content-Security-Policy");
      expect(csp).toContain("sandbox allow-scripts");
      expect(csp).not.toContain("allow-same-origin");
    }
    expect(workHeaders("image/png", policy).has("Content-Security-Policy")).toBe(false);
  });
});

it("explains an input by the alternative that was meant", () => {
  const explain = (schema: Schema.Codec<unknown, unknown>, value: unknown) =>
    run(
      Schema.decodeUnknownEffect(schema, { errors: "all" })(value).pipe(
        Effect.flip,
        Effect.map((error) => toInvalidInput(error).message),
      ),
    );
  const files = [file("index.html")];
  const untitled = { expectedVersion: 0, content: { title: "", files } };
  return Promise.all([
    expect(explain(PublishInput, untitled)).resolves.toBe("content.title: must not be empty"),
    expect(explain(PublishInput, { expectedVersion: 1, draftRevision: 0 })).resolves.toBe(
      "draftRevision: must be at least 1",
    ),
    expect(explain(ShareInput, { visibility: "world" })).resolves.toBe(
      "visibility: must be one of private, link, public",
    ),
  ]);
});

it("keeps the fingerprint that stored versions and backups have", async () => {
  // Changing it would make every saved copy look like something else.
  expect(await run(fingerprint(content({ summary: "S", tags: ["a", "b"] })))).toBe(
    "3cf3d849b9ee425849a6fb3f2dc6958b37f47b702d1f22c183309ee6f424e82a",
  );
});

it("has no public links while private", () => {
  const item = { id: "x", shareKey: "k1", visibility: "private" as const };
  const origins = { site: "https://s", content: "https://p" };
  expect(publicUrls(origins, item, 1).shareUrl).toBeNull();
  expect(publicUrls(origins, { ...item, visibility: "link" }, 2)).toEqual({
    shareUrl: "https://s/a/x?sk=k1",
    versionUrl: "https://p/a/k1/v/2/",
    manifestUrl: "https://p/a/k1/v/2/manifest.json",
  });
  // The key of a public item stays out of its URLs, so sharing by link later still means something.
  expect(publicUrls(origins, { ...item, visibility: "public" }, 2)).toEqual({
    shareUrl: "https://s/a/x",
    versionUrl: "https://p/a/x/v/2/",
    manifestUrl: "https://p/a/x/v/2/manifest.json",
  });
  expect(versionsUrl("https://s/a/x?sk=k1")).toBe("https://s/a/x/versions.json?sk=k1");
});
