import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { CliError } from "./errors.ts";

export type Connection = { url: string; token: string };

const SERVICE = "keepstuff";
export const configDirectory = () =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "keepstuff");
const configFile = () => join(configDirectory(), "config.json");
const tokenFile = () => join(configDirectory(), "token");
const hasKeychain = process.platform === "darwin";

/** The environment wins, so CI and one-off runs need no stored settings. */
export async function loadConnection(): Promise<Connection> {
  const url = process.env.KEEPSTUFF_URL ?? (await readConfiguredUrl());
  const token = url && (process.env.KEEPSTUFF_TOKEN ?? (await readToken(url)));
  if (!url || !token) {
    throw new CliError(
      "NOT_CONFIGURED",
      'Run "keepstuff login", or set KEEPSTUFF_URL and KEEPSTUFF_TOKEN',
    );
  }
  return { url: normalizeUrl(url), token };
}

export async function saveConnection({ url, token }: Connection): Promise<void> {
  const normalized = normalizeUrl(url);
  await mkdir(configDirectory(), { recursive: true, mode: 0o700 });
  await writeFile(configFile(), `${JSON.stringify({ url: normalized }, null, 2)}\n`);
  if (hasKeychain) saveToKeychain(normalized, token);
  else await writeFile(tokenFile(), token, { mode: 0o600 });
}

export function normalizeUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError("NOT_CONFIGURED", `"${value}" is not a URL`);
  }
  if (url.protocol !== "https:" && url.hostname !== "localhost") {
    throw new CliError("NOT_CONFIGURED", "The URL must use https");
  }
  return url.origin;
}

async function readConfiguredUrl(): Promise<string | undefined> {
  const text = await readFile(configFile(), "utf8").catch(() => null);
  return text === null ? undefined : JSON.parse(text).url;
}

async function readToken(url: string): Promise<string | null> {
  if (!hasKeychain) return readFile(tokenFile(), "utf8").catch(() => null);
  const args = ["find-generic-password", "-s", SERVICE, "-a", normalizeUrl(url), "-w"];
  const result = spawnSync("security", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** Sends the token through stdin, because command arguments are visible to other processes. */
function saveToKeychain(url: string, token: string): void {
  if (!/^[\w-]+$/.test(token)) throw new CliError("NOT_CONFIGURED", "That is not an API token");
  const command = `add-generic-password -U -s ${SERVICE} -a "${url}" -w "${token}"\n`;
  const result = spawnSync("security", ["-i"], { input: command, encoding: "utf8" });
  if (result.status !== 0 || result.stderr) {
    throw new CliError("NOT_CONFIGURED", "The token could not be saved to the keychain");
  }
}
