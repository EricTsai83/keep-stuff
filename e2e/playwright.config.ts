import { defineConfig, devices } from "@playwright/test";
import { SITE_ORIGIN } from "./addresses.ts";

export default defineConfig({
  // The README pictures are only taken when somebody asks for them.
  testDir: process.env.README_PICTURES ? "pictures" : "tests",
  globalSetup: "./screen.ts",
  fullyParallel: true,
  workers: 3,
  forbidOnly: Boolean(process.env.CI),
  reporter: [
    ["list"],
    ["./busy.ts"],
    ...(process.env.CI ? [["html", { open: "never" }] as const] : []),
  ],
  use: {
    baseURL: SITE_ORIGIN,
    ignoreHTTPSErrors: true,
    locale: "zh-TW",
    timezoneId: "Asia/Taipei",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          args: [
            // Chrome keeps public sites from framing this computer. Real installations are public.
            "--disable-features=LocalNetworkAccessChecks",
            // `ignoreHTTPSErrors` alone misses connections that Chrome opens ahead of time.
            "--ignore-certificate-errors",
          ],
        },
      },
    },
    { name: "webkit", use: devices["Desktop Safari"] },
  ],
  webServer: {
    command: "node server.ts",
    // The content host starts last, and this is what the site gets from it.
    url: `${SITE_ORIGIN}/explore/index.json`,
    ignoreHTTPSErrors: true,
    timeout: 90_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
  },
});
