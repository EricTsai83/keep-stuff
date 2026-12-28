import { AppError, durableRecordSchema, type SaveDraftResult, schemas } from "@keepstuff/core";
import {
  findMissingBlobs,
  getItem,
  getSharingRecord,
  importRecord,
  listDeletions,
  publishVersion,
  putBlob,
  recordBackup,
  saveDraft,
} from "@keepstuff/store";
import { Hono, type MiddlewareHandler } from "hono";
import { requireScope, requireToken } from "../auth/tokens.ts";
import { type AppEnv, inMaintenance, storeOf } from "../context.ts";
import { parse, parseBody } from "../input.ts";
import { Presenter } from "../present.ts";
import {
  downloadHandler,
  getDraftHandler,
  getItemHandler,
  getVersionHandler,
  itemIdOf,
  listItemsHandler,
  setSharingHandler,
} from "./library.ts";

/** Restoring runs only while the installation is closed, and nothing else may write then. */
const onlyInMaintenance: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!inMaintenance(c.env)) {
    throw new AppError("FORBIDDEN", "Turn on maintenance mode before restoring a backup");
  }
  await next();
};
const notInMaintenance: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (inMaintenance(c.env) && !c.get("scopes")?.includes("restore")) {
    throw new AppError("UNAVAILABLE", "Maintenance is in progress. Try again later");
  }
  await next();
};

/** The API for the CLI and agents. Deleting is deliberately not part of it. */
export const api = new Hono<AppEnv>()
  .use(requireToken)
  .get("/items", requireScope("read"), listItemsHandler)
  .get("/items/:id", requireScope("read"), getItemHandler)
  .get("/items/:id/versions/:version", requireScope("read"), getVersionHandler)
  .get("/items/:id/versions/:version/files/:kind/:path{.+}", requireScope("read"), downloadHandler)
  .get("/items/:id/draft", requireScope("read"), getDraftHandler)
  .get("/items/:id/draft/files/:kind/:path{.+}", requireScope("read"), downloadHandler)
  .get("/items/:id/sharing", requireScope("read"), async (c) =>
    c.json({ sharing: await getSharingRecord(storeOf(c), c.get("actor"), itemIdOf(c)) }),
  )
  .get("/deletions", requireScope("read"), async (c) =>
    c.json({ deletions: await listDeletions(storeOf(c), c.get("actor")) }),
  )
  .post("/blobs/missing", requireScope("write", "publish", "restore"), async (c) => {
    const { sha256 } = await parseBody(c, schemas.missingBlobs);
    return c.json({ missing: await findMissingBlobs(storeOf(c), sha256) });
  })
  .put(
    "/blobs/:sha256",
    requireScope("write", "publish", "restore"),
    notInMaintenance,
    async (c) => {
      const sha256 = parse(schemas.sha256, c.req.param("sha256"));
      const size = Number(c.req.header("Content-Length") ?? Number.NaN);
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new AppError("INVALID_INPUT", "Content-Length is required");
      }
      const body = c.req.raw.body ?? new Blob([]).stream();
      await putBlob(storeOf(c), sha256, body, size);
      return c.json({ ok: true }, 201);
    },
  )
  .put("/items/:id/draft", requireScope("write"), notInMaintenance, async (c) => {
    const input = await parseBody(c, schemas.saveDraft);
    const id = itemIdOf(c);
    const saved = await saveDraft(storeOf(c), c.get("actor"), id, input);
    const manageUrl = new Presenter(c.env).manageUrl(id);
    return c.json({ ok: true, id, ...saved, manageUrl } satisfies SaveDraftResult);
  })
  .post("/items/:id/versions", requireScope("publish"), notInMaintenance, async (c) => {
    const input = await parseBody(c, schemas.publish);
    const id = itemIdOf(c);
    const result = await publishVersion(storeOf(c), c.get("actor"), id, input);
    const { item } = await getItem(storeOf(c), c.get("actor"), id);
    return c.json(new Presenter(c.env).published(item, result), 201);
  })
  .put("/items/:id/sharing", requireScope("share"), notInMaintenance, setSharingHandler)
  .post("/backups", requireScope("read"), async (c) => {
    await recordBackup(storeOf(c));
    return c.json({ ok: true });
  })
  .post("/restore/records", requireScope("restore"), onlyInMaintenance, async (c) => {
    const record = await parseBody(c, durableRecordSchema);
    await importRecord(storeOf(c), c.get("actor"), record);
    return c.json({ ok: true });
  });
