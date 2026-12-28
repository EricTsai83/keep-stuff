import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import * as Effect from "effect/Effect";
import { ApiClient } from "../api-client.ts";
import { loadConnection, saveConnection } from "../credentials.ts";
import { CliError } from "../errors.ts";
import { openBrowser } from "../open-browser.ts";
import { printResult, progress } from "../output.ts";

const notConfigured = (message: string) => new CliError({ code: "NOT_CONFIGURED", message });

export const loginCommand = Effect.fn("login")(function* (options: { url: string; json: boolean }) {
  const settings = yield* Effect.try({
    try: () => new URL("/settings", options.url),
    catch: () => notConfigured(`"${options.url}" is not a URL`),
  });
  yield* progress(`Create a token at ${settings}`);
  const connection = { url: options.url, token: yield* readSecret("API token: ") };
  yield* Effect.flatMap(ApiClient, (api) => api.listItems({ limit: 1 })).pipe(
    Effect.provide(ApiClient.layerOf(connection)), // Proves the token works.
  );
  yield* saveConnection(connection);
  yield* printResult(options.json, { ok: true, url: options.url }, `Connected to ${options.url}`);
});

export const manageCommand = Effect.fn("manage")(function* (options: { json: boolean }) {
  const { url } = yield* loadConnection();
  yield* openBrowser(url);
  yield* printResult(options.json, { ok: true, url }, url);
});

/** Asks without echoing what is typed. Also accepts a piped value. */
const readSecret = (question: string) =>
  Effect.callback<string, CliError>((resume) => {
    const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
    process.stderr.write(question);
    const lines = createInterface({
      input: process.stdin,
      output: silent,
      terminal: process.stdin.isTTY,
    });
    lines.on("line", (line) => {
      resume(Effect.succeed(line.trim()));
      lines.close();
    });
    // Ctrl+C or the end of the input. Without effect if a line came first.
    lines.on("close", () => {
      process.stderr.write("\n");
      resume(Effect.fail(notConfigured("No token was entered")));
    });
    return Effect.sync(() => lines.close());
  });
