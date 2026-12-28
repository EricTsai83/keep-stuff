import { AppError, managePolicy } from "@keepstuff/core";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type AccessKeys, remoteAccessKeys, requireOwner } from "./auth/access.ts";
import type { AppEnv } from "./context.ts";
import { admin } from "./routes/admin.ts";
import { api } from "./routes/api.ts";

/** Large enough for the file list of a full version. Files themselves are streamed. */
const JSON_LIMIT_BYTES = 1_000_000;
/** Open to everyone. Cloudflare Access must let the same paths through. See docs/operations.md. */
const PUBLIC_PATHS = ["/a/*", "/explore/*", "/_keepstuff/*"];
const UPLOAD_PATH = /^\/api\/v1\/blobs\/[^/]+$/;

export function createApp({ accessKeys = remoteAccessKeys }: { accessKeys?: AccessKeys } = {}) {
  const app = new Hono<AppEnv>();
  const limitJson = bodyLimit({
    maxSize: JSON_LIMIT_BYTES,
    onError: () => {
      throw new AppError("INVALID_INPUT", "The request is too large");
    },
  });

  app.onError((error, c) => {
    if (error instanceof AppError) return c.json(error.toBody(), error.status);
    console.error({ event: "request_failed", path: loggablePath(c.req.path), error: error.stack });
    const failure = new AppError("INTERNAL", "Something went wrong. Try again");
    return c.json(failure.toBody(), failure.status);
  });

  app.use(async (c, next) => {
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("Referrer-Policy", "no-referrer");
  });
  app.use((c, next) => (UPLOAD_PATH.test(c.req.path) ? next() : limitJson(c, next)));
  app.use("/api/*", noStore);
  app.use("/admin/api/*", noStore);

  // Share pages and the public list. A Worker that can only read renders them, so nothing that
  // readers can reach runs with write access.
  app.on(["GET", "HEAD"], PUBLIC_PATHS, async (c) => {
    const page = await c.env.PUBLIC_PAGES.fetch(c.req.raw);
    return new Response(page.body, page);
  });

  app.route("/api/v1", api);
  app.all("/api/*", notFound);

  // Everything below, including the UI's own files, needs the owner's sign-in.
  app.use(requireOwner(accessKeys));
  app.route("/admin/api", admin);
  app.all("/admin/*", notFound);
  app.get("*", async (c) => {
    const asset = await c.env.ASSETS.fetch(c.req.raw);
    const response = new Response(asset.body, asset);
    response.headers.set("Content-Security-Policy", managePolicy(c.env.CONTENT_ORIGIN));
    return response;
  });
  return app;
}

/** A share link is what grants access to its page, so links stay out of the logs. */
const loggablePath = (path: string) => (path.startsWith("/a/") ? "/a/" : path);

const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.res.headers.set("Cache-Control", "no-store");
};

function notFound(): never {
  throw new AppError("NOT_FOUND", "This endpoint does not exist");
}
