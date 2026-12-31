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

/**
 * When somebody leaves a page that is still loading its scripts, Safari breaks them off as if they
 * were missing. The router then loads the same page again, and the link that was pressed does nothing.
 * It has to wait until the page is gone. If it stays after all, as with a download, it may go on.
 */
const routerThatLetsPeopleLeave: Plugin = {
  name: "router-that-lets-people-leave",
  transform(code, id) {
    if (!id.includes("/@tanstack/react-router/dist/esm/lazyRouteComponent.js")) return null;
    if (!code.includes("loadPromise = importer().then(")) {
      this.error("The router loads the parts of a page in another way now");
    }
    return {
      code: `${code.replace("importer().then(", "unlessLeaving(importer).then(")}
async function unlessLeaving(importer) {
  if (typeof window === "undefined") return importer();
  let leaving = false;
  const leave = () => {
    leaving = true;
  };
  window.addEventListener("beforeunload", leave);
  try {
    return await importer();
  } catch (error) {
    if (leaving) await new Promise((resolve) => setTimeout(resolve, 10_000));
    throw error;
  } finally {
    window.removeEventListener("beforeunload", leave);
  }
}`,
      map: null,
    };
  },
};

export default defineConfig({
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tanstackStart(),
    react(),
    tailwindcss(),
    sonnerWithoutStyles,
    routerThatLetsPeopleLeave,
  ],
  publicDir: "../../packages/theme/public",
  build: {
    // Everyone may read this folder, also with Cloudflare Access. See docs/operations.md.
    assetsDir: "_keepstuff/assets",
    assetsInlineLimit: 0,
  },
});
