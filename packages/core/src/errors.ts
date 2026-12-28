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
export type ErrorDetails = Record<string, unknown>;

export type ErrorBody = {
  ok: false;
  error: { code: ErrorCode; message: string; details?: ErrorDetails };
};

/** An expected failure that is safe to show to the caller. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails | undefined;

  constructor(code: ErrorCode, message: string, details?: ErrorDetails) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }

  get status(): (typeof ERROR_STATUS)[ErrorCode] {
    return ERROR_STATUS[this.code];
  }

  toBody(): ErrorBody {
    const { code, message, details } = this;
    return { ok: false, error: details ? { code, message, details } : { code, message } };
  }
}
