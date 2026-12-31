import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Sonner adds its styles to the page with a script, which the page's policy forbids. The same
 * styles are part of styles.css.
 */
const sonnerWithoutStyles: Plugin = {
  name: "sonner-without-styles",
  transform(code, id) {
    if (!id.includes("/sonner/dist/index")) return null;
    const without = code.replace(/^__insertCSS\(.*\);?$/m, "");
    if (without === code) this.error("Sonner adds its styles in another way now");
    return { code: without, map: null };
  },
};

export default defineConfig({
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tanstackStart(),
    react(),
    tailwindcss(),
    sonnerWithoutStyles,
  ],
  publicDir: "../../packages/theme/public",
  build: {
    // Everyone may read this folder, also with Cloudflare Access. See docs/operations.md.
    assetsDir: "_keepstuff/assets",
    assetsInlineLimit: 0,
  },
});
