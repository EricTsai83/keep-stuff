import { sitePolicy } from "@keepstuff/core";
import handler from "@tanstack/react-start/server-entry";

type Context = {
  /** Start writes scripts into the page, and the policy only lets those with this word run. */
  nonce: string;
  /** What the page is made from, if that is known already. See read-public.ts. */
  answer?: Response | undefined;
};

declare module "@tanstack/react-start" {
  interface Register {
    server: { requestContext: Context };
  }
}

/** Makes a page. That takes more time than anything else here. */
export async function render(request: Request, env: Env, context: Context): Promise<Response> {
  const page = await handler.fetch(request, { context });
  const response = new Response(page.body, page);
  // A route that needs another policy has set its own by now.
  if (!response.headers.has("Content-Security-Policy")) {
    response.headers.set("Content-Security-Policy", sitePolicy(env.CONTENT_ORIGIN, context.nonce));
  }
  if (!response.headers.has("Cache-Control")) {
    response.headers.set("Cache-Control", response.ok ? "no-cache" : "no-store");
  }
  if (import.meta.env.DEV) allowInlineStyles(response.headers);
  return response;
}

/** During development, Vite puts styles into the page that have just been changed. */
function allowInlineStyles(headers: Headers) {
  const policy = headers.get("Content-Security-Policy") ?? "";
  const open = policy.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'");
  headers.set("Content-Security-Policy", open);
}
