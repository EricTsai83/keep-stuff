import * as Context from "effect/Context";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import type { Scope } from "./access.ts";
import {
  ApiTokenSummary,
  BackupRecord,
  CreatedToken,
  CreatePreviewInput,
  CreateTokenInput,
  DeleteItemInput,
  DeleteItemResult,
  DeletionEntry,
  Done,
  DraftDetail,
  EndTrialsInput,
  ItemDetail,
  ItemId,
  ItemPage,
  ListItemsInput,
  MissingBlobsInput,
  OwnerSession,
  PreviewResult,
  PublishInput,
  PublishResult,
  RebuildStep,
  RenameTagInput,
  RenameTagResult,
  RestoreResult,
  RestoreVersionInput,
  SaveDraftInput,
  SaveDraftResult,
  SetTagsInput,
  SetTagsResult,
  SetTrialsInput,
  Sha256,
  ShareInput,
  ShareResult,
  SharingRecord,
  SystemStatus,
  TrialsStatus,
  UndoRenameInput,
  UndoRenameResult,
  VersionDetail,
  WithdrawItemInput,
} from "./contract.ts";
import {
  type AppError,
  DraftConflict,
  ERROR_STATUS,
  type ErrorBody,
  Forbidden,
  Internal,
  InvalidInput,
  ItemDeleted,
  MissingBlob,
  NotFound,
  NotPublished,
  toErrorBody,
  Unauthorized,
  Unavailable,
  VersionConflict,
} from "./errors.ts";

/**
 * The HTTP API as data. The API Worker implements it, and the CLI derives its client from
 * it, so the two cannot disagree about a path, an input or an answer.
 */

// ── Rules of an endpoint ─────────────────────────────────────────────────────────────────────

/**
 * What an endpoint does while a restore is under way:
 *
 * - "open": the same as always.
 * - "closed": nothing, because it would change what is being restored, or copy it half restored.
 * - "restore": it works for tokens that may restore, and for nobody else.
 * - `onlyFor`: it works during maintenance alone, to do this.
 */
export type DuringMaintenance = "open" | "closed" | "restore" | { readonly onlyFor: string };

/** Every endpoint has a rule. The guard checks it before it looks at the input. */
export class EndpointRule extends Context.Service<
  EndpointRule,
  {
    /** A token needs one of these. The signed-in owner needs none. */
    readonly scopes: readonly Scope[];
    readonly duringMaintenance: DuringMaintenance;
    /**
     * Whether it is also there for people who only try KeepStuff, and then whether it counts towards
     * the changes that they may make. Never during maintenance.
     */
    readonly forGuests: "never" | "free" | "counted";
  }
>()("keepstuff/EndpointRule") {}

const FAILURES = [
  InvalidInput,
  Unauthorized,
  Forbidden,
  NotFound,
  VersionConflict,
  DraftConflict,
  MissingBlob,
  NotPublished,
  ItemDeleted,
  Unavailable,
  Internal,
] as const;

/** Failures as they travel: `{ ok: false, error: { code, message, details } }`. */
const onWire = FAILURES.map((failure) => {
  const code = failure.fields._tag.schema.literal;
  const body = Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.Struct({
      code: Schema.Literal(code),
      message: Schema.String,
      details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  });
  const codec = body.pipe(
    Schema.decodeTo(
      failure as unknown as Schema.Codec<AppError>,
      SchemaTransformation.transform({
        decode: ({ error }) => ({ ...error, _tag: error.code }) as unknown as AppError,
        encode: (error) => toErrorBody(error) as ErrorBody & { error: { code: typeof code } },
      }),
    ),
  );
  return codec.pipe(HttpApiSchema.status(ERROR_STATUS[code]));
});

/** Applies the endpoint's rule, and says what is wrong with an input. */
export class Guard extends HttpApiMiddleware.Service<Guard>()("keepstuff/Guard", {
  error: onWire,
}) {}

// ── Endpoints that both APIs offer ───────────────────────────────────────────────────────────

const VersionNumber = Schema.FiniteFromString.check(
  Schema.makeFilter(
    (version) =>
      (Number.isSafeInteger(version) && version >= 1) || "must be a positive whole number",
  ),
);
const item = { id: ItemId };
const itemVersion = { ...item, version: VersionNumber };
/** Unknown kinds and paths are files that do not exist, not mistakes in the request. */
const file = { kind: Schema.String, path: Schema.String };
/** The path has slashes of its own, and may hold what a dot does not match, such as U+2028. */
const FILE = "/files/:kind/:path([^]+)";
const Bytes = Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array());

const created = HttpApiSchema.status(201);

const rule = (scopes: readonly Scope[], duringMaintenance: DuringMaintenance) =>
  Context.make(EndpointRule, { scopes, duringMaintenance, forGuests: "never" });
/** The same, and part of a trial. An endpoint that says nothing about trials is not. */
const alsoForGuests = (
  scopes: readonly Scope[],
  duringMaintenance: DuringMaintenance,
  forGuests: "free" | "counted" = "free",
) => Context.make(EndpointRule, { scopes, duringMaintenance, forGuests });

const listItems = HttpApiEndpoint.get("listItems", "/items", {
  query: ListItemsInput,
  success: ItemPage,
}).annotateMerge(alsoForGuests(["read"], "open"));
const getItem = HttpApiEndpoint.get("getItem", "/items/:id", {
  params: item,
  success: ItemDetail,
}).annotateMerge(alsoForGuests(["read"], "open"));
const getVersion = HttpApiEndpoint.get("getVersion", "/items/:id/versions/:version", {
  params: itemVersion,
  success: VersionDetail,
}).annotateMerge(alsoForGuests(["read"], "open"));
const setSharing = HttpApiEndpoint.put("setSharing", "/items/:id/sharing", {
  params: item,
  payload: ShareInput,
  success: ShareResult,
});

// ── The API for the CLI and agents. Deleting is deliberately not part of it. ─────────────────

const UPLOAD: readonly Scope[] = ["write", "publish", "restore"];

export class AgentApi extends HttpApi.make("keepstuff")
  .add(
    HttpApiGroup.make("library", { topLevel: true })
      .add(
        listItems,
        getItem,
        getVersion,
        HttpApiEndpoint.get("downloadVersionFile", `/items/:id/versions/:version${FILE}`, {
          params: { ...itemVersion, ...file },
          success: Bytes,
        }).annotateMerge(alsoForGuests(["read"], "open")),
        HttpApiEndpoint.get("getDraft", "/items/:id/draft", {
          params: item,
          success: DraftDetail,
        }).annotateMerge(alsoForGuests(["read"], "open")),
        HttpApiEndpoint.get("downloadDraftFile", `/items/:id/draft${FILE}`, {
          params: { ...item, ...file },
          success: Bytes,
        }).annotateMerge(alsoForGuests(["read"], "open")),
        // What a backup starts each item with, so none copies a database that is being restored:
        // it would replace good copies by what that database went back to.
        HttpApiEndpoint.get("getSharing", "/items/:id/sharing", {
          params: item,
          success: Schema.Struct({ sharing: Schema.NullOr(SharingRecord) }),
        }).annotateMerge(rule(["read"], "closed")),
        HttpApiEndpoint.get("listDeletions", "/deletions", {
          success: Schema.Struct({ deletions: Schema.Array(DeletionEntry) }),
        }).annotateMerge(rule(["read"], "closed")),
        HttpApiEndpoint.post("findMissingBlobs", "/blobs/missing", {
          payload: MissingBlobsInput,
          success: Schema.Struct({ missing: Schema.Array(Schema.String) }),
        }).annotateMerge(alsoForGuests(UPLOAD, "open")),
        // Files and drafts are not in the journal, so a restore sends them the usual way.
        HttpApiEndpoint.put("uploadBlob", "/blobs/:sha256", {
          params: { sha256: Sha256 },
          payload: Bytes,
          success: Done.pipe(created),
        }).annotateMerge(alsoForGuests(UPLOAD, "restore", "counted")),
        HttpApiEndpoint.put("saveDraft", "/items/:id/draft", {
          params: item,
          payload: SaveDraftInput,
          success: SaveDraftResult,
        }).annotateMerge(alsoForGuests(["write"], "restore", "counted")),
        HttpApiEndpoint.post("publish", "/items/:id/versions", {
          params: item,
          payload: PublishInput,
          success: PublishResult.pipe(created),
        }).annotateMerge(alsoForGuests(["publish"], "closed", "counted")),
        setSharing.annotateMerge(rule(["share"], "closed")),
        HttpApiEndpoint.post("recordBackup", "/backups", { success: Done }).annotateMerge(
          rule(["read"], "closed"),
        ),
        // Restoring runs only while the installation is closed, and nothing else may write then.
        HttpApiEndpoint.post("restoreRecord", "/restore/records", {
          payload: BackupRecord,
          success: Done,
        }).annotateMerge(rule(["restore"], { onlyFor: "restoring a backup" })),
        // Confirm maintenance and withdraw the item before restoring any content.
        HttpApiEndpoint.post("withdrawItem", "/restore/withdrawals", {
          payload: WithdrawItemInput,
          success: Done,
        }).annotateMerge(rule(["restore"], { onlyFor: "restoring a backup" })),
      )
      .middleware(Guard),
  )
  .annotate(HttpApi.ParseOptions, { errors: "all" })
  .prefix("/api/v1") {}

// ── The API of the management UI ─────────────────────────────────────────────────────────────

/** Whoever is signed in has every scope. What is left is whether they have to be the owner. */
const owner = (duringMaintenance: DuringMaintenance) => rule([], duringMaintenance);
const anyone = (duringMaintenance: DuringMaintenance, forGuests: "free" | "counted" = "free") =>
  alsoForGuests([], duringMaintenance, forGuests);

export class OwnerApi extends HttpApi.make("keepstuff-owner")
  .add(
    HttpApiGroup.make("management", { topLevel: true })
      .add(
        // Whether somebody is signed in, and who. The website asks before it shows one of their pages.
        HttpApiEndpoint.get("getSession", "/session", { success: OwnerSession }).annotateMerge(
          anyone("open"),
        ),
        listItems,
        getItem,
        getVersion,
        // The owner may hide what a restore brought back before anyone can see it. The handler
        // refuses everything else during maintenance.
        setSharing.annotateMerge(owner("open")),
        HttpApiEndpoint.post("restoreVersion", "/items/:id/versions/:version/restore", {
          params: itemVersion,
          payload: RestoreVersionInput,
          success: RestoreResult.pipe(created),
        }).annotateMerge(anyone("closed", "counted")),
        HttpApiEndpoint.put("setTags", "/items/:id/tags", {
          params: item,
          payload: SetTagsInput,
          success: SetTagsResult,
        }).annotateMerge(anyone("closed", "counted")),
        // On all pages at once, or on none.
        HttpApiEndpoint.post("renameTag", "/tags/rename", {
          payload: RenameTagInput,
          success: RenameTagResult,
        }).annotateMerge(owner("closed")),
        HttpApiEndpoint.post("undoRename", "/tags/rename/undo", {
          payload: UndoRenameInput,
          success: UndoRenameResult,
        }).annotateMerge(owner("closed")),
        HttpApiEndpoint.post("createPreview", "/items/:id/previews", {
          params: item,
          payload: CreatePreviewInput,
          success: PreviewResult,
        }).annotateMerge(anyone("closed")),
        // For an `<img>`. The name is another one for each picture, so a browser may keep it.
        HttpApiEndpoint.get("getThumbnail", "/items/:id/thumbnails/:name", {
          params: { ...item, name: Schema.String },
          success: Bytes,
        }).annotateMerge(anyone("open")),
        HttpApiEndpoint.delete("deleteItem", "/items/:id", {
          params: item,
          payload: DeleteItemInput,
          success: DeleteItemResult,
        }).annotateMerge(anyone("closed", "counted")),
        // Tokens stay open during maintenance, because an installation with an empty database has
        // none for the CLI to restore a backup with.
        HttpApiEndpoint.get("listTokens", "/tokens", {
          success: Schema.Struct({ tokens: Schema.Array(ApiTokenSummary) }),
        }).annotateMerge(anyone("open")),
        HttpApiEndpoint.post("createToken", "/tokens", {
          payload: CreateTokenInput,
          success: CreatedToken.pipe(created),
        }).annotateMerge(anyone("open", "counted")),
        HttpApiEndpoint.delete("revokeToken", "/tokens/:tokenId", {
          params: { tokenId: Schema.String },
          success: Done,
        }).annotateMerge(anyone("open", "counted")),
        HttpApiEndpoint.get("getSystem", "/system", { success: SystemStatus }).annotateMerge(
          owner("open"),
        ),
        HttpApiEndpoint.post("rebuild", "/system/rebuild", {
          query: { cursor: Schema.optional(Schema.String) },
          success: RebuildStep,
        }).annotateMerge(owner({ onlyFor: "rebuilding" })),
        HttpApiEndpoint.get("getTrials", "/trials", { success: TrialsStatus }).annotateMerge(
          owner("open"),
        ),
        HttpApiEndpoint.put("setTrials", "/trials", {
          payload: SetTrialsInput,
          success: TrialsStatus,
        }).annotateMerge(owner("closed")),
        // Also during maintenance: a guest may have an ID that a restore needs.
        HttpApiEndpoint.post("endTrials", "/trials/end", {
          payload: EndTrialsInput,
          success: TrialsStatus,
        }).annotateMerge(owner("open")),
      )
      .middleware(Guard),
  )
  .annotate(HttpApi.ParseOptions, { errors: "all" })
  .prefix("/admin/api") {}
