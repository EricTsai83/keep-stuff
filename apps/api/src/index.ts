import {
  cleanUpGuests,
  runDailyMaintenance,
  runHourlyMaintenance,
  type Store,
  startGuestCleanup,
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
    if (cron === HOURLY) {
      const cleanup = await run(startGuestCleanup, env);
      const [own] = await Promise.allSettled([run(runHourlyMaintenance(), env)]);
      // A trial ends on time, also while something of the owner's waits to be repaired.
      const isCurrent = own.status === "fulfilled" && own.value.state === "current";
      const guests = await run(
        cleanUpGuests(cleanup, { ownerEmail: env.OWNER_EMAIL, isCurrent }),
        env,
      );
      if (own.status === "rejected") throw own.reason;
      console.log({ event: "maintenance_finished", cron, ...own.value, guests });
      return;
    }
    // A failure is not caught: Cloudflare then lists the run as failed, and the next one retries.
    const result = await run(runDailyMaintenance(), env);
    console.log({ event: "maintenance_finished", cron, ...result });
  },
} satisfies ExportedHandler<Env>;

const run = <A, E>(maintenance: Effect.Effect<A, E, Store>, env: Env) =>
  Effect.runPromise(Effect.provide(maintenance, storeLayer(env)));
