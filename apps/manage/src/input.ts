import { AppError } from "@keepstuff/core";
import type { AppContext } from "./context.ts";

/** The part of a Zod schema these helpers need. */
type Schema<Output> = {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: Output }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
};

export function parse<Output>(schema: Schema<Output>, value: unknown): Output {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues.map(({ path, message }) => ({
    path: path.map(String).join("."),
    message,
  }));
  const [first] = issues;
  const message = first ? [first.path, first.message].filter(Boolean).join(": ") : "Invalid input";
  throw new AppError("INVALID_INPUT", message, { issues });
}

export async function parseBody<Output>(c: AppContext, schema: Schema<Output>): Promise<Output> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new AppError("INVALID_INPUT", "The request body must be JSON");
  }
  return parse(schema, body);
}

export function parseVersion(value: string | undefined): number {
  const version = Number(value);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new AppError("INVALID_INPUT", "The version must be a positive whole number");
  }
  return version;
}
