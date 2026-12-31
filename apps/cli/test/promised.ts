import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import type { FileKind, VersionContent, Visibility } from "@keepstuff/core";
import * as core from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { FileSystem } from "effect/FileSystem";
import { systemError } from "effect/PlatformError";
import * as Scope from "effect/Scope";
import { ApiClient } from "../src/api-client.ts";
import * as backup from "../src/commands/backup.ts";
import * as library from "../src/commands/library.ts";
import * as content from "../src/content.ts";
import type { Connection } from "../src/credentials.ts";
import * as instructions from "../src/instructions.ts";
import * as preview from "../src/preview-server.ts";
import * as skill from "../src/skill.ts";

/** The parts of the CLI as plain functions, so that the tests read like a user's steps. */

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem>) =>
  Effect.runPromise(Effect.provide(effect, NodeFileSystem.layer));

export type Api = ReturnType<typeof connect>;
export function connect(connection: Connection) {
  const call = <A, E>(effect: Effect.Effect<A, E, ApiClient | FileSystem>) =>
    run(Effect.provide(effect, ApiClient.layerOf(connection)));
  return {
    call,
    getItem: (id: string) => call(Effect.flatMap(ApiClient, (api) => api.getItem(id))),
    listItems: (query: Parameters<ApiClient["Service"]["listItems"]>[0]) =>
      call(Effect.flatMap(ApiClient, (api) => api.listItems(query))),
    download: (id: string, from: number | "draft", kind: FileKind, path: string) =>
      call(Effect.flatMap(ApiClient, (api) => api.download(id, from, kind, path))),
    share: (id: string, visibility: Visibility, expectedVersion?: number) =>
      call(Effect.flatMap(ApiClient, (api) => api.share(id, visibility, expectedVersion))),
  };
}

export const exportCommand = (api: Api, options: Parameters<typeof backup.exportCommand>[0]) =>
  api.call(backup.exportCommand(options));
export const importCommand = (api: Api, folder: string, options: { json: boolean }) =>
  api.call(backup.importCommand(folder, options));
export const saveCommand = (api: Api, ...input: Parameters<typeof library.saveCommand>) =>
  api.call(library.saveCommand(...input));
export const publishCommand = (api: Api, ...input: Parameters<typeof library.publishCommand>) =>
  api.call(library.publishCommand(...input));
export const getCommand = (
  api: Api,
  id: string,
  options: Parameters<typeof library.getCommand>[1],
) => api.call(library.getCommand(id, options));

export const readPage = (input: string, source?: string) => run(content.readPage(input, source));
export const buildContent = (...args: Parameters<typeof content.buildContent>) =>
  run(content.buildContent(...args));

export async function startPreview(input: string) {
  const scope = Scope.makeUnsafe();
  const url = await run(Effect.provideService(preview.startPreview(input), Scope.Scope, scope));
  return { url, server: { close: () => Effect.runPromise(Scope.close(scope, Exit.void)) } };
}

export const installSkills = (text: string, folder?: string) =>
  run(skill.installSkills(text, folder));
export const findSkills = (text: string) => run(skill.findSkills(text));
export const removeSkills = (...args: Parameters<typeof skill.removeSkills>) =>
  run(skill.removeSkills(...args));
export const hasOutdatedSkill = (text: string) => run(skill.hasOutdatedSkill(text));

export const findInstructionFiles = () => run(instructions.findInstructionFiles());
export const planInstructions = (...args: Parameters<typeof instructions.planInstructions>) =>
  run(instructions.planInstructions(...args));
export const writeInstructions = (...args: Parameters<typeof instructions.writeInstructions>) =>
  run(instructions.writeInstructions(...args));
/** On a computer where nothing can take the place of this file. */
export const writeInstructionsExcept = (
  locked: string,
  ...args: Parameters<typeof instructions.writeInstructions>
) =>
  run(
    Effect.updateService(instructions.writeInstructions(...args), FileSystem, (fs) => ({
      ...fs,
      rename: (from, to) =>
        to === locked
          ? Effect.fail(
              systemError({ _tag: "PermissionDenied", module: "FileSystem", method: "rename" }),
            )
          : fs.rename(from, to),
    })),
  );

export const sha256Hex = (data: string) => Effect.runPromise(core.sha256Hex(data));
export const fingerprint = (version: VersionContent) =>
  Effect.runPromise(core.fingerprint(version));
