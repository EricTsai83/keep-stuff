import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { SCOPES, VISIBILITIES } from "./access.ts";
import { isItemId } from "./ids.ts";
import { LIMITS, TRIAL } from "./limits.ts";
import { siteMediaType } from "./media-types.ts";
import { ENTRY_FILE, FILE_KINDS, findPathConflict, pathProblem } from "./paths.ts";
import { tidyTags } from "./tags.ts";
import { tokenNameKey } from "./token-names.ts";

// ── Building blocks ──────────────────────────────────────────────────────────────────────────

export const ItemId = Schema.String.check(
  Schema.makeFilter((id) => isItemId(id) || "must be lowercase letters, digits and single hyphens"),
);
export const Sha256 = Schema.String.check(
  Schema.makeFilter(
    (hash) => /^[0-9a-f]{64}$/.test(hash) || "must be a lowercase SHA-256 hex digest",
  ),
);
const wholeNumber = (minimum: number) =>
  Schema.Int.check(Schema.makeFilter((value) => value >= minimum || `must be at least ${minimum}`));
const Counter = wholeNumber(0);
const Position = wholeNumber(1);

/** In UTC and with seconds, as `Date.toISOString` writes it. */
const TIMESTAMP = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?Z$/;
const isTimestamp = (text: string) => {
  if (!TIMESTAMP.test(text)) return false;
  // Date.parse accepts February 30 and moves it to March.
  const day = new Date(`${text.slice(0, 10)}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text.slice(0, 10));
};
const Timestamp = Schema.String.check(
  Schema.makeFilter((text) => isTimestamp(text) || "must be an ISO 8601 time in UTC"),
);

/** Outer spaces never count, neither for the limits nor for the fingerprint. */
const trimmed = (minimum: number, maximum: number) =>
  Schema.String.pipe(
    Schema.decode(SchemaTransformation.trim()),
    Schema.check(
      Schema.makeFilter((value) => {
        if (value.length < minimum) return "must not be empty";
        return value.length <= maximum || `must have at most ${maximum} characters`;
      }),
    ),
  );
/**
 * Half of an emoji cannot be stored as it is, so the fingerprint would not fit what comes back, and
 * stop every rebuild.
 */
const text = (minimum: number, maximum: number) =>
  trimmed(minimum, maximum).check(
    Schema.makeFilter((value) => value.isWellFormed() || "must be valid Unicode"),
  );
const atMost = (count: number) =>
  Schema.makeFilter<{ readonly length: number }>(
    (list) => list.length <= count || `must have at most ${count} entries`,
  );

const FileKindSchema = Schema.Literals(FILE_KINDS);
const VisibilitySchema = Schema.Literals(VISIBILITIES);

// ── Input ────────────────────────────────────────────────────────────────────────────────────

const FileRef = Schema.Struct({
  kind: FileKindSchema,
  path: Schema.String,
  sha256: Sha256,
}).check(
  Schema.makeFilter(({ kind, path }) => {
    const problem =
      pathProblem(kind, path) ??
      (kind === "site" && siteMediaType(path) === null ? "file type is not supported" : null);
    return problem === null || `${path}: ${problem}`;
  }),
);

const Files = Schema.Array(FileRef).check(
  atMost(LIMITS.filesPerVersion),
  Schema.makeFilter((list) => {
    const issues: string[] = [];
    for (const kind of FILE_KINDS) {
      const conflict = findPathConflict(list.filter((f) => f.kind === kind).map((f) => f.path));
      if (conflict) issues.push(`${conflict.path} ${conflict.reason}`);
    }
    if (!list.some((file) => file.kind === "site" && file.path === ENTRY_FILE)) {
      issues.push(`${ENTRY_FILE} is required at the top level`);
    }
    return issues;
  }),
);

/** Decodes a list, and then changes it in a way that needs no undoing. */
const normalized = <Item extends string>(
  list: Schema.Codec<readonly Item[], readonly string[]>,
  normalize: (items: readonly Item[]) => readonly Item[],
) =>
  list.pipe(
    Schema.decode(SchemaTransformation.transform({ decode: normalize, encode: (items) => items })),
  );

/** May be left out, but not sent as `null`. That would hide a mistake of the caller. */
const optionally = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const Tags = normalized(
  // Stored as JSON, which keeps half of an emoji. There may be some, and they have to stay readable.
  Schema.Array(trimmed(1, LIMITS.tagLength)).check(atMost(LIMITS.tags)),
  tidyTags,
);
export const VersionContent = Schema.Struct({
  title: text(1, LIMITS.titleLength),
  summary: optionally(text(0, LIMITS.summaryLength), ""),
  tags: optionally(Tags, []),
  files: Files,
});

/**
 * Whether the author chose the tags, which is so unless the CLI says otherwise. If not, publishing
 * leaves the tags of the page as they are by then.
 */
const changesTags = Schema.optionalKey(Schema.Boolean);
export const MissingBlobsInput = Schema.Struct({
  sha256: Schema.Array(Sha256).check(atMost(LIMITS.filesPerVersion)),
});
export const SaveDraftInput = Schema.Struct({
  expectedRevision: Counter,
  baseVersion: optionally(Counter, 0),
  content: VersionContent,
  /** Only for an import, which may bring a draft that was followed by a version long ago. */
  savedAt: Schema.optionalKey(Timestamp),
  changesTags,
});
export const PublishInput = Schema.Union([
  Schema.Struct({ expectedVersion: Counter, content: VersionContent, changesTags }),
  Schema.Struct({ expectedVersion: Counter, draftRevision: Position }),
]);
/** The last decision about sharing that the author knew of. */
const ExpectedSharing = Schema.Struct({ revision: Counter, visibility: VisibilitySchema });
export const ShareInput = Schema.Union([
  Schema.Struct({ visibility: Schema.Literal("private") }),
  Schema.Struct({
    // Only a value that fits neither gets here, so the message names all of them.
    visibility: Schema.Literals(["link", "public"]).annotate({
      message: `must be one of ${VISIBILITIES.join(", ")}`,
    }),
    expectedVersion: Position,
    expectedSharing: Schema.optional(ExpectedSharing),
  }),
]);
/** Changes the tags of an item, provided they still are what the owner saw. */
export const SetTagsInput = Schema.Struct({ tags: Tags, expectedTags: Tags });
const RENAMING = { from: trimmed(1, LIMITS.tagLength), to: text(1, LIMITS.tagLength) };
/** More would not fit in a request, with what undoing it needs. */
const renamedAtOnce = atMost(LIMITS.renamedPages);
/** Renames a tag on every page that has it, provided all of it still is as the owner saw it. */
export const RenameTagInput = Schema.Struct({
  ...RENAMING,
  /** All pages that have the tag, also if only their draft does. */
  pages: Schema.Array(ItemId).check(renamedAtOnce),
  /** Those of them that show it to everyone. */
  publicPages: Schema.Array(ItemId).check(renamedAtOnce),
  /** Whether there is a tag with the new name, so that the two become one. */
  merges: Schema.Boolean,
}).check(Schema.makeFilter(({ from, to }) => from !== to || "to: must be another name"));
/** What there was before: only the old name, or both. Missing where nothing changed. */
const NameBefore = Schema.optionalKey(Schema.Literals(["renamed", "merged"]));
/** What changed on a page, and how it was left, which tells whether it changed again since. */
export const RenamedPage = Schema.Struct({
  id: ItemId,
  version: Counter,
  draftRevision: Counter,
  /** Undoing it must not show the old name to more people than before. */
  isPublic: Schema.Boolean,
  /** Of the page as it is published. */
  tags: NameBefore,
  /** A draft that was done with is "settled", so that it does not come back with the old name. */
  draft: Schema.optionalKey(Schema.Literals(["renamed", "merged", "settled"])),
});
/** With what the answer to renaming it said, as nothing else tells which pages had which name. */
export const UndoRenameInput = Schema.Struct({
  ...RENAMING,
  renamedAt: Timestamp,
  pages: Schema.Array(RenamedPage).check(renamedAtOnce),
});
export const DeleteItemInput = Schema.Struct({
  expectedVersion: Counter,
  expectedDraftRevision: Counter,
});
export const WithdrawItemInput = Schema.Struct({ itemId: ItemId });
export const RestoreVersionInput = Schema.Struct({
  expectedVersion: Position,
  /** Whoever can see the item sees the restored version at once. */
  expectedSharing: Schema.optional(ExpectedSharing),
});
export const CreatePreviewInput = Schema.Struct({
  type: Schema.Literals(["version", "draft"]),
  number: Position,
});
export const CreateTokenInput = Schema.Struct({
  name: text(1, LIMITS.tokenNameLength).check(
    Schema.makeFilter((name) => tokenNameKey(name) !== "" || "must have a visible character"),
  ),
  scopes: normalized(
    Schema.Array(Schema.Literals(SCOPES)).check(
      Schema.makeFilter((scopes) => scopes.length > 0 || "must not be empty"),
    ),
    (scopes) => [...new Set(scopes)],
  ),
});
/** What is left out stays as it is. */
export const SetTrialsInput = Schema.Struct({
  isOpen: Schema.optionalKey(Schema.Boolean),
  /** How many people may try it at the same time. */
  seats: Schema.optionalKey(
    Position.check(
      Schema.makeFilter(
        (seats) => seats <= TRIAL.mostSeats || `must be at most ${TRIAL.mostSeats}`,
      ),
    ),
  ),
});
export const EndTrialsInput = Schema.Struct({
  ids: Schema.Array(Schema.String).check(atMost(TRIAL.mostSeats)),
});
export const ListItemsInput = Schema.Struct({
  query: optionally(text(0, 200), ""),
  cursor: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((cursor) => cursor.length <= 300 || "must have at most 300 characters"),
    ),
  ),
  /** "id" keeps its order while items change, so an export cannot skip one. */
  sort: optionally(Schema.Literals(["updated", "id"]), "updated"),
  limit: optionally(
    Schema.FiniteFromString.check(
      Schema.makeFilter(
        (limit) =>
          (Number.isInteger(limit) && limit >= 1 && limit <= LIMITS.pageSize) ||
          `must be a whole number from 1 to ${LIMITS.pageSize}`,
      ),
    ),
    "50",
  ),
});

export type FileRef = typeof FileRef.Type;
export type VersionContent = typeof VersionContent.Type;
export type SaveDraftInput = typeof SaveDraftInput.Type;
export type PublishInput = typeof PublishInput.Type;
export type ExpectedSharing = typeof ExpectedSharing.Type;
export type ShareInput = typeof ShareInput.Type;
export type SetTagsInput = typeof SetTagsInput.Type;
export type RenameTagInput = typeof RenameTagInput.Type;
export type RenamedPage = typeof RenamedPage.Type;
export type UndoRenameInput = typeof UndoRenameInput.Type;
export type DeleteItemInput = typeof DeleteItemInput.Type;
export type ListItemsInput = typeof ListItemsInput.Type;
export type CreateTokenInput = typeof CreateTokenInput.Type;

// ── Durable records ──────────────────────────────────────────────────────────────────────────
// Written to R2 next to the files and to exports. D1 can be rebuilt from them alone.

export const RECORD_SCHEMA_VERSION = 1;
const recordBase = { schemaVersion: Schema.Literal(RECORD_SCHEMA_VERSION) };

const storedFile = {
  kind: FileKindSchema,
  path: Schema.String,
  sha256: Sha256,
  size: Counter,
  mediaType: Schema.String,
};
const StoredFile = Schema.Struct(storedFile);

export const VersionRecord = Schema.Struct({
  ...recordBase,
  type: Schema.Literal("version"),
  itemId: ItemId,
  version: Position,
  title: Schema.String,
  summary: Schema.String,
  tags: Schema.Array(Schema.String),
  fingerprint: Sha256,
  publishedAt: Timestamp,
  publishedBy: Schema.String,
  /** An old version that was published again. Records from before this was noted do not say. */
  isRestored: Schema.optionalKey(Schema.Boolean),
  files: Schema.Array(Schema.Struct({ ...storedFile, r2Key: Schema.optionalKey(Schema.String) })),
});
export const SharingRecord = Schema.Struct({
  ...recordBase,
  type: Schema.Literal("sharing"),
  itemId: ItemId,
  revision: Position,
  visibility: VisibilitySchema,
  /** The share key. Existing journals and backups know it by this name. */
  publicId: Schema.NullOr(Schema.String),
});
export const DeletionRecord = Schema.Struct({
  ...recordBase,
  type: Schema.Literal("deletion"),
  itemId: ItemId,
  latestVersion: Counter,
  deletedAt: Timestamp,
  deletedBy: Schema.String,
});
/** What the owner changed the tags to after a version was published. Only the last one is kept. */
export const TagsRecord = Schema.Struct({
  ...recordBase,
  type: Schema.Literal("tags"),
  itemId: ItemId,
  /** The version that they were changed on, and what identifies it. A later one has its own. */
  version: Position,
  fingerprint: Sha256,
  tags: Tags,
  /** Always with milliseconds, so that the order of the texts is that of the times. */
  changedAt: Timestamp.check(
    Schema.makeFilter((time) => /^[0-8].*\.\d{3}Z$/.test(time) || "must have milliseconds"),
  ),
});
/** Sharing decisions belong exclusively to the live journal. */
export const BackupRecord = Schema.Union([VersionRecord, DeletionRecord, TagsRecord]);
export type BackupRecord = typeof BackupRecord.Type;
export const DurableRecord = Schema.Union([
  VersionRecord,
  SharingRecord,
  DeletionRecord,
  TagsRecord,
]);

export type StoredFile = typeof StoredFile.Type;
export type VersionRecord = typeof VersionRecord.Type;
export type SharingRecord = typeof SharingRecord.Type;
export type DeletionRecord = typeof DeletionRecord.Type;
export type TagsRecord = typeof TagsRecord.Type;
export type DurableRecord = typeof DurableRecord.Type;

// ── Output ───────────────────────────────────────────────────────────────────────────────────
// The CLI holds the answers of a server to these, so they ask for no more than it relies on.

const NullableString = Schema.NullOr(Schema.String);
const Ok = Schema.Literal(true);

const itemSummary = {
  id: Schema.String,
  visibility: VisibilitySchema,
  /** Goes up with every decision about sharing. */
  sharingRevision: Schema.optional(Schema.Int),
  latestVersion: Schema.Int,
  draftRevision: Schema.Int,
  title: Schema.String,
  summary: Schema.String,
  tags: Schema.Array(Schema.String),
  publishedAt: NullableString,
  draftUpdatedAt: NullableString,
  draftFingerprint: NullableString,
  /** The draft differs from the latest version. */
  hasUnpublishedChanges: Schema.Boolean,
  /** What the draft would change it to. Only there if something is published already. */
  draft: Schema.optional(
    Schema.Struct({
      title: Schema.String,
      summary: Schema.String,
      tags: Schema.Array(Schema.String),
    }),
  ),
  updatedAt: Schema.String,
  shareUrl: NullableString,
  manageUrl: Schema.String,
  /** A picture of it, once there is one. Only in the list, and for the website alone. */
  thumbnailUrl: Schema.optional(Schema.String),
};
export const ItemSummary = Schema.Struct(itemSummary);

export const VersionSummary = Schema.Struct({
  version: Schema.Int,
  fingerprint: Schema.String,
  title: Schema.String,
  publishedAt: Schema.String,
  publishedBy: Schema.String,
  versionUrl: NullableString,
});
export const ItemDetail = Schema.Struct({
  ...itemSummary,
  versions: Schema.Array(VersionSummary),
  /** For a backup, if the owner has changed the tags since the latest version. */
  tagsRecord: Schema.optional(Schema.NullOr(TagsRecord)),
});
export const ItemPage = Schema.Struct({
  items: Schema.Array(ItemSummary),
  nextCursor: NullableString,
});

export const VersionDetail = Schema.Struct({
  itemId: Schema.String,
  version: Schema.Int,
  title: Schema.String,
  summary: Schema.String,
  tags: Schema.Array(Schema.String),
  fingerprint: Schema.String,
  publishedAt: Schema.String,
  publishedBy: Schema.String,
  /** For a backup. */
  isRestored: Schema.optional(Schema.Boolean),
  files: Schema.Array(StoredFile),
});
export const DraftDetail = Schema.Struct({
  itemId: Schema.String,
  revision: Schema.Int,
  baseVersion: Schema.Int,
  title: Schema.String,
  summary: Schema.String,
  tags: Schema.Array(Schema.String),
  fingerprint: Schema.String,
  updatedAt: Schema.String,
  updatedBy: Schema.String,
  /** False if publishing it leaves the tags of the page as they are by then. */
  changesTags: Schema.optional(Schema.Boolean),
  files: Schema.Array(StoredFile),
});

export const PublishResult = Schema.Struct({
  ok: Ok,
  id: Schema.String,
  version: Schema.Int,
  publishedAt: Schema.String,
  visibility: VisibilitySchema,
  shareUrl: NullableString,
  versionUrl: NullableString,
  manifestUrl: NullableString,
  manageUrl: Schema.String,
  journalPending: Schema.Boolean,
});
/** With everything about the item, so that nobody has to ask again to show it. */
export const RestoreResult = Schema.Struct({ ...PublishResult.fields, item: ItemDetail });
export const SaveDraftResult = Schema.Struct({
  ok: Ok,
  id: Schema.String,
  revision: Schema.Int,
  updatedAt: Schema.String,
  manageUrl: Schema.String,
});
export const ShareResult = Schema.Struct({
  ok: Ok,
  id: Schema.String,
  visibility: VisibilitySchema,
  sharingRevision: Schema.optional(Schema.Int),
  /** The version that `versionUrl` belongs to. */
  latestVersion: Schema.optional(Schema.Int),
  shareUrl: NullableString,
  versionUrl: NullableString,
  manageUrl: Schema.String,
  journalPending: Schema.Boolean,
});
/** With everything about the item, for the same reason as above. */
export const SetTagsResult = Schema.Struct({
  ok: Ok,
  item: ItemDetail,
  journalPending: Schema.Boolean,
});
/** All pages that changed. None if an earlier try had done it already. */
export const RenameTagResult = Schema.Struct({
  ok: Ok,
  renamedAt: Timestamp,
  pages: Schema.Array(RenamedPage),
  journalPending: Schema.Boolean,
});
export const UndoRenameResult = Schema.Struct({
  ok: Ok,
  /** Those that have back what they had. The others were changed since, and stay as they are. */
  pages: Schema.Array(ItemId),
  journalPending: Schema.Boolean,
});
export const DeleteItemResult = Schema.Struct({
  ok: Ok,
  deletedAt: Schema.String,
  journalPending: Schema.Boolean,
});
export const PreviewResult = Schema.Struct({ url: Schema.String, expiresAt: Schema.String });
export const Done = Schema.Struct({ ok: Ok });

/** With Google in KeepStuff itself, or with Cloudflare Access in front of it. */
export const SignIn = Schema.Literals(["google", "access"]);
export type SignIn = typeof SignIn.Type;
export const OwnerSession = Schema.Struct({
  ok: Ok,
  signIn: SignIn,
  /** Of the Google account, for nobody but the one who signed in with it. */
  email: Schema.optional(Schema.String),
  /** The same. Not there for a sign-in from before KeepStuff asked for it. */
  name: Schema.optional(Schema.String),
  /** The address of their picture at Google. The same. */
  picture: Schema.optional(Schema.String),
  /** Without it, this is the owner. A trial ends, and for a member `endsAt` is null. */
  guest: Schema.optional(Schema.Struct({ id: Schema.String, endsAt: NullableString })),
});
export type OwnerSession = typeof OwnerSession.Type;

/** Whether somebody new can try KeepStuff right now. */
const TRIAL_STATES = ["open", "full", "closed"] as const;
export type TrialState = (typeof TRIAL_STATES)[number];
/** The same for somebody in particular, whose trial may be running already, or over. */
export type TrialAdmission = TrialState | "running" | "over";
/** For the pages that say so to people who are not signed in. */
export type TrialNotice = { readonly state: TrialState };

const TrialSummary = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  /** What Google calls them. Empty for a sign-in from before KeepStuff asked for it. */
  name: Schema.String,
  startedAt: Schema.String,
  endsAt: Schema.String,
  pages: Schema.Int,
  uploadedBytes: Schema.Int,
});
export type TrialSummary = typeof TrialSummary.Type;
/** What the owner sees. Trials are not available without the sign-in with Google. */
export const TrialsStatus = Schema.Struct({
  isAvailable: Schema.Boolean,
  isOpen: Schema.Boolean,
  seats: Schema.Int,
  trials: Schema.Array(TrialSummary),
});
export type TrialsStatus = typeof TrialsStatus.Type;

export const ApiTokenSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  scopes: Schema.Array(Schema.Literals(SCOPES)),
  createdAt: Schema.String,
  lastUsedAt: NullableString,
});
export const CreatedToken = Schema.Struct({ token: Schema.String, summary: ApiTokenSummary });

/**
 * Why the daily cleanup did not finish. DATABASE_BEHIND: the journal knows records that D1 does
 * not, so nothing is erased until the database is rebuilt.
 */
const CleanupProblem = Schema.Literals(["DATABASE_BEHIND", "FAILED"]);

export const SystemStatus = Schema.Struct({
  items: Schema.Int,
  versions: Schema.Int,
  storedBytes: Schema.Int,
  /** Files that a version or draft needs but storage has lost. */
  missingFiles: Schema.Int,
  /** Some of the items those files belong to. */
  damagedItems: Schema.Array(Schema.String),
  lastBackupAt: NullableString,
  pendingRecords: Schema.Int,
  lastMaintenanceAt: NullableString,
  cleanupProblem: Schema.NullOr(CleanupProblem),
  /** When the first cleanup that failed began, if none has made up for it yet. */
  cleanupFailedSince: Schema.optional(Schema.String),
  maintenance: Schema.Boolean,
});

export const REBUILD_PHASES = [
  "revocations",
  "deletions",
  "versions",
  "tags",
  "sharing",
  "files",
] as const;

export const RebuildStep = Schema.Struct({
  phase: Schema.Literals(REBUILD_PHASES),
  processed: Schema.Int,
  /** Files a live version or draft needs that are missing from R2. */
  missingFiles: Schema.Array(Schema.String),
  /** Versions, as "id v2", that were left out because D1 has used the number for other content. */
  conflicts: Schema.Array(Schema.String),
  nextCursor: NullableString,
});

export const DeletionEntry = Schema.Struct({
  record: DeletionRecord,
  purgedAt: NullableString,
});

export type ItemSummary = typeof ItemSummary.Type;
export type VersionSummary = typeof VersionSummary.Type;
export type ItemDetail = typeof ItemDetail.Type;
export type ItemPage = typeof ItemPage.Type;
export type VersionDetail = typeof VersionDetail.Type;
export type DraftDetail = typeof DraftDetail.Type;
export type PublishResult = typeof PublishResult.Type;
export type RestoreResult = typeof RestoreResult.Type;
export type SaveDraftResult = typeof SaveDraftResult.Type;
export type ShareResult = typeof ShareResult.Type;
export type SetTagsResult = typeof SetTagsResult.Type;
export type RenameTagResult = typeof RenameTagResult.Type;
export type UndoRenameResult = typeof UndoRenameResult.Type;
export type ApiTokenSummary = typeof ApiTokenSummary.Type;
export type CreatedToken = typeof CreatedToken.Type;
export type CleanupProblem = typeof CleanupProblem.Type;
export type SystemStatus = typeof SystemStatus.Type;
export type RebuildPhase = (typeof REBUILD_PHASES)[number];
export type RebuildStep = typeof RebuildStep.Type;
export type DeletionEntry = typeof DeletionEntry.Type;
