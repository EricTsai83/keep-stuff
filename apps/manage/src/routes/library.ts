import { AppError, FILE_KINDS, schemas } from "@keepstuff/core";
import {
  getDraft,
  getItem,
  getVersion,
  listItems,
  openLibraryFile,
  setSharing,
} from "@keepstuff/store";
import { type AppContext, storeOf } from "../context.ts";
import { parse, parseBody, parseVersion } from "../input.ts";
import { Presenter } from "../present.ts";

/** Handlers that the token API and the management UI share. */

export const itemIdOf = (c: AppContext) => parse(schemas.itemId, c.req.param("id"));

export async function listItemsHandler(c: AppContext) {
  const input = parse(schemas.listItems, c.req.query());
  const { items, nextCursor } = await listItems(storeOf(c), c.get("actor"), input);
  const present = new Presenter(c.env);
  return c.json({ items: items.map((item) => present.item(item)), nextCursor });
}

export async function getItemHandler(c: AppContext) {
  const { item, versions } = await getItem(storeOf(c), c.get("actor"), itemIdOf(c));
  return c.json(new Presenter(c.env).itemDetail(item, versions));
}

export async function getVersionHandler(c: AppContext) {
  const version = parseVersion(c.req.param("version"));
  return c.json(await getVersion(storeOf(c), c.get("actor"), itemIdOf(c), version));
}

export async function getDraftHandler(c: AppContext) {
  return c.json(await getDraft(storeOf(c), c.get("actor"), itemIdOf(c)));
}

export async function setSharingHandler(c: AppContext) {
  const input = await parseBody(c, schemas.share);
  const itemId = itemIdOf(c);
  const sharing = await setSharing(storeOf(c), c.get("actor"), itemId, input);
  return c.json(new Presenter(c.env).shared(itemId, sharing));
}

/** Always a download: author files must never render on the management domain. */
export async function downloadHandler(c: AppContext) {
  const kind = FILE_KINDS.find((value) => value === c.req.param("kind"));
  const path = c.req.param("path");
  if (!kind || !path) throw new AppError("NOT_FOUND", "The file does not exist");
  const version = c.req.param("version");
  const from = version === undefined ? "draft" : { version: parseVersion(version) };
  const opened = await openLibraryFile(storeOf(c), c.get("actor"), itemIdOf(c), from, kind, path);
  return c.body(opened.body, 200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": "attachment",
    "Content-Length": String(opened.file.size),
    ETag: `"${opened.file.sha256}"`,
  });
}
