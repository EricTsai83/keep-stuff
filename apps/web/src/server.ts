import { httpsLocation, sitePolicy } from "@keepstuff/core";
import handler from "@tanstack/react-start/server-entry";
import { ask } from "./services.ts";

/**
 * Cloudflare sends these straight to the API Worker, so that the CLI works while the website does
 * not. See its wrangler.jsonc. They only get here where there are no routes, as on this computer.
 */
const API = ["/api", "/admin"];
const PUBLIC_PAGES = ["/a", "/explore"];

const isUnder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

declare module "@tanstack/react-start" {
  interface Register {
    server: { requestContext: { nonce: string } };
  }
}

export default {
  async fetch(request, env) {
    // Sign-ins must never travel in the clear, not even to be refused.
    const secure = httpsLocation(request.url, env.SITE_ORIGIN);
    if (secure) return new Response(null, { status: 308, headers: { Location: secure } });

    const response = await answer(request, env);
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "no-referrer");
    if (env.SITE_ORIGIN.startsWith("https:")) {
      response.headers.set("Strict-Transport-Security", "max-age=31536000");
    }
    return response;
  },
} satisfies ExportedHandler<Env>;

/** During development, Vite puts styles into the page that have just been changed. */
function allowInlineStyles(headers: Headers) {
  const policy = headers.get("Content-Security-Policy") ?? "";
  const open = policy.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'");
  headers.set("Content-Security-Policy", open);
}

async function answer(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (API.some((folder) => isUnder(path, folder))) return ask(env.API, request);
  if (PUBLIC_PAGES.some((folder) => isUnder(path, folder))) return ask(env.CONTENT, request);

  // The website only shows pages. Every change goes to the API.
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  // Start writes scripts into the page, and the policy only lets those with this word run.
  const nonce = crypto.randomUUID();
  const page = await handler.fetch(request, { context: { nonce } });
  const response = new Response(page.body, page);
  // A route that needs another policy has set its own by now.
  if (!response.headers.has("Content-Security-Policy")) {
    response.headers.set("Content-Security-Policy", sitePolicy(env.CONTENT_ORIGIN, nonce));
  }
  if (!response.headers.has("Cache-Control")) {
    response.headers.set("Cache-Control", response.ok ? "no-cache" : "no-store");
  }
  if (import.meta.env.DEV) allowInlineStyles(response.headers);
  return response;
}
