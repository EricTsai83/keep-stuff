import { AppError, httpsLocation, managePolicy } from "@keepstuff/core";
import { isTransientFailure } from "@keepstuff/store";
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
const RETRY_AFTER_SECONDS = "2";
/** Vite puts a hash of the content in these names. */
const HASHED_ASSET = /^\/assets\/.+\.(?:js|css|svg|png|woff2)$/;

export function createApp({ accessKeys = remoteAccessKeys }: { accessKeys?: AccessKeys } = {}) {
  const app = new Hono<AppEnv>();
  const limitJson = bodyLimit({
    maxSize: JSON_LIMIT_BYTES,
    onError: () => {
      throw new AppError("INVALID_INPUT", "The request is too large");
    },
  });

  app.onError((error, c) => {
    const failure = error instanceof AppError ? error : toAppError(error);
    if (failure !== error || failure.code === "INTERNAL") {
      const path = loggablePath(c.req.path);
      console.error({ event: "request_failed", path, code: failure.code, error: error.stack });
    }
    if (failure.code === "UNAVAILABLE") c.header("Retry-After", RETRY_AFTER_SECONDS);
    return c.json(failure.toBody(), failure.status);
  });

  // Sign-ins and tokens must never travel in the clear, not even to be refused.
  app.use(async (c, next) => {
    const secure = httpsLocation(c.req.url, c.env.SITE_ORIGIN);
    if (secure) return c.redirect(secure, 308);
    await next();
    if (c.env.SITE_ORIGIN.startsWith("https:")) {
      c.res.headers.set("Strict-Transport-Security", "max-age=31536000");
    }
  });

  app.use(async (c, next) => {
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("Referrer-Policy", "no-referrer");
  });
  app.use((c, next) => (UPLOAD_PATH.test(c.req.path) ? next() : limitJson(c, next)));
  app.use("/api/*", noStore);
  app.use("/admin/api/*", noStore);
  app.use("/api/*", logWrites);
  app.use("/admin/api/*", logWrites);

  // Share pages and the public list. A Worker that can only read renders them, so nothing that
  // readers can reach runs with write access.
  app.on(["GET", "HEAD"], PUBLIC_PATHS, async (c) => {
    try {
      const page = await c.env.PUBLIC_PAGES.fetch(c.req.raw);
      return new Response(page.body, page);
    } catch (error) {
      console.error({ event: "public_pages_failed", error: String(error) });
      // Open share pages keep their content on a 503 and ask again later.
      return c.text("暫時無法開啟，請稍後再試。", 503, {
        "Cache-Control": "no-store",
        "Retry-After": RETRY_AFTER_SECONDS,
      });
    }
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
    // An unknown path answers with the UI's HTML, which must not be kept under an asset's name.
    const isHtml = response.headers.get("Content-Type")?.startsWith("text/html") ?? true;
    if (response.ok && HASHED_ASSET.test(c.req.path) && !isHtml) {
      response.headers.set("Cache-Control", "private, max-age=31536000, immutable");
    }
    return response;
  });
  return app;
}

/** A share link is what grants access to its page, so links stay out of the logs. */
const loggablePath = (path: string) => (path.startsWith("/a/") ? "/a/" : path);

/** An outage is worth a retry with the same input. Anything else would fail again. */
function toAppError(error: Error): AppError {
  return isTransientFailure(error)
    ? new AppError("UNAVAILABLE", "Storage is not available right now. Try again")
    : new AppError("INTERNAL", "Something went wrong. Try again");
}

/** Who changed what, without its content. Uploads are left out: a publish names its files. */
const logWrites: MiddlewareHandler<AppEnv> = async (c, next) => {
  const started = Date.now();
  await next();
  const isWrite = c.req.method !== "GET" && c.req.method !== "HEAD";
  const scopes = c.get("scopes"); // Undefined for strangers, who cannot fill the log.
  if (!isWrite || scopes === undefined || c.req.path.startsWith("/api/v1/blobs/")) return;
  // Token names tell agents apart. The owner's name is an email address and stays out.
  const by = scopes === null ? "owner" : c.get("actor").name;
  console.log({
    event: "write",
    method: c.req.method,
    path: c.req.path,
    by,
    status: c.res.status,
    milliseconds: Date.now() - started,
  });
};

const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.res.headers.set("Cache-Control", "no-store");
};

function notFound(): never {
  throw new AppError("NOT_FOUND", "This endpoint does not exist");
}
