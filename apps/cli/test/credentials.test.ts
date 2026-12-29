import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import type { FileSystem } from "effect/FileSystem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadConnection, saveConnection } from "../src/credentials.ts";

/** Where there is no keychain. These tests must never reach the one of this computer. */

vi.mock("node:child_process", () => ({
  spawnSync: () => {
    throw new Error("No test may use the keychain");
  },
}));

let folder: string;
beforeEach(async () => {
  const home = await mkdtemp(join(tmpdir(), "keepstuff-credentials-"));
  folder = join(home, "keepstuff");
  vi.stubEnv("XDG_CONFIG_HOME", home);
  vi.stubEnv("KEEPSTUFF_URL", undefined);
  vi.stubEnv("KEEPSTUFF_TOKEN", undefined);
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem>) =>
  Effect.runPromise(Effect.provide(effect, NodeFileSystem.layer));
const first = { url: "https://first.example", token: "ks_first" };
const second = { url: "https://second.example", token: "ks_second" };

it("keeps an address and its token in one file that only its owner can read", async () => {
  await run(saveConnection(first));
  await run(saveConnection(second));
  expect(await run(loadConnection())).toEqual(second);
  expect(await readdir(folder)).toEqual(["config.json"]);
  expect((await stat(join(folder, "config.json"))).mode & 0o777).toBe(0o600);
});

it("sends a token to no other address than the one it was saved for", async () => {
  await run(saveConnection(first));
  vi.stubEnv("KEEPSTUFF_URL", second.url);
  await expect(run(loadConnection())).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  vi.stubEnv("KEEPSTUFF_URL", `${first.url}/`);
  expect(await run(loadConnection())).toEqual(first);
});

it("only reads the token saved alongside the address", async () => {
  await mkdir(folder);
  await writeFile(join(folder, "config.json"), JSON.stringify({ url: first.url }));
  await writeFile(join(folder, "token"), first.token);
  await expect(run(loadConnection())).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  await run(saveConnection(second));
  expect(await run(loadConnection())).toEqual(second);
  expect(await readFile(join(folder, "token"), "utf8")).toBe(first.token);
});
