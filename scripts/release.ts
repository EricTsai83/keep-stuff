// Updates the production database and deploys both Workers.
//
//   pnpm release                 normal operation
//   pnpm release --maintenance   closes the installation, for restoring a backup
import { parseArgs } from "node:util";
import { APPS, requireSettings, run } from "./production.ts";

const { values } = parseArgs({ options: { maintenance: { type: "boolean", default: false } } });
const production = ["--env", "production"];

requireSettings();
run("manage", "vite", ["build"]);
run("manage", "wrangler", ["d1", "migrations", "apply", "DB", "--remote", ...production]);
for (const app of APPS) {
  run(app, "wrangler", ["deploy", ...production, "--var", `MAINTENANCE:${values.maintenance}`]);
}
if (values.maintenance) console.log('\nClosed. Run "pnpm release" to open again.');
