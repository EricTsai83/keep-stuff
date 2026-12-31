// What `pnpm release`, `pnpm secrets` and `pnpm google` share: the production settings and a way to run Wrangler.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const PLACEHOLDERS = {
  "00000000-0000-0000-0000-000000000000": "the D1 database_id",
  "example.cloudflareaccess.com": "the Access team domain",
  '"ACCESS_AUD": ""': "the Access AUD tag",
};

/** In deployment order: the website asks the other two, so they have to know the answers first. */
export const APPS = ["content", "api", "web"] as const;
export type AppName = (typeof APPS)[number];

/** The production settings of an app, as text. The files are JSON with comments. */
function productionSettings(app: AppName): string {
  const text = readFileSync(join(root, `apps/${app}/wrangler.jsonc`), "utf8");
  return text.slice(text.indexOf('"production"'));
}

/**
 * Stops an automatic release while the installation is closed. Opening it halfway through a
 * restore could show readers what was already withdrawn, so that is for a person to decide.
 */
export async function requireOpenSite(): Promise<void> {
  const state = await readSiteState();
  if (state === "open") return;
  const problem =
    state === "closed"
      ? "The site is in maintenance mode"
      : `Could not tell whether the site is in maintenance mode (${state.problem})`;
  console.error(`${problem}. Nothing was deployed. Run "pnpm release" yourself to open the site.`);
  process.exit(1);
}

const originOf = (name: "SITE_ORIGIN" | "CONTENT_ORIGIN") =>
  new RegExp(`"${name}": "([^"]+)"`).exec(productionSettings("api"))?.[1];

const PROBES_PER_ROUND = 3;
const QUIET_MS = 60_000;
const LONGEST_WAIT_MS = 5 * 60_000;
const LONGEST_GAP_MS = 20_000;

/**
 * Copies of the old version go on answering for a while after a deployment, half a minute when it
 * was measured. One that is open would show what a restore brings back, and accept changes to it.
 */
export async function waitUntilClosed(): Promise<void> {
  console.log("\nWaiting until every copy of the Workers is closed. This takes a minute or more.");
  const [site, content] = [originOf("SITE_ORIGIN"), originOf("CONTENT_ORIGIN")];
  // The API Worker answers the first one. The others are answers of the content Worker: passed on by
  // the website, and its own. The website has no data, so it has nothing to close.
  const urls = [`${site}/api/v1/items`, `${site}/explore/index.json`, `${content}/`];
  const started = Date.now();
  let problem = "";
  let closedSince: number | null = null;
  let lastRound = started;
  do {
    if (Date.now() - started > LONGEST_WAIT_MS) {
      console.error(
        `Could not make sure that the site is closed: ${problem}. Do not restore anything yet. Run
"pnpm release --maintenance" again.`,
      );
      process.exit(1);
    }
    const round = Date.now();
    // A computer that slept has not seen what happened meanwhile.
    if (round - lastRound > LONGEST_GAP_MS) closedSince = null;
    const probes = Array.from({ length: PROBES_PER_ROUND }, () => urls.map(findOpen)).flat();
    const found = (await Promise.all(probes)).find((answer) => answer !== null);
    if (found) problem = found;
    closedSince = found ? null : (closedSince ?? round);
    lastRound = round;
    await sleep(1000);
  } while (closedSince === null || lastRound - closedSince < QUIET_MS);
}

/**
 * Returns null if the address is closed, and otherwise what is wrong. Uses a new connection every
 * time, because one that stays open can keep reaching the same copy.
 */
const findOpen = (url: string) =>
  new Promise<string | null>((resolve) => {
    const probe = request(url, { agent: false, timeout: 10_000 }, (response) => {
      response.resume();
      const isClosed = "x-keepstuff-maintenance" in response.headers;
      resolve(isClosed ? null : `${url} is still open`);
    });
    probe.on("timeout", () => probe.destroy(new Error("no answer within 10 seconds")));
    probe.on("error", (error) => resolve(`${url} could not be reached (${error.message})`));
    probe.end();
  });

type SiteAnswer = { items?: unknown; error?: { code?: string } } | null;

/** Closed also if only one of the Workers is, and open only if all answer as they should. */
export async function readSiteState(): Promise<"open" | "closed" | { problem: string }> {
  const ask = async (path: string) => {
    try {
      const response = await fetch(originOf("SITE_ORIGIN") + path, {
        signal: AbortSignal.timeout(20_000),
        redirect: "manual",
      });
      const isClosed = response.headers.has("X-KeepStuff-Maintenance");
      // An error page of Cloudflare is no JSON.
      const body = (await response.json().catch(() => null)) as SiteAnswer;
      return { isClosed, body, status: response.status, result: `HTTP ${response.status}` };
    } catch (error) {
      return { isClosed: false, body: null, status: 0, result: String(error) };
    }
  };
  // The content Worker answers the first one, through the website. The API Worker answers the
  // second, which it refuses for lack of a token.
  const [index, api] = await Promise.all([ask("/explore/index.json"), ask("/api/v1/items")]);
  if (index.isClosed || api.isClosed) return "closed";
  if (index.status !== 200 || !index.body?.items)
    return { problem: `/explore/index.json: ${index.result}` };
  if (api.status !== 401 || api.body?.error?.code !== "UNAUTHORIZED") {
    return { problem: `/api/v1/items: ${api.result}` };
  }
  return "open";
}

/** Runs one statement in the production database and returns its rows. */
function queryDatabase(sql: string): unknown[] {
  const args = [
    "d1",
    "execute",
    "DB",
    "--remote",
    "--env",
    "production",
    "--json",
    "--command",
    sql,
  ];
  const cwd = join(root, "apps/api");
  const { status, stdout } = spawnSync(join(cwd, "node_modules/.bin/wrangler"), args, {
    cwd,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });
  if (status !== 0) {
    console.error(stdout);
    process.exit(status ?? 1);
  }
  return (JSON.parse(stdout) as { results: unknown[] }[])[0]?.results ?? [];
}

/**
 * Restoring D1 brings back what was withdrawn since, until a rebuild replays the journal. The
 * restored database has no sign of a rebuild, so a closed site stays closed without one.
 */
export function requireRebuild(state: "closed" | { problem: string }): void {
  if (queryDatabase("SELECT value FROM system_state WHERE key = 'rebuilt_at'").length > 0) return;
  const isUnknown = state !== "closed";
  // Before the first release there is no site to ask, and nothing that could come back.
  if (isUnknown && queryDatabase("SELECT id FROM items LIMIT 1").length === 0) return;
  const reason = isUnknown
    ? `Could not tell whether the site is closed (${state.problem}), and the`
    : "Still closed: the";
  console.error(
    `${reason} database was not rebuilt since the site last closed. Open the management UI, go to
"Settings" and press "Start rebuild". If you did not restore anything, run "pnpm release --without-rebuild".`,
  );
  process.exit(1);
}

/**
 * Every closing of the site needs its own rebuild, and all of its steps. A cleanup that is running
 * stops, also when D1 was restored to a time at which it had begun already.
 */
export function forgetRuns(): void {
  const keys = "'rebuilt_at', 'rebuild_run', 'cleanup_run'";
  queryDatabase(`DELETE FROM system_state WHERE key IN (${keys})`);
}

/** Stops before anything is deployed with the example values of the repository. */
export function requireSettings(): void {
  const problems = APPS.flatMap((app) => {
    const path = `apps/${app}/wrangler.jsonc`;
    const production = productionSettings(app);
    return Object.entries(PLACEHOLDERS)
      .filter(([placeholder]) => production.includes(placeholder))
      .map(([, name]) => `  ${path}: set ${name}`);
  });
  if (problems.length === 0) return;
  console.error(`Fill in "env.production" first. See docs/operations.md\n${problems.join("\n")}`);
  process.exit(1);
}

export function run(app: AppName, tool: "vite" | "wrangler", args: string[], input?: string): void {
  const cwd = join(root, "apps", app);
  // Workers Builds makes Wrangler deploy everything under the name of the one Worker it is connected
  // to. A release covers all Workers, so that would replace one with the code of the other.
  const { WRANGLER_CI_OVERRIDE_NAME, WRANGLER_CI_MATCH_TAG, ...inherited } = process.env;
  // For the build of the website, which is for one environment.
  const env = { ...inherited, CLOUDFLARE_ENV: "production" };
  const { status } = spawnSync(join(cwd, "node_modules/.bin", tool), args, {
    cwd,
    env,
    input,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
  });
  if (status !== 0) process.exit(status ?? 1);
}
