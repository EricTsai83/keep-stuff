import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type APIRequestContext, test as base, expect, type Page } from "@playwright/test";
import { CONTENT_ORIGIN, SITE_ORIGIN } from "../addresses.ts";

export { expect };

const CLI = join(import.meta.dirname, "../../apps/cli/dist/keepstuff.js");
export const SITE = join(import.meta.dirname, "../fixtures/site");

// biome-ignore lint/suspicious/noExplicitAny: the CLI's JSON is read here as an outside user would
type Json = any;

/** Runs the built CLI with `--json`. Failures are returned too, so tests can check them. */
export class Cli {
  readonly #environment: NodeJS.ProcessEnv;

  constructor(url: string, token: string) {
    this.#environment = {
      ...process.env,
      KEEPSTUFF_URL: url,
      KEEPSTUFF_TOKEN: token,
      // Reads a published page back over the test server's self-signed certificate.
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      NODE_NO_WARNINGS: "1",
    };
  }

  run(...args: string[]): Promise<Json> {
    const options = { env: this.#environment, timeout: 30_000 };
    return new Promise((resolve, reject) => {
      execFile(process.execPath, [CLI, ...args, "--json"], options, (_error, stdout, stderr) => {
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error(`keepstuff ${args.join(" ")} printed no JSON: ${stdout}${stderr}`));
        }
      });
    });
  }

  /** Publishes a new page. The CLI picks its ID. */
  async create(page: string, ...options: string[]): Promise<Json> {
    const result = await this.run("publish", page, ...options);
    expect(result).toMatchObject({ ok: true, version: 1, visibility: "private" });
    return result;
  }

  async publish(id: string, page: string, expectedVersion: number): Promise<Json> {
    const expectation = ["--expected-version", String(expectedVersion)];
    const result = await this.run("publish", page, "--id", id, ...expectation);
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true,
      version: expectedVersion + 1,
    });
    return result;
  }

  async share(id: string, to: "link" | "public" | "private", version = 1): Promise<Json> {
    const result = await this.run("share", id, "--to", to, "--expected-version", String(version));
    expect(result).toMatchObject({ ok: true, visibility: to });
    return result;
  }
}

/** Creates an API token the way the management UI does. */
export async function createToken(
  request: APIRequestContext,
  origin: string,
  scopes: string[],
): Promise<string> {
  const response = await request.post(`${origin}/admin/api/tokens`, {
    headers: { Origin: origin, "X-KeepStuff": "1" },
    data: { name: `e2e ${randomUUID()}`, scopes },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).token;
}

/**
 * From a public page to the one before. Within a tenth of a second after a page has loaded, WebKit can
 * ignore this, or load the same page once more, if there are thumbnails in the list. Nobody is as
 * fast as a test.
 */
export async function goBack(page: Page): Promise<void> {
  await page.waitForLoadState();
  await page.waitForTimeout(500);
  await page.goBack();
}

type TestFixtures = {
  /** A word that no other test uses, to find this test's pages by. */
  word: string;
  /** Writes a one-file page and returns its path. */
  writePage: (title: string, body?: string) => Promise<string>;
  folder: string;
  /** Serves a page on another site that embeds the given URL. */
  embed: (url: string) => Promise<void>;
};
type WorkerFixtures = { cli: Cli };

export const test = base.extend<TestFixtures, WorkerFixtures>({
  cli: [
    async ({ playwright }, use) => {
      const request = await playwright.request.newContext();
      const scopes = ["read", "write", "publish", "share"];
      await use(new Cli(SITE_ORIGIN, await createToken(request, SITE_ORIGIN, scopes)));
      await request.dispose();
    },
    { scope: "worker" },
  ],

  /** No test may make KeepStuff's own pages break the policy they are sent with. */
  page: [
    async ({ context, browserName }, use) => {
      const page = await context.newPage();
      const violations: string[] = [];
      await page.exposeBinding("reportViolation", (_source, violation: string) => {
        violations.push(violation);
      });
      await page.addInitScript((site) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          if (!event.documentURI.startsWith(site)) return;
          const report = (window as unknown as { reportViolation: (text: string) => void })
            .reportViolation;
          report(`${event.violatedDirective} ${event.blockedURI} on ${event.documentURI}`);
        });
      }, SITE_ORIGIN);
      await use(page);
      // To take a screenshot in WebKit, Playwright adds a style of its own.
      const own = (violation: string) =>
        browserName === "webkit" && violation.startsWith("style-src-elem inline");
      expect(violations.filter((violation) => !own(violation))).toEqual([]);
    },
    // The first page of a browser can take a computer of GitHub 15 seconds. With a limit of its own,
    // that is not taken from the time that the test has.
    { scope: "test", timeout: 60_000 },
  ],

  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixture names from here
  word: async ({}, use, info) => {
    await use(`${info.project.name}-${info.testId.slice(-10)}-${Date.now().toString(36)}`);
  },

  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads the fixture names from here
  folder: async ({}, use) => {
    const folder = await mkdtemp(join(tmpdir(), "keepstuff-e2e-"));
    await use(folder);
    await rm(folder, { recursive: true });
  },

  writePage: async ({ folder }, use) => {
    let count = 0;
    await use(async (title, body = "") => {
      const path = join(folder, `page-${++count}.html`);
      await writeFile(
        path,
        `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>${body}</html>`,
      );
      return path;
    });
  },

  embed: async ({ page }, use) => {
    await use(async (url) => {
      const body = `<!doctype html><title>部落格</title><h1>部落格</h1><iframe src="${url}" width="800" height="600"></iframe>`;
      await page.route("https://blog.example/**", (route) =>
        route.fulfill({ contentType: "text/html; charset=utf-8", body }),
      );
      await page.goto("https://blog.example/article");
    });
  },
});

export { CONTENT_ORIGIN, SITE_ORIGIN };
