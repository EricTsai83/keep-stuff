import { CliError } from "./errors.ts";

/** Results go to stdout. Everything meant for a watching person goes to stderr. */
export function progress(message: string): void {
  process.stderr.write(`${message}\n`);
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function printResult(json: boolean, value: unknown, text: string): void {
  if (json) printJson(value);
  else process.stdout.write(`${text}\n`);
}

export function printError(json: boolean, error: unknown): void {
  const known = error instanceof CliError;
  const code = known ? error.code : "INTERNAL";
  const message = error instanceof Error ? error.message : String(error);
  const details = known ? error.details : undefined;
  if (json) printJson({ ok: false, error: { code, message, ...(details && { details }) } });
  else progress(`${code}: ${message}`);
}

/** Shows a stored UTC time in the local time zone. */
export function localTime(iso: string | null): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short" }).format(
    new Date(iso),
  );
}
