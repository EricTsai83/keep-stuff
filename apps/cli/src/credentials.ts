import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { orNull, readJson, writeJson } from "./disk.ts";
import { notConfigured } from "./errors.ts";

export type Connection = { readonly url: string; readonly token: string };

const SERVICE = "keepstuff";
export const configDirectory = () =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "keepstuff");
const configFile = () => join(configDirectory(), "config.json");
/** Where earlier versions of this CLI kept the token, next to the address. */
const oldTokenFile = () => join(configDirectory(), "token");
const hasKeychain = () => process.platform === "darwin";

/** Without a keychain, the token is here as well, so that one step replaces it with its address. */
const Config = Schema.Struct({
  url: Schema.optional(Schema.String),
  token: Schema.optional(Schema.String),
});

/** The environment wins, so CI and one-off runs need no stored settings. */
export const loadConnection = Effect.fn("loadConnection")(function* () {
  const url = process.env.KEEPSTUFF_URL ?? (yield* readJson(configFile(), Config))?.url;
  const token = url && (process.env.KEEPSTUFF_TOKEN ?? (yield* readToken(url)))?.trim();
  if (!url || !token) {
    return yield* notConfigured('Run "keepstuff login", or set KEEPSTUFF_URL and KEEPSTUFF_TOKEN');
  }
  yield* checkToken(token);
  return { url: yield* normalizeUrl(url), token };
});

/** If the token cannot be saved, the connection stays what it was. */
export const saveConnection = Effect.fn("saveConnection")(function* ({ url, token }: Connection) {
  const fs = yield* FileSystem.FileSystem;
  const normalized = yield* normalizeUrl(url);
  yield* fs.makeDirectory(configDirectory(), { recursive: true, mode: 0o700 });
  if (hasKeychain()) {
    yield* saveToKeychain(normalized, token);
    return yield* writeJson(configFile(), { url: normalized });
  }
  yield* writeJson(configFile(), { url: normalized, token }, 0o600);
  yield* fs.remove(oldTokenFile(), { force: true });
});

/** A request fails on any other one, with a message that repeats it. */
export const checkToken = (token: string) =>
  /^[\w-]+$/.test(token) ? Effect.void : Effect.fail(notConfigured("That is not an API token"));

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
  const account = yield* normalizeUrl(url);
  if (!hasKeychain()) {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* readJson(configFile(), Config);
    // The address may be from the environment, and the token must not go anywhere else.
    if (!config?.url || (yield* normalizeUrl(config.url)) !== account) return null;
    return config.token ?? (yield* orNull(fs.readFileString(oldTokenFile())));
  }
  const args = ["find-generic-password", "-s", SERVICE, "-a", account, "-w"];
  const result = yield* Effect.sync(() => spawnSync("security", args, { encoding: "utf8" }));
  return result.status === 0 ? result.stdout.trim() : null;
});

/** Sends the token through stdin, because command arguments are visible to other processes. */
const saveToKeychain = Effect.fn("saveToKeychain")(function* (url: string, token: string) {
  yield* checkToken(token);
  const command = `add-generic-password -U -s ${SERVICE} -a "${url}" -w "${token}"\n`;
  const result = yield* Effect.sync(() =>
    spawnSync("security", ["-i"], { input: command, encoding: "utf8" }),
  );
  if (result.status !== 0 || result.stderr) {
    return yield* notConfigured("The token could not be saved to the keychain");
  }
});
