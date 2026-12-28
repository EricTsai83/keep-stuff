// Runs KeepStuff locally and rebuilds the management UI when its source changes.
import { join } from "node:path";
import { prepareWorkers, startWorker, stopTogether, watchUi } from "./local-workers.ts";

const state = join(import.meta.dirname, "../.wrangler/state");

prepareWorkers(state);
stopTogether([
  startWorker("content", { state, port: 8787 }),
  startWorker("manage", { state, port: 8788 }),
  watchUi(),
]);
console.log("\nKeepStuff: http://localhost:8788\n");
