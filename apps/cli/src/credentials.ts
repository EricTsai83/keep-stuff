import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { orNull, readJson } from "./disk.ts";
import { CliError } from "./errors.ts";

export type Connection = { readonly url: string; readonly token: string };

const SERVICE = "keepstuff";
export const configDirectory = () =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "keepstuff");
const configFile = () => join(configDirectory(), "config.json");
const tokenFile = () => join(configDirectory(), "token");
const hasKeychain = process.platform === "darwin";

const Config = Schema.Struct({ url: Schema.optional(Schema.String) });

const notConfigured = (message: string) => new CliError({ code: "NOT_CONFIGURED", message });

/** The environment wins, so CI and one-off runs need no stored settings. */
export const loadConnection = Effect.fn("loadConnection")(function* () {
  const url = process.env.KEEPSTUFF_URL ?? (yield* readJson(configFile(), Config))?.url;
  const token = url && (process.env.KEEPSTUFF_TOKEN ?? (yield* readToken(url)));
  if (!url || !token) {
    return yield* notConfigured('Run "keepstuff login", or set KEEPSTUFF_URL and KEEPSTUFF_TOKEN');
  }
  return { url: yield* normalizeUrl(url), token };
});

export const saveConnection = Effect.fn("saveConnection")(function* ({ url, token }: Connection) {
  const fs = yield* FileSystem.FileSystem;
  const normalized = yield* normalizeUrl(url);
  yield* fs.makeDirectory(configDirectory(), { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(configFile(), `${JSON.stringify({ url: normalized }, null, 2)}\n`);
  if (hasKeychain) yield* saveToKeychain(normalized, token);
  else yield* fs.writeFileString(tokenFile(), token, { mode: 0o600 });
});

export const normalizeUrl = Effect.fn("normalizeUrl")(function* (value: string) {
  const url = yield* Effect.try({
    try: () => new URL(value),
    catch: () => notConfigured(`"${value}" is not a URL`),
  });
  if (url.protocol !== "https:" && url.hostname !== "localhost") {
    return yield* notConfigured("The URL must use https");
  }
  return url.origin;
});

const readToken = Effect.fn("readToken")(function* (url: string) {
  if (!hasKeychain) {
    const fs = yield* FileSystem.FileSystem;
    return yield* orNull(fs.readFileString(tokenFile()));
  }
  const account = yield* normalizeUrl(url);
  const args = ["find-generic-password", "-s", SERVICE, "-a", account, "-w"];
  const result = yield* Effect.sync(() => spawnSync("security", args, { encoding: "utf8" }));
  return result.status === 0 ? result.stdout.trim() : null;
});

/** Sends the token through stdin, because command arguments are visible to other processes. */
const saveToKeychain = Effect.fn("saveToKeychain")(function* (url: string, token: string) {
  if (!/^[\w-]+$/.test(token)) return yield* notConfigured("That is not an API token");
  const command = `add-generic-password -U -s ${SERVICE} -a "${url}" -w "${token}"\n`;
  const result = yield* Effect.sync(() =>
    spawnSync("security", ["-i"], { input: command, encoding: "utf8" }),
  );
  if (result.status !== 0 || result.stderr) {
    return yield* notConfigured("The token could not be saved to the keychain");
  }
});
