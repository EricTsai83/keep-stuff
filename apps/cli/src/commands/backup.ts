import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type DeletionEntry,
  type DraftDetail,
  fingerprint,
  type ItemDetail,
  isItemId,
  RECORD_SCHEMA_VERSION,
  type SharingRecord,
  type StoredFile,
  schemas,
  sha256Hex,
  sharingRecordSchema,
  type VersionRecord,
  versionRecordSchema,
} from "@keepstuff/core";
import type { ApiClient } from "../api-client.ts";
import { forEachLimit } from "../concurrency.ts";
import { uploadMissing } from "../content.ts";
import { CliError, type CliErrorCode } from "../errors.ts";
import { printResult, progress } from "../output.ts";
import { downloadFiles } from "./library.ts";

const PARALLEL_ITEMS = 4;
/** An item can change while it is being copied. Each attempt starts from its current state. */
const COPY_ATTEMPTS = 3;

/**
 * A backup is plain files. Each version keeps its pages under `site/`, ready to open:
 *
 *   backup.json                          marks the folder and records when it was last complete
 *   deletions.json                       everything that must stay deleted
 *   items/<id>/sharing.json
 *   items/<id>/versions/<n>/version.json, site/, source/
 *   items/<id>/draft/draft.json, site/, source/
 *
 * Names with `.replaced-<time>` at the end are copies of what the server no longer has. See
 * `setAside`.
 */
const MARKER = "backup.json";
const DELETIONS = "deletions.json";

type Marker = { schemaVersion: number; completedAt: string | null };

export async function exportCommand(
  api: ApiClient,
  options: { out: string; json: boolean; verify?: boolean },
) {
  const { out } = options;
  await openBackup(out);
  const counts = { items: 0, newVersions: 0, removed: 0 };
  const replaced: string[] = [];
  const failed: FailedItem[] = [];
  const copyDeletions = async () => {
    // A deletion is forever. One the server no longer knows was forgotten by its database.
    const known = (await readJson<DeletionEntry[]>(join(out, DELETIONS))) ?? [];
    const listed = await api.listDeletions();
    const byItem = new Map([...known, ...listed].map((entry) => [entry.record.itemId, entry]));
    const deletions = [...byItem.values()];
    await writeJson(join(out, DELETIONS), deletions);
    for (const { record, purgedAt } of deletions) {
      if (purgedAt && (await removeItem(out, record.itemId))) counts.removed++;
    }
  };

  // The server refuses this while it is being restored, see `exportItem`.
  const isOpen = () => api.listDeletions();
  // Deletions first, so content that was withdrawn does not linger if this run stops early.
  await copyDeletions();

  let cursor: string | undefined;
  do {
    const page = await api.listItems({ sort: "id", limit: "100", cursor });
    const ids = page.items.map(({ id }) => id);
    await forEachItem(ids, failed, isOpen, async (id) => {
      const added = await copyItem(api, out, id, replaced, options.verify ?? false);
      if (added === null) return;
      counts.newVersions += added;
      counts.items++;
    });
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  // And last, or an item deleted in the meantime would come back with this backup.
  await copyDeletions();

  if (failed.length > 0) {
    const message = `${failed.length} items could not be backed up. The other ${counts.items} are`;
    throw new CliError("BACKUP_INCOMPLETE", message, { out, ...counts, replaced, failed });
  }
  const completedAt = new Date().toISOString();
  await writeJson(join(out, MARKER), { schemaVersion: RECORD_SCHEMA_VERSION, completedAt });
  await api.recordBackup();
  const text = `Backed up ${counts.items} items (${counts.newVersions} new versions) to ${out}`;
  printResult(options.json, { ok: true, out, completedAt, ...counts, replaced }, text);
}

type FailedItem = { id: string; message: string };
/** Without permission, every other item would fail the same way. */
const STOPS_EVERYTHING = new Set<CliErrorCode>(["UNAUTHORIZED", "FORBIDDEN"]);

/**
 * Copies a few items at a time. A damaged one is noted and does not keep out the others. Whether
 * the server is unavailable for all of them is what `checkServer` finds out: it throws then.
 */
function forEachItem(
  ids: string[],
  failed: FailedItem[],
  checkServer: () => Promise<unknown>,
  copy: (id: string) => Promise<void>,
) {
  return forEachLimit(ids, PARALLEL_ITEMS, async (id) => {
    try {
      await copy(id);
    } catch (error) {
      if (error instanceof CliError && STOPS_EVERYTHING.has(error.code)) throw error;
      if (error instanceof CliError && error.code === "UNAVAILABLE") await checkServer();
      const message = error instanceof Error ? error.message : String(error);
      failed.push({ id, message });
      progress(`${id}: ${message}`);
    }
  });
}

/** Copies what is new about an item. Returns null if it is gone by now. */
async function copyItem(
  api: ApiClient,
  out: string,
  id: string,
  replaced: string[],
  verify: boolean,
): Promise<number | null> {
  for (let attempt = 1; ; attempt++) {
    const item = await findItem(api, id);
    if (typeof item === "string") return null;
    try {
      return await exportItem(api, out, item, replaced, verify);
    } catch (error) {
      const current = await findItem(api, id);
      if (typeof current === "string") return null;
      const hasChanged =
        current.draftRevision !== item.draftRevision ||
        current.latestVersion !== item.latestVersion;
      if (!hasChanged || attempt === COPY_ATTEMPTS) throw error;
    }
  }
}

/** Refuses folders that are not backups, because an export also removes purged items. */
async function openBackup(out: string): Promise<void> {
  const entries = await readdir(out).catch(ignoreMissing);
  if (!entries?.length) {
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
  const existed = (await readdir(folder).catch(ignoreMissing)) !== null;
  await rm(folder, { recursive: true, force: true });
  return existed;
}

async function findItem(api: ApiClient, id: string): Promise<ItemDetail | "deleted" | "unknown"> {
  try {
    return await api.getItem(id);
  } catch (error) {
    if (error instanceof CliError && error.code === "ITEM_DELETED") return "deleted";
    if (error instanceof CliError && error.code === "NOT_FOUND") return "unknown";
    throw error;
  }
}

async function exportItem(
  api: ApiClient,
  out: string,
  item: ItemDetail,
  replaced: string[],
  verify: boolean,
): Promise<number> {
  if (!isItemId(item.id)) throw new CliError("INTERNAL", "The server sent an invalid item ID");
  // Without these, every saved copy would seem to be of something else and be set aside.
  const isComparable =
    item.versions.every((version) => typeof version.fingerprint === "string") &&
    (item.draftRevision === 0 || typeof item.draftFingerprint === "string");
  if (!isComparable) {
    throw new CliError("INTERNAL", "The server is older than this CLI. Update the server first");
  }
  const folder = join(out, "items", item.id);
  const versionsFolder = join(folder, "versions");
  // Asked first, because the server refuses it while it is being restored. What a database went
  // back to must not replace the copies here.
  const sharing = await api.getSharing(item.id);
  // It may be about a version published just now, which this copy would then share without having.
  const { latestVersion } = await api.getItem(item.id);
  if (latestVersion !== item.latestVersion) throw changedMeanwhile();

  // Everything that belongs to something else goes away before anything is added. If this run
  // stops halfway, the folder lacks something, but it never shares what nobody agreed to.
  const sharingPath = join(folder, "sharing.json");
  const savedSharing = await readSaved(sharingPath, (json) => {
    const { data } = sharingRecordSchema.safeParse(json);
    return data?.itemId === item.id ? data : null;
  });
  if (savedSharing && !isSameDecision(savedSharing, sharing)) {
    if (savedSharing !== DAMAGED && sharing && sharing.revision > savedSharing.revision) {
      await rm(sharingPath);
    } else await setAside(sharingPath, `${item.id} sharing`, replaced);
  }
  const listed = new Map(item.versions.map((version) => [version.version, version]));
  const saved = new Set<number>();
  for (const number of await versionNumbers(versionsFolder)) {
    const target = join(versionsFolder, String(number));
    const record = await readSaved(join(target, "version.json"), async (json) => {
      const { data } = versionRecordSchema.safeParse(json);
      const isThis = data?.itemId === item.id && data.version === number;
      return isThis && (await isGenuine(data)) ? data : null;
    });
    const current = listed.get(number);
    const isCurrent =
      record !== null &&
      record !== DAMAGED &&
      record.fingerprint === current?.fingerprint &&
      record.publishedAt === current.publishedAt;
    if (isCurrent) {
      // A copy that lacks something is made again, or the backup would only look complete.
      if (await isComplete(target, record.files, verify)) saved.add(number);
    } else await setAside(target, `${item.id} v${number}`, replaced);
  }
  const draftFolder = join(folder, "draft");
  const isSameDraft = (draft: DraftDetail) =>
    draft.revision === item.draftRevision && draft.fingerprint === item.draftFingerprint;
  const savedDraft = await readSaved(join(draftFolder, "draft.json"), (json) =>
    asDraftOf(item.id, json),
  );
  let hasDraft = false;
  if (savedDraft === DAMAGED) await setAside(draftFolder, `${item.id} draft`, replaced);
  else if (savedDraft && isSameDraft(savedDraft)) {
    hasDraft = await isComplete(draftFolder, savedDraft.files, verify);
  } else if (savedDraft && savedDraft.revision >= item.draftRevision) {
    await setAside(draftFolder, `${item.id} draft`, replaced);
  }

  let added = 0;
  for (const { version, fingerprint } of item.versions) {
    if (saved.has(version)) continue;
    const detail = await api.getVersion(item.id, version);
    if (detail.fingerprint !== fingerprint) throw changedMeanwhile();
    if (!(await isGenuine(detail))) throw damagedOnServer(`v${version}`);
    const record: VersionRecord = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      type: "version",
      ...detail,
    };
    const target = join(versionsFolder, String(version));
    await writeFolder(api, target, "version.json", record, detail);
    added++;
    progress(`${item.id} v${version}`);
  }
  if (item.draftRevision > 0 && !hasDraft) {
    const draft = await api.getDraft(item.id);
    if (!isSameDraft(draft)) throw changedMeanwhile();
    if (!(await isGenuine(draft))) throw damagedOnServer("draft");
    await writeFolder(api, draftFolder, "draft.json", draft, draft);
  }
  if (sharing) await writeJson(sharingPath, sharing);
  return added;
}

/** What was read belongs to another state than the item did, so the copy starts again. */
const changedMeanwhile = () =>
  new CliError("VERSION_CONFLICT", "The item changed during the backup. Run it again");

const damagedOnServer = (name: string) =>
  new CliError("INTERNAL", `The server's list of files for ${name} is damaged`);

/** Recomputes what identifies the content. A list that lost a file would look complete without. */
async function isGenuine(content: { fingerprint: string }): Promise<boolean> {
  const { success, data } = schemas.versionContent.safeParse(content);
  return success && (await fingerprint(data)) === content.fingerprint;
}

async function asDraftOf(id: string, json: unknown): Promise<DraftDetail | null> {
  const draft = json as DraftDetail | null;
  return draft?.itemId === id && Number.isInteger(draft.revision) && (await isGenuine(draft))
    ? draft
    : null;
}

const DAMAGED = "damaged";
/** Reads what an earlier export wrote. One that makes no sense is made again, not trusted. */
async function readSaved<T>(
  path: string,
  check: (json: unknown) => T | null | Promise<T | null>,
): Promise<T | typeof DAMAGED | null> {
  try {
    const json = await readJson<unknown>(path);
    return json === null ? null : ((await check(json)) ?? DAMAGED);
  } catch (error) {
    if (error instanceof CliError) return DAMAGED;
    throw error;
  }
}

/** Tells whether all files of a saved copy are there. Comparing sizes is quick, hashes are sure. */
async function isComplete(folder: string, files: StoredFile[], verify: boolean): Promise<boolean> {
  for (const { kind, path, size, sha256 } of files) {
    const target = join(folder, kind, path);
    const info = await stat(target).catch(ignoreMissing);
    if (info?.size !== size) return false;
    if (verify && (await sha256Hex(await readFile(target))) !== sha256) return false;
  }
  return true;
}

function isSameDecision(a: SharingRecord | typeof DAMAGED, b: SharingRecord | null): boolean {
  if (a === DAMAGED) return false;
  const essence = ({ revision, visibility, publicId }: SharingRecord) =>
    JSON.stringify([revision, visibility, publicId]);
  return b !== null && essence(a) === essence(b);
}

/**
 * Version and revision numbers are used again after the server's database went back in time. The
 * older copy may be the last one, so it is kept, under a name that an import passes over.
 */
async function setAside(target: string, name: string, replaced: string[]): Promise<void> {
  await rename(target, `${target}.replaced-${Date.now()}`);
  replaced.push(name);
  progress(`${name}: the saved copy is not what the server has. It was set aside`);
}

async function versionNumbers(versionsFolder: string): Promise<number[]> {
  const names = await readdir(versionsFolder).catch(ignoreMissing);
  const numbers = (names ?? []).filter((name) => /^\d+$/.test(name)).map(Number);
  return numbers.sort((a, b) => a - b);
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
  const ids = ((await readdir(join(folder, "items")).catch(ignoreMissing)) ?? []).filter(
    (id) => isItemId(id) && !deleted.has(id),
  );
  const counts = { items: 0, versions: 0, deletions: deletions.length };
  const conflicts: string[] = [];
  const failed: FailedItem[] = [];
  const isReachable = () => api.listItems({ sort: "id", limit: "1" });
  await forEachItem(ids, failed, isReachable, async (id) => {
    // Deleted after this backup was made, so there is nothing to restore.
    if ((await findItem(api, id)) === "deleted") return progress(`${id}: deleted, skipped`);
    const versions = await importItem(api, join(folder, "items", id), id, conflicts);
    counts.versions += versions;
    counts.items++;
    progress(id);
  });
  if (failed.length > 0) {
    const message = `${failed.length} items could not be restored. The other ${counts.items} are`;
    throw new CliError("RESTORE_INCOMPLETE", message, { ...counts, conflicts, failed });
  }
  const result = { ok: true, ...counts, conflicts };
  const text = `Restored ${counts.items} items and ${counts.versions} versions`;
  const kept = `Kept what was already there: ${conflicts.join(", ")}`;
  const lines = [text, ...(conflicts.length ? [kept] : [])];
  printResult(options.json, result, lines.join("\n"));
}

/**
 * Adds to an installation that still has data. What it already holds is newer and stays. Returns
 * whether the backup's was added.
 */
async function unlessConflict(
  code: "VERSION_CONFLICT" | "DRAFT_CONFLICT",
  name: string,
  conflicts: string[],
  restore: () => Promise<unknown>,
): Promise<boolean> {
  try {
    await restore();
    return true;
  } catch (error) {
    if (!(error instanceof CliError && error.code === code)) throw error;
    conflicts.push(name);
    progress(`${name}: kept the one that is already there`);
    return false;
  }
}

async function importItem(
  api: ApiClient,
  folder: string,
  id: string,
  conflicts: string[],
): Promise<number> {
  const versionsFolder = join(folder, "versions");
  let restored = 0;
  let hasConflict = false;
  for (const number of await versionNumbers(versionsFolder)) {
    const versionFolder = join(versionsFolder, String(number));
    const name = `v${number}/version.json`;
    const json = await readJson(join(versionFolder, "version.json"));
    const record = readRecord(versionRecordSchema, json, id, name);
    if (record.version !== number) throw new CliError("INVALID_INPUT", `${name} is damaged`);
    await uploadMissing(api, localFiles(versionFolder, record.files));
    const isRestored = await unlessConflict("VERSION_CONFLICT", `${id} v${number}`, conflicts, () =>
      api.restoreRecord(record),
    );
    if (!isRestored) {
      // Later versions, and who may see them, were decided for a page that is not this one.
      hasConflict = true;
      break;
    }
    restored++;
  }
  const sharing = await readJson(join(folder, "sharing.json"));
  if (sharing && !hasConflict) {
    await api.restoreRecord(readRecord(sharingRecordSchema, sharing, id, "sharing.json"));
  }

  const draftFolder = join(folder, "draft");
  const json = await readJson<unknown>(join(draftFolder, "draft.json"));
  if (json) {
    // Nothing else checks this: the server takes it for a draft that was just written.
    const draft = await asDraftOf(id, json);
    if (!draft) throw new CliError("INVALID_INPUT", "draft/draft.json is damaged");
    await unlessConflict("DRAFT_CONFLICT", `${id} draft`, conflicts, () =>
      importDraft(api, draftFolder, id, draft),
    );
  }
  return restored;
}

/** Files in the wrong folder would restore one item as another. */
function readRecord<T extends { itemId: string }>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  json: unknown,
  id: string,
  name: string,
): T {
  const parsed = schema.safeParse(json);
  if (parsed.success && parsed.data.itemId === id) return parsed.data;
  throw new CliError("INVALID_INPUT", `${name} is damaged`);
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

/** Null only if the file does not exist. A damaged one must not pass for an item without it. */
async function readJson<T>(path: string): Promise<T | null> {
  const text = await readFile(path, "utf8").catch(ignoreMissing);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError("INVALID_INPUT", `${path} is damaged`);
  }
}

function ignoreMissing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}
