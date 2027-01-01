import * as Effect from "effect/Effect";
import * as store from "../src/index.ts";

/**
 * The store as promises. These tests are about what ends up in D1 and R2 in any order of events,
 * which reads best as plain steps. Each call names its store, so a test can use a failing one.
 */
export type Store = { db: D1Database; bucket: R2Bucket };

export const run = <A, E>({ db, bucket }: Store, effect: Effect.Effect<A, E, store.Store>) =>
  Effect.runPromise(Effect.provide(effect, store.storeLayer({ DB: db, BUCKET: bucket })));

const promised =
  <Input extends unknown[], A, E>(
    operation: (...input: Input) => Effect.Effect<A, E, store.Store>,
  ) =>
  (target: Store, ...input: Input) =>
    run(target, operation(...input));

/** Readers get to see D1 only. */
const promisedRead =
  <Input extends unknown[], A, E>(
    operation: (...input: Input) => Effect.Effect<A, E, store.Store>,
  ) =>
  (db: D1Database, ...input: Input) =>
    run({ db, bucket: {} as R2Bucket }, operation(...input));

export type { Actor } from "../src/index.ts";
export { type BlobPage, isTransientFailure, RETENTION_DAYS } from "../src/index.ts";

export const authenticateToken = promised(store.authenticateToken);
export const clearCleanupProblem = promised(() => store.clearCleanupProblem);
export const compareBlobs = promised(store.compareBlobs);
export const countPendingJournal = promised(store.countPendingJournal);
export const countUnknownRecords = promised(store.countUnknownRecords);
export const createToken = promised(store.createToken);
export const deleteItem = promised(store.deleteItem);
export const findMissingBlobs = promised(store.findMissingBlobs);
export const getDraft = promised(store.getDraft);
export const getItem = promised(store.getItem);
export const getSharingRecord = promised(store.getSharingRecord);
export const getSystemStatus = promised(store.getSystemStatus);
export const getVersion = promised(store.getVersion);
export const importRecord = promised(store.importRecord);
export const journalVersion = promised(store.journalVersion);
export const listDeletions = promised(store.listDeletions);
export const listItems = promised(store.listItems);
export const listTokens = promised(store.listTokens);
export const openLibraryFile = promised(store.openLibraryFile);
export const publishVersion = promised(store.publishVersion);
export const purgeDeletedItems = promised((at?: number) => store.purgeDeletedItems(at));
export const putBlob = promised(store.putBlob);
export const rebuildStep = promised(store.rebuildStep);
export const recordBackup = promised(store.recordBackup);
export const renameTag = promised(store.renameTag);
export const restoreVersion = promised(store.restoreVersion);
export const retryPendingJournal = promised(store.retryPendingJournal);
export const revokeToken = promised(store.revokeToken);
export const runDailyMaintenance = promised((at?: number) => store.runDailyMaintenance(at));
export const runHourlyMaintenance = promised(store.runHourlyMaintenance);
export const saveDraft = promised(store.saveDraft);
export const setSharing = promised(store.setSharing);
export const setTags = promised(store.setTags);
export const sweepBlobs = promised((at?: number) => store.sweepBlobs(at));
export const undoRename = promised(store.undoRename);

export const findDueThumbnail = promised(store.findDueThumbnail);
export const findThumbnail = promised(store.findThumbnail);
export const giveUpThumbnail = promised(store.giveUpThumbnail);
export const listDueThumbnails = promised(store.listDueThumbnails);
export const openThumbnail = promised(store.openThumbnail);
export const saveThumbnail = promised(store.saveThumbnail);
export const spendGuestThumbnail = promised(store.spendGuestThumbnail);
export const sweepThumbnails = promised(store.sweepThumbnails);

export const findPreviewFile = promisedRead(store.findPreviewFile);
export const isDraftReplaced = promisedRead(store.isDraftReplaced);
export const findPublicThumbnail = promisedRead(store.findPublicThumbnail);
export const findSharedFile = promisedRead(store.findSharedFile);
export const findSharedItem = promisedRead(store.findSharedItem);
export const findSharedManifest = promisedRead(store.findSharedManifest);
export const listPublicItems = promisedRead(store.listPublicItems);
export const listSharedVersions = promisedRead(store.listSharedVersions);
export const withdrawForImport = promised(store.withdrawForImport);
