// Starts the three Workers on this computer. Used by `pnpm dev` and by the browser tests.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const folders = {
  content: join(root, "apps/content"),
  api: join(root, "apps/api"),
  web: join(root, "apps/web"),
};
type WorkerName = keyof typeof folders;

/** Runs the installed tool directly, so stopping it does not leave a wrapper's child behind. */
const tool = (folder: string, name: string) => join(folder, "node_modules/.bin", name);

type WorkerOptions = {
  /** Folder of the local database and bucket. Workers with the same folder share their data. */
  state: string;
  port: number;
  https?: boolean;
  variables?: Record<string, string>;
};

/** Creates the local secrets and databases. */
export function prepareWorkers(...states: string[]): void {
  for (const folder of [folders.content, folders.api]) {
    const secrets = join(folder, ".dev.vars");
    if (!existsSync(secrets)) copyFileSync(`${secrets}.example`, secrets);
  }
  for (const state of states) {
    run("api", "wrangler", "d1", "migrations", "apply", "DB", ...localPlace(state));
  }
}

const localPlace = (state: string) => ["--local", "--env", "", "--persist-to", state];

/** Writes into the local database. Only before a Worker opens it, as they would lock each other out. */
export function fillDatabase(state: string, sql: string): void {
  run("api", "wrangler", "d1", "execute", "DB", ...localPlace(state), "--command", sql);
}

export const buildWebsite = () => run("web", "vite", "build");

function run(worker: WorkerName, name: string, ...args: string[]): void {
  const env = { ...process.env, CI: "1", WRANGLER_HIDE_BANNER: "true" }; // CI skips the questions.
  const { status } = spawnSync(tool(folders[worker], name), args, {
    cwd: folders[worker],
    stdio: "inherit",
    env,
  });
  if (status !== 0) process.exit(status ?? 1);
}

export function startWorker(name: WorkerName, options: WorkerOptions): ChildProcess {
  const { state, port, https = false, variables = {} } = options;
  const args = [
    "dev",
    // The build of the website is for one environment already.
    ...(name === "web" ? [] : ["--env", ""]),
    "--persist-to",
    // It has no data, and two that start in the same folder at once lock each other out.
    name === "web" ? join(state, "web") : state,
    "--ip",
    "127.0.0.1",
    "--port",
    `${port}`,
  ];
  args.push("--inspector-port", `${port + 1000}`);
  if (https) args.push("--local-protocol", "https", "--upstream-protocol", "https");
  // Stands in for Cloudflare Access. Must match OWNER_EMAIL in .dev.vars.
  if (name === "api") args.push("--var", "DEV_USER_EMAIL:owner@example.com");
  for (const [key, value] of Object.entries(variables)) args.push("--var", `${key}:${value}`);
  return start(name, "wrangler", args, state);
}

function start(name: WorkerName, command: string, args: string[], state: string): ChildProcess {
  const env = {
    ...process.env,
    WRANGLER_HIDE_BANNER: "true",
    // How Workers find each other. A folder per state keeps other sessions out.
    CLOUDFLARE_DEV_REGISTRY_PATH: join(state, "registry"),
  };
  return spawn(tool(folders[name], command), args, {
    cwd: folders[name],
    stdio: ["ignore", "inherit", "inherit"],
    env,
  });
}

/** The website from its source: what is changed there is on the screen right away. */
export const startWebsite = ({ state, port }: { state: string; port: number }) =>
  start("web", "vite", ["dev", "--port", `${port}`, "--strictPort"], state);

/** Ends every process, and this one, as soon as one ends or this one is stopped. */
export function stopTogether(processes: ChildProcess[]): void {
  const stop = () => {
    for (const child of processes) child.kill();
    process.exit();
  };
  for (const child of processes) child.on("exit", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
