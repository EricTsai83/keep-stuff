import { runDailyMaintenance, runHourlyMaintenance } from "@keepstuff/store";
import { createApp } from "./app.ts";
import { inMaintenance } from "./context.ts";

const HOURLY = "0 * * * *";
const app = createApp();

export default {
  fetch: app.fetch,

  async scheduled({ cron }, env): Promise<void> {
    if (inMaintenance(env)) return;
    const store = { db: env.DB, bucket: env.BUCKET };
    // A failure is not caught: Cloudflare then lists the run as failed, and the next one retries.
    const result = await (cron === HOURLY
      ? runHourlyMaintenance(store)
      : runDailyMaintenance(store));
    console.log({ event: "maintenance_finished", cron, ...result });
  },
} satisfies ExportedHandler<Env>;
