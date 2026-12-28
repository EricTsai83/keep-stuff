import * as Effect from "effect/Effect";
import { CliError } from "./errors.ts";

const write = (stream: NodeJS.WriteStream, text: string) =>
  Effect.sync(() => void stream.write(`${text}\n`));

/** Results go to stdout. Everything meant for a watching person goes to stderr. */
export const progress = (message: string) => write(process.stderr, message);

const printJson = (value: unknown) => write(process.stdout, JSON.stringify(value, null, 2));

export const printResult = (json: boolean, value: unknown, text: string) =>
  json ? printJson(value) : write(process.stdout, text);

export function printError(json: boolean, error: unknown): Effect.Effect<void> {
  const known = error instanceof CliError;
  const code = known ? error.code : "INTERNAL";
  const message = error instanceof Error ? error.message : String(error);
  const details = known ? error.details : undefined;
  if (json) return printJson({ ok: false, error: { code, message, ...(details && { details }) } });
  return progress(`${code}: ${message}`);
}

/** Shows a stored UTC time in the local time zone. */
export function localTime(iso: string | null): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" }).format(
    new Date(iso),
  );
}
