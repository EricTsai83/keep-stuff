import type { ErrorCode, ErrorDetails } from "@keepstuff/core";
import * as Data from "effect/Data";

export type CliErrorCode =
  | ErrorCode
  | "VERIFY_FAILED"
  | "NOT_CONFIGURED"
  | "OUTPUT_NOT_EMPTY"
  | "BACKUP_INCOMPLETE"
  | "RESTORE_INCOMPLETE";

/** A failure with a code that agents can act on. */
export class CliError extends Data.TaggedError("CliError")<{
  readonly code: CliErrorCode;
  readonly message: string;
  readonly details?: ErrorDetails | undefined;
  /** What is behind it, for whoever looks for a bug. It is never printed as a part of the result. */
  readonly cause?: unknown;
}> {}

export const invalidInput = (message: string, cause?: unknown) =>
  new CliError({ code: "INVALID_INPUT", message, cause });
export const notConfigured = (message: string) => new CliError({ code: "NOT_CONFIGURED", message });
export const internal = (message: string, cause?: unknown) =>
  new CliError({ code: "INTERNAL", message, cause });

export const hasCode = (error: unknown, code: CliErrorCode): error is CliError =>
  error instanceof CliError && error.code === code;
