// Starts the two Workers on this computer. Used by `pnpm dev` and by the browser tests.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const folders = { content: join(root, "apps/content"), manage: join(root, "apps/manage") };

/** Runs the installed tool directly, so stopping it does not leave a wrapper's child behind. */
const tool = (folder: string, name: string) => join(folder, "node_modules/.bin", name);

type WorkerOptions = {
  /** Folder of the local database and bucket. Workers with the same folder share their data. */
  state: string;
  port: number;
  https?: boolean;
  variables?: Record<string, string>;
};

/** Creates the local secrets and database, and builds the management UI. */
export function prepareWorkers(...states: string[]): void {
  for (const folder of Object.values(folders)) {
    const secrets = join(folder, ".dev.vars");
    if (!existsSync(secrets)) copyFileSync(`${secrets}.example`, secrets);
  }
  for (const state of states) {
    run(
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "--env",
      "",
      "--persist-to",
      state,
    );
  }
  run("vite", "build");
}

function run(name: string, ...args: string[]): void {
  const env = { ...process.env, CI: "1", WRANGLER_HIDE_BANNER: "true" }; // CI skips the questions.
  const { status } = spawnSync(tool(folders.manage, name), args, {
    cwd: folders.manage,
    stdio: "inherit",
    env,
  });
  if (status !== 0) process.exit(status ?? 1);
}

export function startWorker(name: keyof typeof folders, options: WorkerOptions): ChildProcess {
  const { state, port, https = false, variables = {} } = options;
  const args = [
    "dev",
    "--env",
    "",
    "--persist-to",
    state,
    "--ip",
    "127.0.0.1",
    "--port",
    `${port}`,
  ];
  args.push("--inspector-port", `${port + 1000}`);
  if (https) args.push("--local-protocol", "https");
  // Stands in for Cloudflare Access. Must match OWNER_EMAIL in .dev.vars.
  if (name === "manage") args.push("--var", "DEV_USER_EMAIL:owner@example.com");
  for (const [key, value] of Object.entries(variables)) args.push("--var", `${key}:${value}`);
  const env = {
    ...process.env,
    WRANGLER_HIDE_BANNER: "true",
    // How Workers find each other. A folder per state keeps other sessions out.
    WRANGLER_REGISTRY_PATH: join(state, "registry"),
  };
  return spawn(tool(folders[name], "wrangler"), args, {
    cwd: folders[name],
    stdio: ["ignore", "inherit", "inherit"],
    env,
  });
}

export function watchUi(): ChildProcess {
  return spawn(tool(folders.manage, "vite"), ["build", "--watch"], {
    cwd: folders.manage,
    stdio: "ignore",
  });
}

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
