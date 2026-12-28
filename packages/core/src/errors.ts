import * as Schema from "effect/Schema";

/** Every error code the API can return, with its HTTP status. */
export const ERROR_STATUS = {
  INVALID_INPUT: 422,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  DRAFT_CONFLICT: 409,
  MISSING_BLOB: 409,
  NOT_PUBLISHED: 409,
  ITEM_DELETED: 410,
  UNAVAILABLE: 503,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;
export type ErrorDetails = { readonly [name: string]: unknown };

export type ErrorBody = {
  readonly ok: false;
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly details?: ErrorDetails | undefined;
  };
};

const fields = {
  message: Schema.String,
  details: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
};

// The expected failures. Their messages are safe to show to the caller, and each tag is the code
// that the caller sees.
export class InvalidInput extends Schema.TaggedError<InvalidInput>()("INVALID_INPUT", fields) {}
export class Unauthorized extends Schema.TaggedError<Unauthorized>()("UNAUTHORIZED", fields) {}
export class Forbidden extends Schema.TaggedError<Forbidden>()("FORBIDDEN", fields) {}
export class NotFound extends Schema.TaggedError<NotFound>()("NOT_FOUND", fields) {}
export class VersionConflict extends Schema.TaggedError<VersionConflict>()(
  "VERSION_CONFLICT",
  fields,
) {}
export class DraftConflict extends Schema.TaggedError<DraftConflict>()("DRAFT_CONFLICT", fields) {}
export class MissingBlob extends Schema.TaggedError<MissingBlob>()("MISSING_BLOB", fields) {}
export class NotPublished extends Schema.TaggedError<NotPublished>()("NOT_PUBLISHED", fields) {}
export class ItemDeleted extends Schema.TaggedError<ItemDeleted>()("ITEM_DELETED", fields) {}
export class Unavailable extends Schema.TaggedError<Unavailable>()("UNAVAILABLE", fields) {}
export class Internal extends Schema.TaggedError<Internal>()("INTERNAL", fields) {}

export type AppError =
  | InvalidInput
  | Unauthorized
  | Forbidden
  | NotFound
  | VersionConflict
  | DraftConflict
  | MissingBlob
  | NotPublished
  | ItemDeleted
  | Unavailable
  | Internal;

export const toErrorBody = ({ _tag: code, message, details }: AppError): ErrorBody => ({
  ok: false,
  error: details ? { code, message, details } : { code, message },
});

/** Tells the failures above from everything that callers should not get to see. */
export const isAppError = (error: unknown): error is AppError =>
  error instanceof Error && "_tag" in error && String(error._tag) in ERROR_STATUS;
