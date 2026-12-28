import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/**/*.test.ts"] },
  plugins: [
    cloudflareTest(async () => ({
      miniflare: {
        compatibilityDate: "2026-12-17",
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
        serviceBindings: {
          ASSETS: () => new Response("<title>UI</title>"),
          PUBLIC_PAGES: (request) => new Response(`public ${new URL(request.url).pathname}`),
        },
      },
    })),
  ],
});
