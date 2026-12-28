import type { ErrorCode, ErrorDetails } from "@keepstuff/core";

export type CliErrorCode =
  | ErrorCode
  | "VERIFY_FAILED"
  | "NOT_CONFIGURED"
  | "OUTPUT_NOT_EMPTY"
  | "BACKUP_INCOMPLETE"
  | "RESTORE_INCOMPLETE";

/** A failure with a code that agents can act on. */
export class CliError extends Error {
  readonly code: CliErrorCode;
  readonly details: ErrorDetails | undefined;

  constructor(code: CliErrorCode, message: string, details?: ErrorDetails) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.details = details;
  }
}
