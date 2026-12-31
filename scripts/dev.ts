// Runs KeepStuff locally. Changes to its source show up right away.
import { join } from "node:path";
import { prepareWorkers, startWebsite, startWorker, stopTogether } from "./local-workers.ts";

const state = join(import.meta.dirname, "../.wrangler/state");

prepareWorkers(state);
stopTogether([
  startWorker("content", { state, port: 8787 }),
  startWorker("api", { state, port: 8789 }),
  startWebsite({ state, port: 8788 }),
]);
console.log("\nKeepStuff: http://localhost:8788/dashboard\n");
