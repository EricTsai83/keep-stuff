import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type DeletionEntry,
  type DraftDetail,
  type ItemDetail,
  isItemId,
  RECORD_SCHEMA_VERSION,
  type SharingRecord,
  type StoredFile,
  type VersionRecord,
  versionRecordSchema,
} from "@keepstuff/core";
import type { ApiClient } from "../api-client.ts";
import { uploadMissing } from "../content.ts";
import { CliError } from "../errors.ts";
import { printResult, progress } from "../output.ts";
import { downloadFiles } from "./library.ts";

/**
 * A backup is plain files. Each version keeps its pages under `site/`, ready to open:
 *
 *   backup.json                          marks the folder and records when it was last complete
 *   deletions.json                       everything that must stay deleted
 *   items/<id>/sharing.json
 *   items/<id>/versions/<n>/version.json, site/, source/
 *   items/<id>/draft/draft.json, site/, source/
 */
const MARKER = "backup.json";
const DELETIONS = "deletions.json";

type Marker = { schemaVersion: number; completedAt: string | null };

export async function exportCommand(api: ApiClient, options: { out: string; json: boolean }) {
  const { out } = options;
  await openBackup(out);
  const counts = { items: 0, newVersions: 0, removed: 0 };

  // Deletions first, so content that was withdrawn does not linger if this run stops early.
  const deletions = await api.listDeletions();
  await writeJson(join(out, DELETIONS), deletions);
  for (const { record, purgedAt } of deletions) {
    if (purgedAt && (await removeItem(out, record.itemId))) counts.removed++;
  }

  let cursor: string | undefined;
  do {
    const page = await api.listItems({ sort: "id", limit: "100", cursor });
    for (const { id } of page.items) {
      const item = await findUnlessDeleted(api, id);
      if (!item) continue;
      counts.newVersions += await exportItem(api, out, item);
      counts.items++;
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);

  const completedAt = new Date().toISOString();
  await writeJson(join(out, MARKER), { schemaVersion: RECORD_SCHEMA_VERSION, completedAt });
  await api.recordBackup();
  const text = `Backed up ${counts.items} items (${counts.newVersions} new versions) to ${out}`;
  printResult(options.json, { ok: true, out, completedAt, ...counts }, text);
}

/** Refuses folders that are not backups, because an export also removes purged items. */
async function openBackup(out: string): Promise<void> {
  const entries = await readdir(out).catch(() => []);
  if (entries.length === 0) {
    await mkdir(out, { recursive: true });
    await writeJson(join(out, MARKER), { schemaVersion: RECORD_SCHEMA_VERSION, completedAt: null });
    return;
  }
  await readMarker(out);
}

async function readMarker(folder: string): Promise<Marker> {
  const marker = await readJson<Marker>(join(folder, MARKER));
  if (!marker) throw new CliError("INVALID_INPUT", `${folder} is not a KeepStuff backup`);
  if (marker.schemaVersion !== RECORD_SCHEMA_VERSION) {
    throw new CliError("INVALID_INPUT", "This backup was made by another version of KeepStuff");
  }
  return marker;
}

async function removeItem(out: string, itemId: string): Promise<boolean> {
  if (!isItemId(itemId)) throw new CliError("INTERNAL", "The server sent an invalid item ID");
  const folder = join(out, "items", itemId);
  const existed = (await readdir(folder).catch(() => [])).length > 0;
  await rm(folder, { recursive: true, force: true });
  return existed;
}

async function findUnlessDeleted(api: ApiClient, id: string): Promise<ItemDetail | null> {
  try {
    return await api.getItem(id);
  } catch (error) {
    if (error instanceof CliError && error.code === "ITEM_DELETED") return null;
    throw error;
  }
}

async function exportItem(api: ApiClient, out: string, item: ItemDetail): Promise<number> {
  if (!isItemId(item.id)) throw new CliError("INTERNAL", "The server sent an invalid item ID");
  const folder = join(out, "items", item.id);
  let added = 0;
  for (const { version } of item.versions) {
    const target = join(folder, "versions", String(version));
    // Versions never change, so one that is complete does not need another look.
    if (await readJson(join(target, "version.json"))) continue;
    const detail = await api.getVersion(item.id, version);
    const record: VersionRecord = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      type: "version",
      ...detail,
    };
    await writeFolder(api, target, "version.json", record, detail);
    added++;
    progress(`${item.id} v${version}`);
  }
  if (item.draftRevision > 0) {
    const target = join(folder, "draft");
    const saved = await readJson<DraftDetail>(join(target, "draft.json"));
    if (saved?.revision !== item.draftRevision) {
      const draft = await api.getDraft(item.id);
      await writeFolder(api, target, "draft.json", draft, draft);
    }
  }
  const sharing = await api.getSharing(item.id);
  if (sharing) await writeJson(join(folder, "sharing.json"), sharing);
  return added;
}

/** Builds the folder aside and moves it into place, so a half-written one is never trusted. */
async function writeFolder(
  api: ApiClient,
  target: string,
  recordName: string,
  record: unknown,
  content: Parameters<typeof downloadFiles>[1],
): Promise<void> {
  const partial = `${target}.partial`;
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial, { recursive: true });
  await downloadFiles(api, content, content.files, (kind) => join(partial, kind));
  await writeJson(join(partial, recordName), record);
  await rm(target, { recursive: true, force: true });
  await rename(partial, target);
}

/** Loads a backup into an installation that is in maintenance mode. Safe to run again. */
export async function importCommand(api: ApiClient, folder: string, options: { json: boolean }) {
  await readMarker(folder);
  const deletions = await readJson<DeletionEntry[]>(join(folder, DELETIONS));
  if (!deletions) {
    throw new CliError(
      "INVALID_INPUT",
      `${DELETIONS} is missing, so deleted items could come back`,
    );
  }
  for (const { record } of deletions) await api.restoreRecord(record);

  const deleted = new Set(deletions.map(({ record }) => record.itemId));
  const ids = (await readdir(join(folder, "items")).catch(() => [])).filter(
    (id) => isItemId(id) && !deleted.has(id),
  );
  let versions = 0;
  for (const id of ids) {
    versions += await importItem(api, join(folder, "items", id), id);
    progress(id);
  }
  const result = { ok: true, items: ids.length, versions, deletions: deletions.length };
  printResult(options.json, result, `Restored ${ids.length} items and ${versions} versions`);
}

async function importItem(api: ApiClient, folder: string, id: string): Promise<number> {
  const versionsFolder = join(folder, "versions");
  const numbers = (await readdir(versionsFolder).catch(() => []))
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .sort((a, b) => a - b);
  for (const number of numbers) {
    const versionFolder = join(versionsFolder, String(number));
    const record = versionRecordSchema.parse(await readJson(join(versionFolder, "version.json")));
    await uploadMissing(api, localFiles(versionFolder, record.files));
    await api.restoreRecord(record);
  }
  const sharing = await readJson<SharingRecord>(join(folder, "sharing.json"));
  if (sharing) await api.restoreRecord(sharing);

  const draftFolder = join(folder, "draft");
  const draft = await readJson<DraftDetail>(join(draftFolder, "draft.json"));
  if (draft) await importDraft(api, draftFolder, id, draft);
  return numbers.length;
}

async function importDraft(api: ApiClient, folder: string, id: string, draft: DraftDetail) {
  const { title, summary, tags, baseVersion } = draft;
  const files = draft.files.map(({ kind, path, sha256 }) => ({ kind, path, sha256 }));
  await uploadMissing(api, localFiles(folder, draft.files));
  await api.saveDraft(id, {
    expectedRevision: 0,
    baseVersion,
    content: { title, summary, tags, files },
  });
}

const localFiles = (folder: string, files: StoredFile[]) =>
  files.map(({ kind, path, sha256 }) => ({ path, sha256, absolutePath: join(folder, kind, path) }));

async function writeJson(path: string, value: unknown): Promise<void> {
  const partial = `${path}.partial`;
  await writeFile(partial, `${JSON.stringify(value, null, 2)}\n`);
  await rename(partial, path);
}

async function readJson<T>(path: string): Promise<T | null> {
  const text = await readFile(path, "utf8").catch(() => null);
  return text === null ? null : (JSON.parse(text) as T);
}
