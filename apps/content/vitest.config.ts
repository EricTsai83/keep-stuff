import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          MIGRATIONS: await readD1Migrations("../../packages/store/migrations"),
          PREVIEW_SIGNING_KEY: "test-key",
          SITE_ORIGIN: "https://site.example",
          CONTENT_ORIGIN: "https://pages.example",
        },
      },
    })),
  ],
});
