// Updates the production database and deploys the Workers.
//
//   pnpm release                     normal operation. Opens a closed site only after a rebuild
//   pnpm release --maintenance       closes the installation, for restoring a backup
//   pnpm release --without-rebuild   opens it again if nothing was restored
//
// In CI it never decides whether the installation is open. It stops while the site is closed, and
// what it deploys keeps the setting that is in place, in case someone closes the site meanwhile.
import { parseArgs } from "node:util";
import {
  APPS,
  forgetRuns,
  readSiteState,
  requireOpenSite,
  requireRebuild,
  requireSettings,
  run,
  waitUntilClosed,
} from "./production.ts";

const { values } = parseArgs({
  options: {
    maintenance: { type: "boolean", default: false },
    "without-rebuild": { type: "boolean", default: false },
  },
});
const production = ["--env", "production"];
const isAutomatic = Boolean(process.env.CI) && !values.maintenance;
const mode = isAutomatic ? ["--keep-vars"] : ["--var", `MAINTENANCE:${values.maintenance}`];

requireSettings();
if (isAutomatic) await requireOpenSite();
run("web", "vite", ["build"]);
run("manage", "wrangler", ["d1", "migrations", "apply", "DB", "--remote", ...production]);
if (isAutomatic)
  await requireOpenSite(); // Someone may have closed it during the build.
else if (values.maintenance) forgetRuns();
else {
  const state = await readSiteState();
  if (state !== "open") {
    if (!values["without-rebuild"]) requireRebuild(state);
    forgetRuns();
  }
}
for (const app of APPS) {
  // The website has no data to close, and its build knows the environment.
  run(app, "wrangler", ["deploy", ...(app === "web" ? [] : [...production, ...mode])]);
}
if (values.maintenance) {
  await waitUntilClosed();
  console.log('\nClosed. Run "pnpm release" to open again.');
}
