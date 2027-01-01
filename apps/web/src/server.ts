import { httpsLocation } from "@keepstuff/core";
import { HOME } from "./addresses.ts";
import { pastHome } from "./owner-only.ts";
import { isPublicPage, publicPage } from "./public-pages.ts";
import { render } from "./render.ts";
import { ask } from "./services.ts";

export { PublicPages } from "./public-pages.ts";

/**
 * Cloudflare sends these straight to the API Worker, so that the API works while the website does
 * not. See its wrangler.jsonc. They only get here where there are no routes, as on this computer.
 */
const API = ["/api", "/admin"];

const isUnder = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** The way in, for every request. Nothing in front of it keeps what it answers. */
export default {
  async fetch(request, env, context) {
    // Sign-ins must never travel in the clear, not even to be refused.
    const secure = httpsLocation(request.url, env.SITE_ORIGIN);
    if (secure) return new Response(null, { status: 308, headers: { Location: secure } });

    const answered = await answer(request, env, context);
    // The headers of what comes from elsewhere cannot be changed.
    const response = new Response(request.method === "HEAD" ? null : answered.body, answered);
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "no-referrer");
    if (env.SITE_ORIGIN.startsWith("https:")) {
      response.headers.set("Strict-Transport-Security", "max-age=31536000");
    }
    return response;
  },
} satisfies ExportedHandler<Env>;

async function answer(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (API.some((folder) => isUnder(url.pathname, folder))) return ask(env.API, request);

  // The website only shows pages. Every change goes to the API.
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }

  if (isPublicPage(url)) {
    const further = url.pathname === HOME ? await pastHome(request) : null;
    return further ?? publicPage(request, context);
  }
  return render(request, env, { nonce: crypto.randomUUID() });
}
