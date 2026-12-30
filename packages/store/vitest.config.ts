import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tests with more than a thousand records take seconds on a busy computer.
  test: { testTimeout: 20_000 },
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
