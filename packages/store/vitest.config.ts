import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: "2026-12-17",
        d1Databases: ["DB"],
        r2Buckets: ["BUCKET"],
        bindings: { MIGRATIONS: await readD1Migrations("./migrations") },
      },
    })),
  ],
});
