import {
  AppError,
  PREVIEW_LIFETIME_SECONDS,
  previewPath,
  type SystemStatus,
  schemas,
  signPreviewToken,
} from "@keepstuff/core";
import {
  createToken,
  deleteItem,
  getDraft,
  getItem,
  getSystemStatus,
  getVersion,
  listTokens,
  rebuildStep,
  restoreVersion,
  revokeToken,
} from "@keepstuff/store";
import { Hono, type MiddlewareHandler } from "hono";
import { requireSameOrigin } from "../auth/access.ts";
import { type AppEnv, inMaintenance, storeOf } from "../context.ts";
import { parseBody, parseVersion } from "../input.ts";
import { Presenter } from "../present.ts";
import {
  getItemHandler,
  getVersionHandler,
  itemIdOf,
  listItemsHandler,
  setSharingHandler,
} from "./library.ts";

const REBUILD_PATH = "/system/rebuild";
const OPEN_DURING_MAINTENANCE =
  /^\/admin\/api\/(?:system\/rebuild|tokens(?:\/[^/]+)?|items\/[^/]+\/sharing)$/;

/**
 * During maintenance only a restore may write. That includes tokens, because an installation
 * with an empty database has none for the CLI to restore a backup with.
 */
const closedDuringMaintenance: MiddlewareHandler<AppEnv> = async (c, next) => {
  const isWrite = c.req.method !== "GET" && c.req.method !== "HEAD";
  const isOpen = OPEN_DURING_MAINTENANCE.test(c.req.path);
  if (isWrite && !isOpen && inMaintenance(c.env)) {
    throw new AppError("UNAVAILABLE", "Maintenance is in progress. Try again later");
  }
  await next();
};

/** The owner may hide what a restore brought back before anyone can see it, but not share. */
const onlyWithdrawDuringMaintenance: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { visibility } = await parseBody(c, schemas.share);
  if (visibility !== "private" && inMaintenance(c.env)) {
    throw new AppError("UNAVAILABLE", "Maintenance is in progress. Share it afterwards");
  }
  await next();
};

/** The API of the management UI. The owner is already signed in at this point. */
export const admin = new Hono<AppEnv>()
  .use(requireSameOrigin, closedDuringMaintenance)
  .get("/items", listItemsHandler)
  .get("/items/:id", getItemHandler)
  .get("/items/:id/versions/:version", getVersionHandler)
  .put("/items/:id/sharing", onlyWithdrawDuringMaintenance, setSharingHandler)
  .post("/items/:id/versions/:version/restore", async (c) => {
    const { expectedVersion } = await parseBody(c, schemas.restoreVersion);
    const id = itemIdOf(c);
    const version = parseVersion(c.req.param("version"));
    const store = storeOf(c);
    const result = await restoreVersion(store, c.get("actor"), id, version, expectedVersion);
    const { item } = await getItem(store, c.get("actor"), id);
    return c.json(new Presenter(c.env).published(item, result), 201);
  })
  .post("/items/:id/previews", async (c) => {
    const target = await parseBody(c, schemas.createPreview);
    const itemId = itemIdOf(c);
    if (target.type === "version") {
      await getVersion(storeOf(c), c.get("actor"), itemId, target.number);
    } else {
      const { revision } = await getDraft(storeOf(c), c.get("actor"), itemId);
      if (revision !== target.number) {
        throw new AppError("DRAFT_CONFLICT", "The draft changed", { currentRevision: revision });
      }
    }
    const expiresAt = Math.floor(Date.now() / 1000) + PREVIEW_LIFETIME_SECONDS;
    const token = await signPreviewToken({ itemId, target, expiresAt }, c.env.PREVIEW_SIGNING_KEY);
    return c.json({
      url: c.env.CONTENT_ORIGIN + previewPath(token),
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    });
  })
  .delete("/items/:id", async (c) => {
    const input = await parseBody(c, schemas.deleteItem);
    const result = await deleteItem(storeOf(c), c.get("actor"), itemIdOf(c), input);
    return c.json({ ok: true, ...result });
  })
  .get("/tokens", async (c) => c.json({ tokens: await listTokens(storeOf(c), c.get("actor")) }))
  .post("/tokens", async (c) => {
    const input = await parseBody(c, schemas.createToken);
    return c.json(await createToken(storeOf(c), c.get("actor"), input), 201);
  })
  .delete("/tokens/:tokenId", async (c) => {
    await revokeToken(storeOf(c), c.get("actor"), c.req.param("tokenId"));
    return c.json({ ok: true });
  })
  .get("/system", async (c) => {
    const status = await getSystemStatus(storeOf(c));
    return c.json({ ...status, maintenance: inMaintenance(c.env) } satisfies SystemStatus);
  })
  .post(REBUILD_PATH, async (c) => {
    if (!inMaintenance(c.env)) {
      throw new AppError("FORBIDDEN", "Turn on maintenance mode before rebuilding");
    }
    const cursor = c.req.query("cursor") ?? null;
    return c.json(await rebuildStep(storeOf(c), c.get("actor"), cursor));
  });
