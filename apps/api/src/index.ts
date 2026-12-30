import {
  runDailyMaintenance,
  runHourlyMaintenance,
  type Store,
  storeLayer,
} from "@keepstuff/store";
import * as Effect from "effect/Effect";
import { createApp } from "./app.ts";
import { inMaintenance } from "./context.ts";

const HOURLY = "0 * * * *";
const app = createApp();

export default {
  fetch: app.fetch,

  async scheduled({ cron }, env): Promise<void> {
    if (inMaintenance(env)) return;
    // A failure is not caught: Cloudflare then lists the run as failed, and the next one retries.
    const result = await (cron === HOURLY
      ? run(runHourlyMaintenance(), env)
      : run(runDailyMaintenance(), env));
    console.log({ event: "maintenance_finished", cron, ...result });
  },
} satisfies ExportedHandler<Env>;

const run = <A, E>(maintenance: Effect.Effect<A, E, Store>, env: Env) =>
  Effect.runPromise(Effect.provide(maintenance, storeLayer(env)));
