// Starts the installations that the tests use, each with an empty database.
import { rmSync } from "node:fs";
import { get } from "node:https";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { prepareWorkers, startWorker, stopTogether } from "../scripts/local-workers.ts";
import { CONTENT_ORIGIN, RESTORE_ORIGIN, SITE_ORIGIN } from "./addresses.ts";

const main = join(import.meta.dirname, ".wrangler/main");
const restore = join(import.meta.dirname, ".wrangler/restore");
const portOf = (origin: string) => Number(new URL(origin).port);

for (const state of [main, restore]) rmSync(state, { recursive: true, force: true });
prepareWorkers(main, restore);
const manage = startWorker("manage", {
  state: main,
  port: portOf(SITE_ORIGIN),
  https: true,
  variables: { CONTENT_ORIGIN, SITE_ORIGIN },
});
const restoreTarget = startWorker("manage", {
  state: restore,
  port: portOf(RESTORE_ORIGIN),
  https: true,
  variables: { CONTENT_ORIGIN, SITE_ORIGIN: RESTORE_ORIGIN, MAINTENANCE: "true" },
});
stopTogether([manage, restoreTarget]);
await Promise.all([SITE_ORIGIN, RESTORE_ORIGIN].map(untilReady));

// Playwright starts the tests once this one answers, so it comes last.
const content = startWorker("content", {
  state: main,
  port: portOf(CONTENT_ORIGIN),
  https: true,
  variables: { CONTENT_ORIGIN, SITE_ORIGIN },
});
stopTogether([manage, restoreTarget, content]);

async function untilReady(origin: string): Promise<void> {
  while (!(await answers(origin))) await setTimeout(200);
}

function answers(origin: string): Promise<boolean> {
  return new Promise((resolve) => {
    // The local certificate is self-signed.
    get(origin, { rejectUnauthorized: false }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    }).on("error", () => resolve(false));
  });
}
