import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Whichever test signs in first also waits for Better Auth to load: seconds on a busy computer.
  test: { include: ["test/**/*.test.ts"], testTimeout: 20_000 },
  plugins: [
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: "2026-12-17",
        // Without a limit on requests, only the owner can come in. Tests about others bring one.
        d1Databases: ["DB"],
        r2Buckets: ["BUCKET"],
        bindings: {
          MIGRATIONS: await readD1Migrations("../../packages/store/migrations"),
          PREVIEW_SIGNING_KEY: "test-key",
          CONTENT_ORIGIN: "https://pages.example",
          SITE_ORIGIN: "https://manage.example",
          ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com",
          ACCESS_AUD: "audience",
          OWNER_EMAIL: "owner@example.com",
          MAINTENANCE: "false",
        },
      },
    })),
  ],
});
