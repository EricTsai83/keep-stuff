import { defineConfig } from "vitest/config";

// Without the plugins of vite.config.ts: the tests look at the Worker that it has built.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
