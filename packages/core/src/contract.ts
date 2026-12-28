import { z } from "zod";
import { SCOPES, type Scope, VISIBILITIES, type Visibility } from "./access.ts";
import { isItemId } from "./ids.ts";
import { LIMITS } from "./limits.ts";
import { siteMediaType } from "./media-types.ts";
import { ENTRY_FILE, FILE_KINDS, findPathCollision, pathProblem } from "./paths.ts";

// ── Input ────────────────────────────────────────────────────────────────────────────────────

const itemId = z.string().refine(isItemId, "must be lowercase letters, digits and single hyphens");
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "must be a lowercase SHA-256 hex digest");
const counter = z.int().min(0);
const timestamp = z.iso.datetime();
const text = (max: number) => z.string().trim().max(max);

const fileRef = z
  .object({ kind: z.enum(FILE_KINDS), path: z.string(), sha256 })
  .superRefine(({ kind, path }, context) => {
    const problem =
      pathProblem(kind, path) ??
      (kind === "site" && siteMediaType(path) === null ? "file type is not supported" : null);
    if (problem) context.addIssue({ code: "custom", message: `${path}: ${problem}` });
  });

const files = z
  .array(fileRef)
  .max(LIMITS.filesPerVersion)
  .superRefine((list, context) => {
    const issue = (message: string) => context.addIssue({ code: "custom", message });
    for (const kind of FILE_KINDS) {
      const collision = findPathCollision(list.filter((f) => f.kind === kind).map((f) => f.path));
      if (collision) issue(`${collision[0]} and ${collision[1]} differ only by letter case`);
    }
    if (!list.some((file) => file.kind === "site" && file.path === ENTRY_FILE)) {
      issue(`${ENTRY_FILE} is required at the top level`);
    }
  });

const versionContent = z.object({
  title: text(LIMITS.titleLength).min(1),
  summary: text(LIMITS.summaryLength).default(""),
  tags: z
    .array(text(LIMITS.tagLength).min(1))
    .max(LIMITS.tags)
    .default([])
    .transform((tags) => [...new Set(tags)].sort()),
  files,
});

export const schemas = {
  itemId,
  sha256,
  versionContent,
  missingBlobs: z.object({ sha256: z.array(sha256).max(LIMITS.filesPerVersion) }),
  saveDraft: z.object({
    expectedRevision: counter,
    baseVersion: counter.default(0),
    content: versionContent,
  }),
  publish: z.union([
    z.object({ expectedVersion: counter, content: versionContent }),
    z.object({ expectedVersion: counter, draftRevision: z.int().min(1) }),
  ]),
  share: z.discriminatedUnion("visibility", [
    z.object({ visibility: z.literal("private") }),
    z.object({ visibility: z.enum(["link", "public"]), expectedVersion: z.int().min(1) }),
  ]),
  deleteItem: z.object({ expectedVersion: counter, expectedDraftRevision: counter }),
  restoreVersion: z.object({ expectedVersion: z.int().min(1) }),
  createPreview: z.object({ type: z.enum(["version", "draft"]), number: z.int().min(1) }),
  createToken: z.object({
    name: text(80).min(1),
    scopes: z
      .array(z.enum(SCOPES))
      .min(1)
      .transform((scopes) => [...new Set(scopes)]),
  }),
  listItems: z.object({
    query: text(200).default(""),
    cursor: z.string().max(300).optional(),
    /** "id" keeps its order while items change, so an export cannot skip one. */
    sort: z.enum(["updated", "id"]).default("updated"),
    limit: z.coerce.number().int().min(1).max(LIMITS.pageSize).default(50),
  }),
  backupCompleted: z.object({ items: counter, versions: counter }),
};

export type FileRef = z.output<typeof fileRef>;
export type VersionContent = z.output<typeof versionContent>;
export type SaveDraftInput = z.output<typeof schemas.saveDraft>;
export type PublishInput = z.output<typeof schemas.publish>;
export type ShareInput = z.output<typeof schemas.share>;
export type DeleteItemInput = z.output<typeof schemas.deleteItem>;
export type ListItemsInput = z.output<typeof schemas.listItems>;
export type CreateTokenInput = z.output<typeof schemas.createToken>;

// ── Durable records ──────────────────────────────────────────────────────────────────────────
// Written to R2 next to the files and to exports. D1 can be rebuilt from them alone.

export const RECORD_SCHEMA_VERSION = 1;
const recordBase = { schemaVersion: z.literal(RECORD_SCHEMA_VERSION), itemId };

const storedFile = z.object({
  kind: z.enum(FILE_KINDS),
  path: z.string(),
  sha256,
  size: counter,
  mediaType: z.string(),
});

export const versionRecordSchema = z.object({
  ...recordBase,
  type: z.literal("version"),
  version: z.int().min(1),
  title: z.string(),
  summary: z.string(),
  tags: z.array(z.string()),
  fingerprint: sha256,
  publishedAt: timestamp,
  publishedBy: z.string(),
  files: z.array(storedFile.extend({ r2Key: z.string().optional() })),
});
export const sharingRecordSchema = z.object({
  ...recordBase,
  type: z.literal("sharing"),
  revision: z.int().min(1),
  visibility: z.enum(VISIBILITIES),
  /** The share key. Existing journals and backups know it by this name. */
  publicId: z.string().nullable(),
});
export const deletionRecordSchema = z.object({
  ...recordBase,
  type: z.literal("deletion"),
  latestVersion: counter,
  deletedAt: timestamp,
  deletedBy: z.string(),
});
export const durableRecordSchema = z.discriminatedUnion("type", [
  versionRecordSchema,
  sharingRecordSchema,
  deletionRecordSchema,
]);

export type StoredFile = z.output<typeof storedFile>;
export type VersionRecord = z.output<typeof versionRecordSchema>;
export type SharingRecord = z.output<typeof sharingRecordSchema>;
export type DeletionRecord = z.output<typeof deletionRecordSchema>;
export type DurableRecord = z.output<typeof durableRecordSchema>;

// ── Output ───────────────────────────────────────────────────────────────────────────────────

export type ItemSummary = {
  id: string;
  title: string;
  summary: string;
  tags: string[];
  visibility: Visibility;
  latestVersion: number;
  publishedAt: string | null;
  draftRevision: number;
  draftUpdatedAt: string | null;
  draftFingerprint: string | null;
  /** The draft differs from the latest version. */
  hasUnpublishedChanges: boolean;
  updatedAt: string;
  shareUrl: string | null;
  manageUrl: string;
};

export type VersionSummary = {
  version: number;
  fingerprint: string;
  title: string;
  publishedAt: string;
  publishedBy: string;
  versionUrl: string | null;
};

export type ItemDetail = ItemSummary & { versions: VersionSummary[] };
export type ItemPage = { items: ItemSummary[]; nextCursor: string | null };

export type VersionDetail = {
  itemId: string;
  version: number;
  title: string;
  summary: string;
  tags: string[];
  fingerprint: string;
  publishedAt: string;
  publishedBy: string;
  files: StoredFile[];
};

export type DraftDetail = {
  itemId: string;
  revision: number;
  baseVersion: number;
  title: string;
  summary: string;
  tags: string[];
  fingerprint: string;
  updatedAt: string;
  updatedBy: string;
  files: StoredFile[];
};

export type PublishResult = {
  ok: true;
  id: string;
  version: number;
  publishedAt: string;
  visibility: Visibility;
  shareUrl: string | null;
  versionUrl: string | null;
  manifestUrl: string | null;
  manageUrl: string;
  journalPending: boolean;
};

export type SaveDraftResult = {
  ok: true;
  id: string;
  revision: number;
  updatedAt: string;
  manageUrl: string;
};

export type ShareResult = {
  ok: true;
  id: string;
  visibility: Visibility;
  shareUrl: string | null;
  versionUrl: string | null;
  manageUrl: string;
  journalPending: boolean;
};

export type ApiTokenSummary = {
  id: string;
  name: string;
  scopes: Scope[];
  createdAt: string;
  lastUsedAt: string | null;
};

/**
 * Why the daily cleanup did not finish. DATABASE_BEHIND: the journal knows records that D1 does
 * not, so nothing is erased until the database is rebuilt.
 */
export type CleanupProblem = "DATABASE_BEHIND" | "FAILED";

export type SystemStatus = {
  maintenance: boolean;
  items: number;
  versions: number;
  storedBytes: number;
  pendingRecords: number;
  /** Files that a version or draft needs but storage has lost. */
  missingFiles: number;
  /** Some of the items those files belong to. */
  damagedItems: string[];
  lastBackupAt: string | null;
  lastMaintenanceAt: string | null;
  cleanupProblem: CleanupProblem | null;
};

export type DeletionEntry = { record: DeletionRecord; purgedAt: string | null };
export type ExportState = { sharing: SharingRecord | null };
