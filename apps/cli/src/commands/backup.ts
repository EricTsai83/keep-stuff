import { join, resolve } from "node:path";
import { inspect } from "node:util";
import {
  DeletionEntry,
  DraftDetail,
  fingerprint,
  type ItemDetail,
  isItemId,
  RECORD_SCHEMA_VERSION,
  SHARE_KEY_PARAMETER,
  SharingRecord,
  type StoredFile,
  sha256Hex,
  VersionContent,
  VersionRecord,
} from "@keepstuff/core";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";
import { ApiClient } from "../api-client.ts";
import { uploadMissing } from "../content.ts";
import { configDirectory } from "../credentials.ts";
import { checkFolderName, orNull, readJson, writeJson } from "../disk.ts";
import { CliError, type CliErrorCode, hasCode, internal, invalidInput } from "../errors.ts";
import { isLock, lockFolder } from "../folder-lock.ts";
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
 * `setAside`. Those with `.partial` or `.previous` are left from an export that was killed. See
 * `copiesOf`.
 */
const MARKER = "backup.json";
const DELETIONS = "deletions.json";
const SHARING = "sharing.json";
/** A decision that holds no more, until the next one is saved. */
const OUTDATED_SHARING = "sharing.json.outdated";

const Marker = Schema.Struct({ schemaVersion: Schema.Number });
const Deletions = Schema.Array(DeletionEntry);

type ExportOptions = { out: string; json: boolean; verify?: boolean };

export const exportCommand = Effect.fn("export")(function* (options: ExportOptions) {
  yield* checkFolderName(options.out);
  const folder = resolve(options.out); // Looking and writing have to mean the same one.
  const { confirm, untilTaken } = yield* openBackup(folder);
  const exporting = Effect.provideService(exportTo(folder, options), FolderLock, confirm);
  yield* Effect.raceFirst(exporting, untilTaken);
}, Effect.scoped);

/** Comes before every change to what is saved, which another export may have taken over by now. */
const FolderLock = Context.Reference<Effect.Effect<void, CliError>>("keepstuff/FolderLock", {
  defaultValue: () => Effect.void,
});
const confirmLock = Effect.flatMap(FolderLock, (confirm) => confirm);

const exportTo = Effect.fn("exportTo")(function* (out: string, options: ExportOptions) {
  const api = yield* ApiClient;
  const counts = { items: 0, newVersions: 0, removed: 0 };
  const replaced: string[] = [];
  const failed: FailedItem[] = [];
  const copyDeletions = Effect.gen(function* () {
    // A deletion is forever. One the server no longer knows was forgotten by its database.
    const known = (yield* readJson(join(out, DELETIONS), Deletions)) ?? [];
    const listed = yield* api.listDeletions();
    yield* confirmLock;
    const byItem = new Map([...known, ...listed].map((entry) => [entry.record.itemId, entry]));
    const deletions = [...byItem.values()];
    yield* writeJson(join(out, DELETIONS), deletions);
    for (const { record, purgedAt } of deletions) {
      if (purgedAt && (yield* removeItem(out, record.itemId))) counts.removed++;
    }
  });

  // The server refuses this while it is being restored, see `exportItem`.
  const checkOpen = api.listDeletions();
  // Deletions first, so content that was withdrawn does not linger if this run stops early.
  yield* copyDeletions;

  let cursor: string | undefined;
  do {
    const page = yield* api.listItems({ sort: "id", limit: 100, cursor });
    const ids = page.items.map(({ id }) => id);
    yield* forEachItem(
      ids,
      failed,
      checkOpen,
      Effect.fnUntraced(function* (id) {
        yield* confirmLock;
        const added = yield* copyItem(out, id, replaced, options.verify ?? false);
        if (added === null) return;
        counts.newVersions += added;
        counts.items++;
      }),
    );
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  // And last, or an item deleted in the meantime would come back with this backup.
  yield* copyDeletions;

  if (failed.length > 0) {
    return yield* new CliError({
      code: "BACKUP_INCOMPLETE",
      message: `${failed.length} items could not be backed up. The other ${counts.items} are`,
      details: { out: options.out, ...counts, replaced, failed },
    });
  }
  yield* confirmLock;
  const completedAt = new Date(yield* Clock.currentTimeMillis).toISOString();
  yield* writeJson(join(out, MARKER), { schemaVersion: RECORD_SCHEMA_VERSION, completedAt });
  yield* api.recordBackup();
  const text = `Backed up ${counts.items} items (${counts.newVersions} new versions) to ${options.out}`;
  yield* printResult(
    options.json,
    { ok: true, out: options.out, completedAt, ...counts, replaced },
    text,
  );
});

type FailedItem = { id: string; message: string };
/** Without permission, every other item would fail the same way. */
const STOPS_EVERYTHING = new Set<CliErrorCode>(["UNAUTHORIZED", "FORBIDDEN"]);

/**
 * Copies a few items at a time. A damaged one is noted and does not keep out the others, nor does
 * one that this CLI has a bug with. Whether the server is unavailable for all of them is what
 * `checkServer` finds out: it fails then.
 */
const forEachItem = <R>(
  ids: readonly string[],
  failed: FailedItem[],
  checkServer: Effect.Effect<unknown, CliError>,
  copy: (id: string) => Effect.Effect<void, CliError | PlatformError, R>,
) =>
  Effect.forEach(
    ids,
    (id) =>
      Effect.catch(
        Effect.catchDefect(copy(id), (defect) =>
          // Only this shows where the bug is.
          Effect.andThen(progress(inspect(defect)), Effect.fail(internal(String(defect)))),
        ),
        Effect.fnUntraced(function* (error) {
          if (error instanceof CliError && STOPS_EVERYTHING.has(error.code)) return yield* error;
          if (hasCode(error, "UNAVAILABLE")) yield* checkServer;
          failed.push({ id, message: error.message });
          yield* progress(`${id}: ${error.message}`);
        }),
      ),
    { concurrency: PARALLEL_ITEMS, discard: true },
  );

/** Copies what is new about an item. Returns null if it is gone by now. */
const copyItem = Effect.fn("copyItem")(function* (
  out: string,
  id: string,
  replaced: string[],
  verify: boolean,
) {
  for (let attempt = 1; ; attempt++) {
    const item = yield* findItem(id);
    if (typeof item === "string") return null;
    const result = yield* Effect.result(exportItem(out, item, replaced, verify));
    if (result._tag === "Success") return result.success;
    const current = yield* findItem(id);
    if (typeof current === "string") return null;
    const hasChanged =
      current.draftRevision !== item.draftRevision ||
      current.draftFingerprint !== item.draftFingerprint ||
      !hasSameVersions(current, item);
    if (!hasChanged || attempt === COPY_ATTEMPTS) return yield* Effect.fail(result.failure);
  }
});

/**
 * Refuses folders that are not backups, because an export also removes purged items. Keeps out
 * others until this one ends, because each would replace what the other is still using.
 */
const openBackup = Effect.fn("openBackup")(function* (out: string) {
  const fs = yield* FileSystem.FileSystem;
  const isEmpty = Effect.map(orNull(fs.readDirectory(out)), (names) => !names?.some(isEntry));
  if (!(yield* isEmpty)) yield* checkMarker(out);
  yield* fs.makeDirectory(out, { recursive: true });
  const lock = yield* lockFolder(out, "write");
  if (yield* isEmpty) {
    const marker = { schemaVersion: RECORD_SCHEMA_VERSION, completedAt: null };
    yield* writeJson(join(out, MARKER), marker);
  }
  return lock;
});

/** The first export of a folder may have been killed while it was marking it, or before that. */
const isEntry = (name: string) => !isLock(name) && name !== partialOf(MARKER);

const checkMarker = Effect.fn("checkMarker")(function* (folder: string) {
  const marker = yield* readJson(join(folder, MARKER), Marker);
  if (!marker) return yield* invalidInput(`${folder} is not a KeepStuff backup`);
  if (marker.schemaVersion !== RECORD_SCHEMA_VERSION) {
    return yield* invalidInput("This backup was made by another version of KeepStuff");
  }
});

const removeItem = Effect.fn("removeItem")(function* (out: string, itemId: string) {
  if (!isItemId(itemId)) return yield* internal("The server sent an invalid item ID");
  const fs = yield* FileSystem.FileSystem;
  const folder = join(out, "items", itemId);
  const existed = (yield* orNull(fs.readDirectory(folder))) !== null;
  yield* confirmLock;
  yield* fs.remove(folder, { recursive: true, force: true });
  return existed;
});

const findItem = Effect.fn("findItem")(function* (id: string) {
  const api = yield* ApiClient;
  return yield* api.getItem(id).pipe(
    Effect.catch((error): Effect.Effect<ItemDetail | "deleted" | "unknown", CliError> => {
      if (error.code === "ITEM_DELETED") return Effect.succeed("deleted");
      if (error.code === "NOT_FOUND") return Effect.succeed("unknown");
      return Effect.fail(error);
    }),
  );
});

const exportItem = Effect.fn("exportItem")(function* (
  out: string,
  item: ItemDetail,
  replaced: string[],
  verify: boolean,
) {
  const api = yield* ApiClient;
  const fs = yield* FileSystem.FileSystem;
  if (!isItemId(item.id)) return yield* internal("The server sent an invalid item ID");
  // Without it, the saved draft would seem to be of something else and be set aside.
  if (item.draftRevision > 0 && item.draftFingerprint === null) {
    return yield* internal("The server is older than this CLI. Update the server first");
  }
  // An older server reads the two one after the other, and a publish can come in between.
  if (item.latestVersion > 0 && !item.versions.some((v) => v.version === item.latestVersion)) {
    return yield* changedMeanwhile();
  }
  const folder = join(out, "items", item.id);
  // Asked first, because the server refuses it while it is being restored. What a database went
  // back to must not replace the copies here.
  const sharing = yield* api.getSharing(item.id);
  if (sharing && sharing.itemId !== item.id) {
    return yield* internal("The server sent the sharing of another item");
  }

  // Everything that belongs to something else goes away before anything is added, and who may see
  // the item comes before its versions. If this run stops halfway, the folder lacks something, but
  // it never shares what nobody agreed to.
  const sharingPath = join(folder, SHARING);
  const outdatedPath = join(folder, OUTDATED_SHARING);
  const readDecision = (path: string) =>
    readSaved(path, SharingRecord, (record) => Effect.succeed(record.itemId === item.id));
  const savedSharing = yield* readDecision(sharingPath);
  // An earlier decision stays until the next one is saved. It is about what is there already.
  if (savedSharing && !(yield* mayStay(folder, savedSharing, sharing))) {
    // In one step that needs no space, and that tells an import that there was a decision. The name
    // is taken if an export was stopped right after it had saved the one that goes now.
    if (yield* fs.exists(outdatedPath)) {
      yield* setAside(sharingPath, sharingPath, `${item.id} sharing`, replaced);
    } else {
      yield* confirmLock;
      yield* fs.rename(sharingPath, outdatedPath);
    }
  }
  // The decision may be about a version published just now, which this copy would then share without
  // having.
  if (!hasSameVersions(yield* api.getItem(item.id), item)) return yield* changedMeanwhile();

  const saveSharing = Effect.gen(function* () {
    yield* confirmLock;
    if (sharing) {
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* writeJson(sharingPath, sharing);
    }
    const outdated = yield* readDecision(outdatedPath);
    if (outdated === null) return;
    yield* confirmLock;
    if (isEarlier(outdated, sharing)) yield* fs.remove(outdatedPath);
    else yield* setAside(outdatedPath, sharingPath, `${item.id} sharing`, replaced);
  });
  // This one shares nothing. Without it, versions that nobody ever got to see could be added to a
  // page that is still shared somewhere else.
  if (sharing?.visibility === "private") yield* saveSharing;
  const listed = new Map(item.versions.map((version) => [version.version, version]));
  const saved = new Set<number>();
  for (const number of yield* versionNumbers(folder)) {
    const current = listed.get(number);
    const isSaved = yield* settleCopies(placeOfVersion(folder, item.id, number), {
      name: `${item.id} v${number}`,
      isCurrent: (record) =>
        record.fingerprint === current?.fingerprint && record.publishedAt === current.publishedAt,
      isReplaceable: () => false,
      verify,
      replaced,
    });
    if (isSaved) saved.add(number);
  }
  const draftPlace = placeOfDraft(folder, item.id);
  const isSameDraft = (draft: DraftDetail) =>
    draft.revision === item.draftRevision && draft.fingerprint === item.draftFingerprint;
  const hasDraft = yield* settleCopies(draftPlace, {
    name: `${item.id} draft`,
    isCurrent: isSameDraft,
    isReplaceable: (draft) => draft.revision < item.draftRevision,
    verify,
    replaced,
  });

  // From here on, there is nothing in the folder that this is not about.
  if (sharing?.visibility !== "private") yield* saveSharing;
  let added = 0;
  for (const { version, fingerprint, publishedAt } of item.versions) {
    if (saved.has(version)) continue;
    const detail = yield* api.getVersion(item.id, version);
    const isListed =
      detail.itemId === item.id &&
      detail.version === version &&
      detail.fingerprint === fingerprint &&
      detail.publishedAt === publishedAt;
    if (!isListed) return yield* changedMeanwhile();
    if (!(yield* isGenuine(detail))) return yield* damagedOnServer(`v${version}`);
    const record: VersionRecord = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      type: "version",
      ...detail,
    };
    yield* writeFolder(placeOfVersion(folder, item.id, version), record);
    added++;
    yield* progress(`${item.id} v${version}`);
  }
  if (item.draftRevision > 0 && !hasDraft) {
    const draft = yield* api.getDraft(item.id);
    if (draft.itemId !== item.id || !isSameDraft(draft)) return yield* changedMeanwhile();
    if (!(yield* isGenuine(draft))) return yield* damagedOnServer("draft");
    yield* writeFolder(draftPlace, draft);
  }
  return added;
});

/** Numbers are not enough. A server that went back in time uses them again. */
function hasSameVersions(a: ItemDetail, b: ItemDetail): boolean {
  const essence = ({ latestVersion, versions }: ItemDetail) =>
    JSON.stringify([
      latestVersion,
      versions.map((one) => [one.version, one.fingerprint, one.publishedAt]),
    ]);
  return essence(a) === essence(b);
}

/** What was read belongs to another state than the item did, so the copy starts again. */
const changedMeanwhile = () =>
  new CliError({
    code: "VERSION_CONFLICT",
    message: "The item changed during the backup. Run it again",
  });

const damagedOnServer = (name: string) =>
  internal(`The server's list of files for ${name} is damaged`);

/** Recomputes what identifies the content. A list that lost a file would look complete without. */
const isGenuine = Effect.fn("isGenuine")(function* (content: { readonly fingerprint: string }) {
  const known = Schema.decodeUnknownOption(VersionContent)(content);
  return Option.isSome(known) && (yield* fingerprint(known.value)) === content.fingerprint;
});

const DAMAGED = "damaged";
/** Reads what an earlier export wrote. One that makes no sense is made again, not trusted. */
const readSaved = Effect.fn("readSaved")(function* <A>(
  path: string,
  schema: Schema.ConstraintDecoder<A>,
  isRight: (record: A) => Effect.Effect<boolean>,
) {
  const record = yield* readJson(path, schema).pipe(
    Effect.catchTag("CliError", () => Effect.succeed(DAMAGED as typeof DAMAGED)),
  );
  if (record === null || record === DAMAGED) return record;
  return (yield* isRight(record as A)) ? (record as A) : DAMAGED;
});

/** Tells whether all files of a saved copy are there. Comparing sizes is quick, hashes are sure. */
const isComplete = Effect.fn("isComplete")(function* (
  folder: string,
  files: readonly StoredFile[],
  verify: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  for (const { kind, path, size, sha256 } of files) {
    const target = join(folder, kind, path);
    const info = yield* orNull(fs.stat(target));
    if (info === null || Number(info.size) !== size) return false;
    if (verify && (yield* sha256Hex(yield* fs.readFile(target))) !== sha256) return false;
  }
  return true;
});

/** Tells whether a file has a decision that holds no more. */
const isFormerSharing = (name: string) =>
  name === OUTDATED_SHARING || name.startsWith(`${SHARING}.replaced-`);

type SavedSharing = SharingRecord | typeof DAMAGED;
/** Otherwise the server went back in time, and the two belong to different histories. */
const isEarlier = (saved: SavedSharing, next: SharingRecord | null): saved is SharingRecord =>
  saved !== DAMAGED && next !== null && next.revision > saved.revision;

/**
 * Tells whether a saved decision may stay until the next one is saved. It has to go if the next one
 * lets in fewer people. Also if there is a copy that was never moved into its place: the decision
 * may be older than that one, and once it is in its place, an import would take the decision to be
 * about it as well.
 */
const mayStay = Effect.fn("mayStay")(function* (
  folder: string,
  saved: SavedSharing,
  next: SharingRecord | null,
) {
  if (isSameDecision(saved, next)) return true;
  if (!isEarlier(saved, next)) return false;
  if (saved.visibility === "private") return true;
  if (!next || !letsInAll(next, saved)) return false;
  return !(yield* Effect.orElseSucceed(hasLeftover(folder, saved.itemId), () => true));
});

function isSameDecision(a: SavedSharing, b: SharingRecord | null): boolean {
  if (a === DAMAGED) return false;
  const essence = ({ revision, visibility, publicId }: SharingRecord) =>
    JSON.stringify([revision, visibility, publicId]);
  return b !== null && essence(a) === essence(b);
}

/**
 * Version and revision numbers are used again after the server's database went back in time. The
 * older copy may be the last one, so it is kept, under a name that an import passes over.
 */
const setAside = Effect.fn("setAside")(function* (
  copy: string,
  target: string,
  name: string,
  replaced: string[],
) {
  const fs = yield* FileSystem.FileSystem;
  yield* confirmLock;
  let time = yield* Clock.currentTimeMillis;
  while (yield* fs.exists(`${target}.replaced-${time}`)) time++;
  yield* fs.rename(copy, `${target}.replaced-${time}`);
  replaced.push(name);
  yield* progress(`${name}: a saved copy is not what the server has. It was set aside`);
});

/** Lists the saved versions, also those whose folder is only there under another name. */
const versionNumbers = Effect.fn("versionNumbers")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const names = (yield* orNull(fs.readDirectory(join(folder, "versions")))) ?? [];
  const numbers = names.flatMap((name) => /^(\d+)(?:\.previous|\.partial)?$/.exec(name)?.[1] ?? []);
  return [...new Set(numbers.map(Number))].sort((a, b) => a - b);
});

type Content = VersionRecord | DraftDetail;
/** Where a version or a draft belongs in a backup, and what tells that a record is about it. */
type Place<A extends Content> = {
  readonly target: string;
  readonly recordName: string;
  readonly schema: Schema.ConstraintDecoder<A>;
  readonly isRight: (record: A) => Effect.Effect<boolean>;
};
const placeOfVersion = (folder: string, id: string, number: number): Place<VersionRecord> => ({
  target: join(folder, "versions", String(number)),
  recordName: "version.json",
  schema: VersionRecord,
  isRight: (record) =>
    record.itemId === id && record.version === number ? isGenuine(record) : Effect.succeed(false),
});
const placeOfDraft = (folder: string, id: string): Place<DraftDetail> => ({
  target: join(folder, "draft"),
  recordName: "draft.json",
  schema: DraftDetail,
  isRight: (record) => (record.itemId === id ? isGenuine(record) : Effect.succeed(false)),
});

/** Reads the record of a copy, which may still be in another folder than its own. */
const readCopy = <A extends Content>(folder: string, place: Place<A>) =>
  readSaved(join(folder, place.recordName), place.schema, place.isRight);

/** The record of a copy that is being downloaded. It gets its own name once all files are there. */
const UNFINISHED = "download.json";
const partialOf = (target: string) => `${target}.partial`;
const previousOf = (target: string) => `${target}.previous`;

/**
 * Where a version or draft may be. An export that was killed while it replaced one may have built
 * the new copy, and not have moved it into its place, with the old one there, moved away, or removed
 * already, as earlier versions of this CLI did.
 */
const copiesOf = Effect.fn("copiesOf")(function* ({
  target,
  recordName,
}: Pick<Place<Content>, "target" | "recordName">) {
  const fs = yield* FileSystem.FileSystem;
  const copies: string[] = [];
  for (const copy of [target, partialOf(target), previousOf(target)]) {
    // The record is written last. Without one, a new copy was never finished.
    const sign = copy === partialOf(target) ? join(copy, recordName) : copy;
    // One that cannot be looked into is there as well. Reading it tells what is wrong.
    if (yield* Effect.orElseSucceed(fs.exists(sign), () => true)) copies.push(copy);
  }
  return copies;
});

/** Tells whether an export that was killed has left a version next to its place. */
const hasLeftover = Effect.fn("hasLeftover")(function* (folder: string, id: string) {
  for (const number of yield* versionNumbers(folder)) {
    const place = placeOfVersion(folder, id, number);
    if ((yield* copiesOf(place)).some((copy) => copy !== place.target)) return true;
  }
  return false;
});

type Settling<A extends Content> = {
  readonly name: string;
  /** Tells whether the server has just this. */
  readonly isCurrent: (record: A) => boolean;
  /** Tells whether it is of no use any more once the current one is there. */
  readonly isReplaceable: (record: A) => boolean;
  readonly verify: boolean;
  readonly replaced: string[];
};

/**
 * Compares every copy of a version or draft with the server, and leaves at most one that is whole, in
 * its place. Whatever the server does not have is set aside, also if it is not in its place: an
 * import would take it for a part of this backup. Returns whether the copy is what the server has,
 * with all its files.
 *
 * If not, what is damaged stays until there is a new one, because the server may have lost those
 * files. In its place, it could pass for a good copy later.
 */
const settleCopies = Effect.fn("settleCopies")(function* <A extends Content>(
  place: Place<A>,
  { name, isCurrent, isReplaceable, verify, replaced }: Settling<A>,
) {
  const { target } = place;
  const [partial, previous] = [partialOf(target), previousOf(target)];
  const fs = yield* FileSystem.FileSystem;
  const remove = (copy: string) =>
    Effect.andThen(confirmLock, fs.remove(copy, { recursive: true, force: true }));
  const copies = yield* copiesOf(place);
  if (!copies.includes(partial)) {
    // Never finished, if it is there. Unless it is known to be of what the server has, nobody else
    // may have these files any more.
    const record = yield* readSaved(join(partial, UNFINISHED), place.schema, place.isRight);
    const isKnown = record && record !== DAMAGED && (isCurrent(record) || isReplaceable(record));
    const names = isKnown ? null : yield* orNull(fs.readDirectory(partial));
    if (names?.length) yield* setAside(partial, target, name, replaced);
    else yield* remove(partial);
  }
  // Sizes are enough for a copy that was moved into its place, unless another one may be better.
  const isSure = verify || copies.length > 1 || copies[0] !== target;
  const kept: { copy: string; isCurrent: boolean; isWhole: boolean; revision: number }[] = [];
  for (const copy of copies) {
    const record = yield* readCopy(copy, place);
    if (record === null || record === DAMAGED || !(isCurrent(record) || isReplaceable(record))) {
      yield* setAside(copy, target, name, replaced);
      continue;
    }
    kept.push({
      copy,
      isCurrent: isCurrent(record),
      isWhole: yield* isComplete(copy, record.files, isSure),
      revision: "revision" in record ? record.revision : 0,
    });
  }
  // The current one comes first. Nothing else is as late, or it would have been set aside.
  const [best = null, ...others] = kept.filter((one) => one.isWhole).sort(byAge);
  for (const { copy } of others) yield* remove(copy);
  const damaged = kept.filter((one) => !one.isWhole).sort(byAge);
  // Until the current one is whole, a later one that is damaged may be all that is left of it.
  const isUseful = (one: Age) =>
    !best || (!best.isCurrent && (one.isCurrent || one.revision > best.revision));
  for (const { copy } of damaged.filter((one) => !isUseful(one))) yield* remove(copy);
  const [first, ...rest] = damaged.filter(isUseful);
  for (const { copy } of rest) yield* setAside(copy, target, name, replaced);
  // What is found by its size now will be found again.
  if (!best && !isSure) return false;

  yield* confirmLock;
  // Never into the place of the other one.
  const spare = best?.copy === previous ? partial : previous;
  if (first && first.copy !== spare) yield* fs.rename(first.copy, spare);
  if (best && best.copy !== target) yield* fs.rename(best.copy, target);
  if (first && spare === partial) yield* fs.rename(partial, previous);
  return best?.isCurrent ?? false;
});
type Age = { isCurrent: boolean; revision: number };
const byAge = (a: Age, b: Age) => +b.isCurrent - +a.isCurrent || b.revision - a.revision;

/**
 * Finds the copy to restore, without changing the backup. If there are several, only one that is
 * whole counts more than the others. Null if there is none.
 */
const findCopy = Effect.fn("findCopy")(function* <A extends Content>(
  place: Place<A>,
  prefer: "target" | "partial",
) {
  const copies = yield* copiesOf(place);
  if (copies.length < 2) return copies[0] ?? null;
  const isPartial = (copy: string) => copy === partialOf(place.target);
  const ordered =
    prefer === "target" ? copies : copies.toSorted((a, b) => +isPartial(b) - +isPartial(a));
  for (const copy of ordered) {
    const isWhole = readCopy(copy, place).pipe(
      Effect.flatMap((record) =>
        record === null || record === DAMAGED
          ? Effect.succeed(false)
          : isComplete(copy, record.files, true),
      ),
      Effect.catch((error) => Effect.as(progress(`${copy}: ${error.message}`), false)),
    );
    if (yield* isWhole) return copy;
  }
  return copies.find((copy) => !isPartial(copy)) ?? null;
});

/** The copy that is there goes last, so that one of the two exists whatever happens. */
const replaceByPartial = Effect.fn("replaceByPartial")(function* (target: string) {
  const fs = yield* FileSystem.FileSystem;
  const previous = previousOf(target);
  if (yield* fs.exists(target)) {
    yield* fs.remove(previous, { recursive: true, force: true });
    yield* fs.rename(target, previous);
  }
  yield* fs.rename(partialOf(target), target);
  yield* fs.remove(previous, { recursive: true, force: true });
}, Effect.uninterruptible);

/** Builds the folder aside and moves it into place, so a half-written one is never trusted. */
const writeFolder = Effect.fn("writeFolder")(function* <A extends Content>(
  { target, recordName }: Place<A>,
  record: A,
) {
  const fs = yield* FileSystem.FileSystem;
  const partial = partialOf(target);
  yield* confirmLock;
  yield* fs.remove(partial, { recursive: true, force: true });
  yield* fs.makeDirectory(partial, { recursive: true });
  yield* writeJson(join(partial, UNFINISHED), record);
  yield* downloadFiles(record, record.files, (kind) => join(partial, kind), confirmLock);
  yield* confirmLock;
  yield* fs.rename(join(partial, UNFINISHED), join(partial, recordName));
  yield* replaceByPartial(target);
});

/** Loads a backup into an installation that is in maintenance mode. Safe to run again. */
export const importCommand = Effect.fn("import")(function* (
  backup: string,
  options: { json: boolean },
) {
  yield* checkFolderName(backup);
  const folder = resolve(backup);
  yield* checkMarker(folder);
  // An export could mix what it writes with what is read here.
  const { untilTaken } = yield* lockFolder(folder, "read");
  const untilJoined = yield* lockInstallation();
  yield* Effect.raceFirst(importFrom(folder, options), Effect.raceFirst(untilTaken, untilJoined));
}, Effect.scoped);

/**
 * Two imports into an installation must not mix. One could share an item after the other has made
 * sure that nobody sees what it is about to add. Only this computer is checked. The owner has to
 * take care of others.
 */
const lockInstallation = Effect.fn("lockInstallation")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { url } = yield* ApiClient;
  const folder = join(configDirectory(), "imports", encodeURIComponent(url));
  yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 });
  return (yield* lockFolder(folder, "write")).untilTaken;
});

const importFrom = Effect.fn("importFrom")(function* (folder: string, options: { json: boolean }) {
  const api = yield* ApiClient;
  const fs = yield* FileSystem.FileSystem;
  const deletions = yield* readJson(join(folder, DELETIONS), Deletions);
  if (!deletions) {
    return yield* invalidInput(`${DELETIONS} is missing, so deleted items could come back`);
  }
  for (const { record } of deletions) yield* api.restoreRecord(record);

  const deleted = new Set(deletions.map(({ record }) => record.itemId));
  const names = (yield* orNull(fs.readDirectory(join(folder, "items")))) ?? [];
  const ids = names.filter((id) => isItemId(id) && !deleted.has(id));
  const counts = { items: 0, versions: 0, deletions: deletions.length };
  const conflicts: string[] = [];
  const unshared: string[] = [];
  const failed: FailedItem[] = [];
  yield* forEachItem(
    ids,
    failed,
    api.listItems({ sort: "id", limit: 1 }),
    Effect.fnUntraced(function* (id) {
      // Deleted after this backup was made, so there is nothing to restore.
      const current = yield* findItem(id);
      if (current === "deleted") return yield* progress(`${id}: deleted, skipped`);
      const known = current === "unknown" ? null : current;
      const versions = yield* importItem(join(folder, "items", id), id, known, conflicts, unshared);
      counts.versions += versions; // Not in one step: others count while this one is waited for.
      counts.items++;
      yield* progress(id);
    }),
  );
  const left = unshared.length > 0 && { unshared };
  if (failed.length > 0) {
    return yield* new CliError({
      code: "RESTORE_INCOMPLETE",
      message: `${failed.length} items could not be restored. The other ${counts.items} are`,
      details: { ...counts, conflicts, ...left, failed },
    });
  }
  const result = { ok: true, ...counts, conflicts, ...left };
  const text = `Restored ${counts.items} items and ${counts.versions} versions`;
  const kept = `Kept what was already there: ${conflicts.join(", ")}`;
  const review = `Review and share again: ${unshared.join(", ")}`;
  const lines = [text, ...(conflicts.length ? [kept] : []), ...(left ? [review] : [])];
  yield* printResult(options.json, result, lines.join("\n"));
});

/**
 * Adds to an installation that still has data. What it already holds is newer and stays. Returns
 * whether the backup's was added.
 */
const unlessConflict = <E, R>(
  code: "VERSION_CONFLICT" | "DRAFT_CONFLICT",
  name: string,
  conflicts: string[],
  restore: Effect.Effect<unknown, E, R>,
) =>
  restore.pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => hasCode(error, code),
      () => {
        conflicts.push(name);
        return Effect.as(progress(`${name}: kept the one that is already there`), false);
      },
    ),
  );

const importItem = Effect.fn("importItem")(function* (
  folder: string,
  id: string,
  current: ItemDetail | null,
  conflicts: string[],
  unshared: string[],
) {
  const api = yield* ApiClient;
  const fs = yield* FileSystem.FileSystem;
  const isShared = current !== null && current.visibility !== "private";
  const readSharing = readRecord(join(folder, SHARING), SharingRecord, id, SHARING);
  // A damaged one is reported below, after everything else is restored.
  const agreed = yield* Effect.orElseSucceed(readSharing, () => null);
  // First, in case that a version is damaged and stops this. A rebuild would find what came before
  // it, and an older decision to share. One that is shared here may be about something else.
  if (agreed?.visibility === "private" && !isShared) yield* api.restoreRecord(agreed);
  const versions: RestoredVersions = {
    restored: 0,
    hasConflict: false,
    // There was a decision, and it holds no more. Either an export was stopped before it had saved
    // the next one, or the server had gone back to a time before there was any.
    isUnsettled:
      !(yield* fs.exists(join(folder, SHARING))) &&
      (yield* fs.readDirectory(folder)).some(isFormerSharing),
  };
  const importSharing = Effect.gen(function* () {
    const sharing = yield* readSharing; // Also if there is a conflict, to report a damaged one.
    if (!sharing || versions.hasConflict) {
      if (versions.isUnsettled && !isShared) unshared.push(id);
      return;
    }
    const item = yield* findItem(id);
    const access = typeof item === "string" ? NOBODY : accessOf(item);
    // The decision is only about the versions that the author knew of when making it.
    const hasOthers = typeof item !== "string" && !(yield* hasAllVersions(folder, item));
    if ((!versions.isUnsettled && !hasOthers) || letsInAll(access, sharing)) {
      yield* api.restoreRecord(sharing);
      if (sharing.visibility === "private") return;
      // What is there may be later, also a withdrawal by an import of a backup that was unsettled.
      const restored = yield* findItem(id);
      if (typeof restored === "string" || restored.visibility !== "private") return;
      unshared.push(id);
      return yield* progress(`${id}: not shared, because a later decision is already there`);
    }
    const reason = "it has versions that the backup's decision may not have been about";
    if (access.visibility !== "private") {
      return yield* progress(`${id}: shared with the same people as before, because ${reason}`);
    }
    unshared.push(id);
    yield* progress(`${id}: not shared, because ${reason}`);
    // The journal may still have this decision or an earlier one, and a rebuild would apply it to
    // what was added. If nothing was, a withdrawal could only take a link from its readers.
    if (versions.restored > 0)
      yield* api.restoreRecord({ ...sharing, visibility: "private", publicId: null });
  });
  // If a damaged one stops this, what came before it stays, and a rebuild could apply an older
  // decision that lets in more people. If there is something else as well, nothing is certain: a
  // withdrawal with this number would win over the decision in every later attempt.
  const shareWhatIsThere = Effect.gen(function* () {
    // A withdrawal is there already.
    if (!agreed || agreed.visibility === "private" || isShared || versions.isUnsettled) return;
    if (versions.restored === 0) return; // The server may not have looked at any of them.
    const item = yield* findItem(id);
    if (typeof item === "string") return;
    if (yield* hasAllVersions(folder, item)) yield* api.restoreRecord(agreed);
  });
  yield* importVersions(folder, id, current, agreed, conflicts, versions).pipe(
    Effect.tapError(() => Effect.ignore(shareWhatIsThere)),
  );
  // A page that was never published only exists once its draft does.
  const { restored } = versions;
  if (restored > 0) yield* importSharing;
  const hasDraft = yield* importDraft(folder, id, conflicts);
  if (restored === 0 && !versions.hasConflict && !hasDraft) {
    return yield* invalidInput("The backup has neither a version nor a draft of it");
  }
  if (restored === 0) yield* importSharing;
  return restored;
});

type Access = Pick<SharingRecord, "visibility" | "publicId">;
const NOBODY: Access = { visibility: "private", publicId: null };
const accessOf = ({ visibility, shareUrl }: ItemDetail): Access => ({
  visibility,
  publicId: shareUrl && new URL(shareUrl).searchParams.get(SHARE_KEY_PARAMETER),
});
/** Tells whether the one lets in everyone that the other does. */
const letsInAll = (one: Access, other: Access) =>
  other.visibility === "private" ||
  one.visibility === "public" ||
  (one.visibility === "link" && other.visibility === "link" && one.publicId === other.publicId);

/**
 * Readers get to see a version at once if it is added to a page that is shared. So the backup has to
 * say that they may. Its decision comes first if it lets in fewer of them, or if the backup has all
 * that they could see then. Otherwise, others would get to see what it does not know. Returns the
 * item as it is after that.
 */
const checkReaders = Effect.fn("checkReaders")(function* (
  folder: string,
  item: ItemDetail,
  version: number,
  agreed: SharingRecord | null,
) {
  if (agreed) {
    const access = accessOf(item);
    if (letsInAll(agreed, access)) return item;
    if (letsInAll(access, agreed) || (yield* hasAllVersions(folder, item))) {
      const api = yield* ApiClient;
      yield* api.restoreRecord(agreed);
      const changed = yield* api.getItem(item.id);
      if (letsInAll(agreed, accessOf(changed))) return changed;
    }
  }
  const reason = `The page is shared, and the backup does not say that its readers may see v${version}`;
  return yield* invalidInput(`${reason}. Make it private first`);
});

/** Tells whether the backup has every version that the item has now. */
const hasAllVersions = Effect.fn("hasAllVersions")(function* (folder: string, item: ItemDetail) {
  for (const { version, fingerprint } of item.versions) {
    const place = placeOfVersion(folder, item.id, version);
    const record = yield* readCopy(place.target, place);
    if (record === null || record === DAMAGED || record.fingerprint !== fingerprint) return false;
  }
  return true;
});

type RestoredVersions = {
  restored: number;
  hasConflict: boolean;
  /**
   * The backup does not say who may see all of what it has. A later export may have been about other
   * content, and have left such a copy where it was.
   */
  isUnsettled: boolean;
};

/** Notes in `result` what it has done, also if it fails after that. */
const importVersions = Effect.fn("importVersions")(function* (
  folder: string,
  id: string,
  current: ItemDetail | null,
  agreed: SharingRecord | null,
  conflicts: string[],
  result: RestoredVersions,
) {
  const api = yield* ApiClient;
  const isShared = current !== null && current.visibility !== "private";
  let shown = current;
  let isWithdrawn = false;
  for (const number of yield* versionNumbers(folder)) {
    const place = placeOfVersion(folder, id, number);
    const copy = yield* findCopy(place, "target");
    if (copy === null) continue;
    const isLeftover = copy !== place.target;
    const isKnown = current?.versions.some(({ version }) => version === number) ?? false;
    if (isLeftover && isShared && !isKnown) {
      const reason = `v${number} is left from an export that was stopped, and the page is shared`;
      return yield* invalidInput(`${reason}. Make it private first, or delete ${copy}`);
    }
    const name = `v${number}/version.json`;
    const record = yield* readRecord(join(copy, place.recordName), VersionRecord, id, name);
    if (record?.version !== number) return yield* invalidInput(`${name} is damaged`);
    if (shown && isShared && !isKnown) shown = yield* checkReaders(folder, shown, number, agreed);
    yield* uploadMissing(localFiles(copy, record.files));
    if (isLeftover) result.isUnsettled = true;
    // Now, so that there is no moment in which a rebuild could share it, by whatever the journal has.
    if (result.isUnsettled && !isShared && !isWithdrawn) {
      yield* api.withdrawItem(id);
      isWithdrawn = true;
      const reason = isLeftover
        ? `v${number} is left from an export that was stopped`
        : "the backup lacks the last decision about it";
      yield* progress(`${id}: private, because ${reason}`);
    }
    const restore = api.restoreRecord(record);
    // Later versions, and who may see them, were decided for a page that is not this one.
    if (!(yield* unlessConflict("VERSION_CONFLICT", `${id} v${number}`, conflicts, restore))) {
      result.hasConflict = true;
      return;
    }
    // Now there is an item that has to remember it. What comes next may be damaged and stop this,
    // and an older backup must not share the item then.
    if (current === null && result.restored === 0 && agreed?.visibility === "private") {
      yield* api.restoreRecord(agreed);
    }
    result.restored++;
  }
});

/** Tells whether there is one. */
const importDraft = Effect.fn("importDraft")(function* (
  folder: string,
  id: string,
  conflicts: string[],
) {
  const place = placeOfDraft(folder, id);
  const copy = yield* findCopy(place, "partial");
  if (copy === null) return false;
  const name = "draft/draft.json";
  const draft = yield* readRecord(join(copy, place.recordName), DraftDetail, id, name);
  if (!draft) return yield* invalidInput(`${name} is missing`);
  // Nothing else checks this: the server takes it for a draft that was just written.
  if (!(yield* isGenuine(draft))) return yield* invalidInput(`${name} is damaged`);
  const restore = saveDraft(copy, id, draft);
  yield* unlessConflict("DRAFT_CONFLICT", `${id} draft`, conflicts, restore);
  return true;
});

/** Null if there is none. Files in the wrong folder would restore one item as another. */
const readRecord = Effect.fn("readRecord")(function* <A extends { readonly itemId: string }>(
  path: string,
  schema: Schema.ConstraintDecoder<A>,
  id: string,
  name: string,
) {
  const damaged = () => invalidInput(`${name} is damaged`);
  const record = yield* readJson(path, schema).pipe(Effect.catchTag("CliError", damaged));
  if (record !== null && record.itemId !== id) return yield* damaged();
  return record;
});

const saveDraft = Effect.fn("saveDraft")(function* (
  folder: string,
  id: string,
  { title, summary, tags, baseVersion, files }: DraftDetail,
) {
  const api = yield* ApiClient;
  yield* uploadMissing(localFiles(folder, files));
  yield* api.saveDraft(id, {
    expectedRevision: 0,
    baseVersion,
    content: {
      title,
      summary,
      tags,
      files: files.map(({ kind, path, sha256 }) => ({ kind, path, sha256 })),
    },
  });
});

const localFiles = (folder: string, files: readonly StoredFile[]) =>
  files.map(({ kind, path, sha256 }) => ({ path, sha256, absolutePath: join(folder, kind, path) }));
