// Starts the installations that the tests use, each with an empty database.
import { rmSync } from "node:fs";
import { get } from "node:https";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  buildWebsite,
  fillDatabase,
  prepareWorkers,
  startWorker,
  stopTogether,
} from "../scripts/local-workers.ts";
import {
  API_PORT,
  CONTENT_ORIGIN,
  RESTORE_API_PORT,
  RESTORE_ORIGIN,
  SITE_ORIGIN,
} from "./addresses.ts";
import { SIGN_IN, visitorsSql } from "./support/visitor.ts";

const main = join(import.meta.dirname, ".wrangler/main");
const restore = join(import.meta.dirname, ".wrangler/restore");
const portOf = (origin: string) => Number(new URL(origin).port);

for (const state of [main, restore]) rmSync(state, { recursive: true, force: true });
prepareWorkers(main, restore);
fillDatabase(main, visitorsSql());
buildWebsite();
const site = { CONTENT_ORIGIN, SITE_ORIGIN };
/** Each picture would start a browser of its own. */
const withoutPictures = { DEV_NO_THUMBNAILS: "true" };
const restoring = { CONTENT_ORIGIN, SITE_ORIGIN: RESTORE_ORIGIN };
// Browsers and the CLI only know the website, which passes on what is for the API.
const installations = [
  startWorker("api", {
    state: main,
    port: API_PORT,
    https: true,
    variables: { ...site, ...SIGN_IN, ...withoutPictures },
  }),
  startWorker("api", {
    state: restore,
    port: RESTORE_API_PORT,
    https: true,
    variables: { ...restoring, ...withoutPictures, MAINTENANCE: "true" },
  }),
  startWorker("web", { state: main, port: portOf(SITE_ORIGIN), https: true, variables: site }),
  startWorker("web", {
    state: restore,
    port: portOf(RESTORE_ORIGIN),
    https: true,
    variables: restoring,
  }),
];
stopTogether(installations);
await Promise.all([SITE_ORIGIN, RESTORE_ORIGIN].map(untilReady));

// Playwright starts the tests once this one answers, so it comes last.
const content = startWorker("content", {
  state: main,
  port: portOf(CONTENT_ORIGIN),
  https: true,
  variables: site,
});
stopTogether([...installations, content]);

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
