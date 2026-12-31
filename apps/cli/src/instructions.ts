import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { configDirectory } from "./credentials.ts";
import { orNull, readJson, writeJson, writeText } from "./disk.ts";
import { invalidInput } from "./errors.ts";

/** When agents use KeepStuff although nobody names it. */
export const USES = ["always", "sharing", "never"] as const;
export type Use = (typeof USES)[number];

/** Agents also make pages that belong to a project, and those must stay there. */
const NOT_FOR = "This is not about project files, or when I name another place.";

/** What an agent reads at the start of every conversation. A skill alone loses to what is built in. */
export const INSTRUCTIONS = {
  always: `When I want a page or a link to your answer, keep it in KeepStuff with the \`keepstuff\` skill, not in artifacts or Sites. Keep it private unless it is for somebody else: then share it by link right away. ${NOT_FOR}`,
  sharing: `When I want a page or a link for somebody else, keep it in KeepStuff with the \`keepstuff\` skill, not in artifacts or Sites, and share it by link right away. ${NOT_FOR}`,
};

const START = "<!-- keepstuff:start -->";
const END = "<!-- keepstuff:end -->";
/** As deep as Claude Code follows them. */
const MAX_IMPORTS = 4;

/** A file with instructions for every project. More than one agent may read the same one. */
export type InstructionFile = {
  readonly path: string;
  readonly agents: readonly string[];
  /** Null if there is no such file yet. */
  readonly text: string | null;
};
export type Change = {
  path: string;
  agents: readonly string[];
  change: "added" | "updated" | "removed" | "unchanged";
};

/**
 * Finds what the agents on this computer really read. If the file of Claude Code imports the one of
 * Codex, or is a link to it, that one is enough for both.
 */
export const findInstructionFiles = Effect.fn("findInstructionFiles")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const codex = process.env.CODEX_HOME || join(homedir(), ".codex");
  const files: InstructionFile[] = [];

  const forCodex = (yield* fs.exists(codex)) ? yield* readFile(yield* findCodexFile(codex)) : null;
  if (yield* fs.exists(claude)) {
    const own = yield* readFile(join(claude, "CLAUDE.md"));
    const isShared = forCodex !== null && (yield* findImports(own)).has(forCodex.path);
    if (isShared) return [{ ...forCodex, agents: ["Claude Code", "Codex"] }];
    files.push({ ...own, agents: ["Claude Code"] });
  }
  if (forCodex) files.push({ ...forCodex, agents: ["Codex"] });
  return files;
});

/** Codex reads only the first of these that has any text. */
const findCodexFile = Effect.fn("findCodexFile")(function* (folder: string) {
  const override = join(folder, "AGENTS.override.md");
  const { text } = yield* readFile(override);
  return text?.trim() ? override : join(folder, "AGENTS.md");
});

const readFile = Effect.fn("readFile")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* followLinks(name);
  return { path, text: yield* orNull(fs.readFileString(path)) };
});

/** The place that a change has to go to, so that a link stays a link. */
const followLinks = Effect.fn("followLinks")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const real = yield* orNull(fs.realPath(path));
  if (real !== null) return real;
  if (yield* orNull(fs.readLink(path))) {
    return yield* invalidInput(`${path} is a link to a file that does not exist`);
  }
  return join((yield* orNull(fs.realPath(dirname(path)))) ?? dirname(path), basename(path));
});

/** Every file that Claude Code reads together with this one, which is among them. */
const findImports = Effect.fn("findImports")(function* (first: {
  path: string;
  text: string | null;
}) {
  const found = new Set([first.path]);
  let files = [first];
  for (let depth = 0; depth < MAX_IMPORTS && files.length > 0; depth++) {
    const next: typeof files = [];
    for (const { path, text } of files) {
      for (const name of readImports(text ?? "")) {
        const target = isAbsolute(name) ? name : resolve(dirname(path), name);
        // Whatever cannot be read, such as a name in a sentence, is no import.
        const file = yield* readFile(target).pipe(Effect.catch(() => Effect.succeed(null)));
        if (file === null || found.has(file.path)) continue;
        found.add(file.path);
        next.push(file);
      }
    }
    files = next;
  }
  return found;
});

/** `@path` anywhere, but not in code. A space in the path has a backslash. */
export function readImports(text: string): string[] {
  const prose = text
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, "");
  return [...prose.matchAll(/(?<=^|\s)@((?:\\ |\S)+)/g)].map(([, path = ""]) =>
    path.replaceAll("\\ ", " ").replace(/^~(?=\/)/, homedir()),
  );
}

/** Changes these files and leaves everything else in them as it is. Checks all of them first. */
export const writeInstructions = Effect.fn("writeInstructions")(function* (
  files: readonly (InstructionFile & { use: Use })[],
) {
  const changes: (Change & { before: string | null; after: string })[] = [];
  for (const { path, agents, text: before, use } of files) {
    const after = replaceBlock(before ?? "", use === "never" ? null : INSTRUCTIONS[use]);
    if (after === null) {
      return yield* invalidInput(
        `${path} should have one "${START}" and one "${END}" behind it. Remove what is left of them, then try again`,
      );
    }
    const change =
      after === (before ?? "")
        ? "unchanged"
        : use === "never"
          ? "removed"
          : hasInstructions(before)
            ? "updated"
            : "added";
    changes.push({ path, agents, change, before, after });
  }
  for (const { path, change, after } of changes) {
    if (change !== "unchanged") yield* writeText(path, after);
  }
  return changes.map(({ path, agents, change }): Change => ({ path, agents, change }));
});

export const hasInstructions = (text: string | null) => text?.includes(START) ?? false;

/** Puts the text between the two marks, or removes them with it. Null if the marks do not match. */
export function replaceBlock(text: string, instructions: string | null): string | null {
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  const isUnique = start === text.lastIndexOf(START) && end === text.lastIndexOf(END);
  if (!isUnique || (start === -1) !== (end === -1) || end < start) return null;

  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const block = [START, instructions, END].join(newline);
  if (start === -1) {
    if (instructions === null) return text;
    const before = text.trimEnd();
    return `${before && before + newline + newline}${block}${newline}`;
  }
  const rest = text.slice(end + END.length);
  if (instructions !== null) return text.slice(0, start) + block + rest;
  const before = text.slice(0, start).trimEnd();
  return `${before && before + newline}${before ? rest.replace(/^\r?\n/, "") : rest.trimStart()}`;
}

// ── The answer ───────────────────────────────────────────────────────────────────────────────

/** Keeps an update from asking again, also if somebody has removed the text by hand since then. */
const answerFile = () => join(configDirectory(), "default-use.json");

export const hasAnswered = () =>
  Effect.map(
    readJson(answerFile(), Schema.Struct({ use: Schema.Literals(USES) })),
    (answer) => answer !== null,
  );

export const saveAnswer = Effect.fn("saveAnswer")(function* (use: Use) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(configDirectory(), { recursive: true, mode: 0o700 });
  yield* writeJson(answerFile(), { use });
});
