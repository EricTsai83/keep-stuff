// What `pnpm release` and `pnpm secrets` share: the production settings and a way to run Wrangler.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const PLACEHOLDERS = {
  "00000000-0000-0000-0000-000000000000": "the D1 database_id",
  "example.cloudflareaccess.com": "the Access team domain",
  '"ACCESS_AUD": ""': "the Access AUD tag",
};

/** In deployment order: the management Worker refers to the content Worker. */
export const APPS = ["content", "manage"] as const;
export type AppName = (typeof APPS)[number];

/** Stops before anything is deployed with the example values of the repository. */
export function requireSettings(): void {
  const problems = APPS.flatMap((app) => {
    const path = `apps/${app}/wrangler.jsonc`;
    const text = readFileSync(join(root, path), "utf8");
    const production = text.slice(text.indexOf('"production"'));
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
  // to. A release covers both Workers, so that would replace one with the code of the other.
  const { WRANGLER_CI_OVERRIDE_NAME, WRANGLER_CI_MATCH_TAG, ...env } = process.env;
  const { status } = spawnSync(join(cwd, "node_modules/.bin", tool), args, {
    cwd,
    env,
    input,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
  });
  if (status !== 0) process.exit(status ?? 1);
}
