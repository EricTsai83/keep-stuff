import tailwindcss from "@tailwindcss/vite";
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
  root: "ui",
  plugins: [react(), tailwindcss(), sonnerWithoutStyles],
  build: { outDir: "../dist/ui", emptyOutDir: true, assetsInlineLimit: 0 },
});
