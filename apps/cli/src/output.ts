import * as Effect from "effect/Effect";
import { CliError } from "./errors.ts";

const print = (stream: NodeJS.WriteStream, text: string) =>
  Effect.sync(() => void stream.write(`${text}\n`));

const escaped = (character: string) =>
  `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;

/**
 * Shows control characters instead of sending them. Pages, file names and the server's answers may
 * be from anybody, and a terminal takes such characters for commands: to change what it shows, or
 * what a later paste inserts. In JSON this means the same as the character itself.
 */
const write = (stream: NodeJS.WriteStream, text: string) =>
  print(stream, text.replace(/[^\P{Cc}\n\t]/gu, escaped));

/** For a value inside of a line, which must not look like the next line or column. */
export const inLine = (value: string) => value.replace(/\p{Cc}/gu, escaped);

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

/** Help may have colours, which are control characters as well. It goes where `write` would. */
export const printHelp = (isResult: boolean, help: string) =>
  print(isResult ? process.stdout : process.stderr, help);

/** Shows a stored UTC time in the local time zone. */
export function localTime(iso: string | null): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" }).format(
    new Date(iso),
  );
}
