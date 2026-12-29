import { ENTRY_FILE } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { type DefaultTreeAdapterTypes, parse } from "parse5";
import type { LocalFile } from "./local-files.ts";

export type Issue = {
  level: "error" | "warning";
  code: string;
  path: string;
  message: string;
};

export type PageMetadata = { title: string | null; description: string | null };

type Element = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.Node;

/** Attributes that make the browser load something. */
const RESOURCE_ATTRIBUTES = new Map<string, string[]>(
  Object.entries({
    audio: ["src"],
    embed: ["src"],
    iframe: ["src"],
    image: ["href", "xlink:href"],
    img: ["src", "srcset"],
    input: ["src"],
    link: ["href"],
    object: ["data"],
    script: ["src"],
    source: ["src", "srcset"],
    track: ["src"],
    use: ["href", "xlink:href"],
    video: ["src", "poster"],
  }),
);
/** Link types that only describe the page. */
const DESCRIPTIVE_LINKS = /^(canonical|alternate|author|license|help|next|prev|search|me)$/i;

/**
 * Pages have a folder of their own on the site, and nothing outside of it belongs to them. No page
 * can know this name, so what leaves the folder does not get back in.
 */
const ROOT = `/${crypto.randomUUID()}/`;
const BASE = `https://page.invalid${ROOT}`;

/** What the page's isolation blocks at run time. Found by text search, so only warnings. */
const SCRIPT_WARNINGS: [RegExp, string, string][] = [
  [
    /\b(localStorage|sessionStorage|indexedDB|document\.cookie)\b/,
    "STORAGE_UNAVAILABLE",
    "uses browser storage, which published pages cannot access",
  ],
  [/\beval\s*\(|\bnew\s+Function\s*\(/, "EVAL_BLOCKED", "runs code from text, which is blocked"],
  [
    /serviceWorker\s*\.\s*register/,
    "SERVICE_WORKER_BLOCKED",
    "registers a service worker, which is blocked",
  ],
  [
    /(?<![.\w])(alert|confirm|prompt)\s*\(/,
    "DIALOG_BLOCKED",
    "opens a browser dialog, which is blocked. Show the message in the page",
  ],
  [
    /\b(?:fetch|import|importScripts|EventSource|WebSocket)\s*\(\s*["'`](?:https?|wss?):|\bfrom\s*["']https?:/,
    "EXTERNAL_REQUEST",
    "loads something from another site, which is blocked. Ship it with the page",
  ],
];

/** Finds what would be missing or blocked once the page is published. */
export const checkSite = Effect.fn("checkSite")(function* (files: readonly LocalFile[]) {
  const fs = yield* FileSystem.FileSystem;
  const checker = new SiteChecker(new Set(files.map((file) => file.path)));
  for (const { path, absolutePath } of files) {
    const check = checkFor(checker, path);
    if (check) check(yield* fs.readFileString(absolutePath));
  }
  return { issues: checker.issues, metadata: checker.metadata };
});

function checkFor(checker: SiteChecker, path: string): ((text: string) => void) | null {
  if (/\.html?$/i.test(path)) return (text) => checker.checkHtml(path, text);
  if (/\.css$/i.test(path)) return (text) => checker.checkCss(path, text);
  if (/\.m?js$/i.test(path)) return (text) => checker.checkScript(path, text);
  return null;
}

class SiteChecker {
  readonly metadata: PageMetadata = { title: null, description: null };
  readonly #paths: Set<string>;
  readonly #issues = new Map<string, Issue>();

  constructor(paths: Set<string>) {
    this.#paths = paths;
  }

  get issues(): Issue[] {
    return [...this.#issues.values()];
  }

  checkHtml(path: string, text: string): void {
    const visit = (node: Node) => {
      if ("tagName" in node) this.#checkElement(path, node);
      const children =
        "content" in node ? node.content.childNodes : "childNodes" in node ? node.childNodes : [];
      for (const child of children) visit(child);
    };
    visit(parse(text));
  }

  checkCss(path: string, text: string): void {
    const css = text.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']*))\s*\)/gi)) {
      this.#checkResource(path, match[1] ?? match[2] ?? match[3] ?? "");
    }
    for (const match of css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi)) {
      this.#checkResource(path, match[1] ?? match[2] ?? "");
    }
  }

  checkScript(path: string, text: string): void {
    for (const [pattern, code, message] of SCRIPT_WARNINGS) {
      if (pattern.test(text)) this.#add("warning", code, path, message);
    }
  }

  #checkElement(path: string, element: Element): void {
    const attributes = new Map(
      element.attrs.map(({ prefix, name, value }) => [prefix ? `${prefix}:${name}` : name, value]),
    );
    const { tagName } = element;

    for (const name of RESOURCE_ATTRIBUTES.get(tagName) ?? []) {
      const value = attributes.get(name);
      if (value === undefined) continue;
      if (tagName === "link" && DESCRIPTIVE_LINKS.test(attributes.get("rel") ?? "")) continue;
      const urls = name === "srcset" ? splitSrcset(value) : [value];
      for (const url of urls) this.#checkResource(path, url);
    }
    const style = attributes.get("style");
    if (style) this.checkCss(path, style);

    if (tagName === "style") this.checkCss(path, textOf(element));
    if (tagName === "script" && !attributes.has("src")) this.checkScript(path, textOf(element));
    if (tagName === "a") this.#checkLink(path, attributes.get("href"));
    if (tagName === "base") {
      this.#add("error", "BASE_BLOCKED", path, "uses <base>, which published pages ignore");
    }
    if (tagName === "form" && attributes.has("action")) {
      this.#add(
        "warning",
        "FORM_BLOCKED",
        path,
        "submits a form, which is blocked. Handle it in script",
      );
    }
    if (path === ENTRY_FILE) this.#readMetadata(element, attributes);
  }

  #readMetadata(element: Element, attributes: Map<string, string>): void {
    if (element.tagName === "title" && element.namespaceURI.endsWith("xhtml")) {
      this.metadata.title ??= textOf(element).trim() || null;
    }
    if (element.tagName === "meta" && attributes.get("name")?.toLowerCase() === "description") {
      this.metadata.description ??= attributes.get("content")?.trim() || null;
    }
  }

  #checkResource(from: string, reference: string): void {
    const target = resolve(from, reference);
    if (target === null) return;
    if (target.type === "external") {
      this.#add(
        "error",
        "EXTERNAL_RESOURCE",
        from,
        `loads ${reference}. Published pages cannot load other sites, so ship the file with the page`,
      );
    } else if (target.type === "root") {
      this.#add(
        "error",
        "ABSOLUTE_PATH",
        from,
        `loads ${reference}. Use a relative path (for Vite, set base to "./")`,
      );
    } else if (!this.#paths.has(target.path)) {
      this.#add("error", "MISSING_FILE", from, `loads ${reference}, which does not exist`);
    }
  }

  #checkLink(from: string, reference: string | undefined): void {
    const target = reference === undefined ? null : resolve(from, reference);
    const isBroken =
      target?.type === "root" || (target?.type === "file" && !this.#paths.has(target.path));
    if (isBroken)
      this.#add("warning", "BROKEN_LINK", from, `links to ${reference}, which does not exist`);
  }

  #add(level: Issue["level"], code: string, path: string, message: string): void {
    this.#issues.set(`${code}\n${path}\n${message}`, { level, code, path, message });
  }
}

type Target = { type: "file"; path: string } | { type: "root" } | { type: "external" };

/** Returns null for references that load nothing, such as data: URLs and #anchors. */
function resolve(from: string, reference: string): Target | null {
  const value = reference.trim();
  if (value === "" || value.startsWith("#")) return null;
  if (/^(data|blob|about|mailto|tel|javascript):/i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value, new URL(from.split("/").map(encodeURIComponent).join("/"), BASE));
  } catch {
    return { type: "external" };
  }
  if (url.origin !== new URL(BASE).origin) return { type: "external" };
  if (value.startsWith("/")) return { type: "root" };
  if (!url.pathname.startsWith(ROOT)) return { type: "file", path: url.pathname };
  try {
    const path = decodeURIComponent(url.pathname.slice(ROOT.length));
    return { type: "file", path: path === "" || path.endsWith("/") ? path + ENTRY_FILE : path };
  } catch {
    return { type: "file", path: url.pathname };
  }
}

/** A URL goes on until a space, so it may hold commas, as data: URLs do, but not end with one. */
function splitSrcset(value: string): string[] {
  const urls: string[] = [];
  let rest = value;
  while (true) {
    rest = rest.replace(/^[\s,]+/, "");
    const [url] = /^\S+/.exec(rest) ?? [];
    if (!url) return urls;
    urls.push(url.replace(/,+$/, ""));
    rest = rest.slice(url.length);
    if (!url.endsWith(",")) rest = rest.replace(/^[^,]*/, "");
  }
}

function textOf(element: Element): string {
  return element.childNodes.map((node) => ("value" in node ? node.value : "")).join("");
}
