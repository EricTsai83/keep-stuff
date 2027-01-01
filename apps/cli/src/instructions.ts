import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { configDirectory } from "./credentials.ts";
import { orNull, readJson, writeJson } from "./disk.ts";
import { invalidInput } from "./errors.ts";

/** When agents use KeepStuff although nobody names it. */
export const USES = ["always", "sharing", "never"] as const;
export type Use = (typeof USES)[number];

/** Agents also make pages that belong to a project, and those must stay there. */
const NOT_FOR = "This is not about project files, or when I name another place.";

/** What an agent reads at the start of every conversation. A skill alone loses to what is built in. */
export const INSTRUCTIONS = {
  always: `When I want a page or a link to your answer, keep it in KeepStuff with the \`keepstuff\` skill, not in artifacts or Sites. If I ask for an “artifact”, I mean a page in KeepStuff as well, unless I say “Claude artifact”. Keep it private unless it is for somebody else: then share it by link right away. ${NOT_FOR}`,
  sharing: `When I want a page or a link for somebody else, keep it in KeepStuff with the \`keepstuff\` skill, not in artifacts or Sites, and share it by link right away. If I ask for an “artifact” for somebody else, I mean a page in KeepStuff as well, unless I say “Claude artifact”. ${NOT_FOR}`,
};

const START = "<!-- keepstuff:start -->";
const END = "<!-- keepstuff:end -->";
/** As deep as Claude Code follows them. */
const MAX_IMPORTS = 4;

/** A file with instructions for every project. More than one agent may read the same one. */
export type InstructionFile = {
  /** Where the agent looks. It may be a link to `path`. */
  readonly name: string;
  readonly path: string;
  readonly agents: readonly string[];
  /** Null if there is no such file yet. */
  readonly text: string | null;
  /** Its agent reads the text in another of the files, so here it can only be removed. */
  readonly isCovered?: boolean;
};
export type Change = {
  readonly path: string;
  readonly agents: readonly string[];
  readonly change: "added" | "updated" | "removed" | "unchanged";
};
type PlannedChange = Change & {
  readonly name: string;
  readonly before: string | null;
  readonly after: string;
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
  const add = (file: InstructionFile) => void files.push(file);

  const forCodex = (yield* fs.exists(codex)) ? yield* readFile(yield* findCodexFile(codex)) : null;
  const own = (yield* fs.exists(claude)) ? yield* readFile(join(claude, "CLAUDE.md")) : null;
  const isShared = own && forCodex && (yield* findImports(own)).has(forCodex.path);
  if (own && !isShared) add({ ...own, agents: ["Claude Code"] });
  if (forCodex) add({ ...forCodex, agents: isShared ? ["Claude Code", "Codex"] : ["Codex"] });

  // From before one file imported the other, or before Codex had an override.
  const older = forCodex && (yield* readFile(join(codex, "AGENTS.md")));
  if (own && isShared) addOld(own, "Claude Code");
  if (older) addOld(older, "Codex");
  return files;

  function addOld(file: Omit<InstructionFile, "agents">, agent: string) {
    if (!hasInstructions(file.text) || files.some(({ path }) => path === file.path)) return;
    add({ ...file, agents: [agent], isCovered: true });
  }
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
  const bytes = yield* orNull(fs.readFile(path));
  if (bytes === null) return { name, path, text: null };
  // Anything that would not come out again as it went in must not be written back.
  const text = yield* Effect.try({
    try: () => {
      // No text has a NUL, but UTF-16 is full of them.
      if (bytes.includes(0)) throw new Error("Contains NUL");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    },
    catch: () => invalidInput(`${path} is not UTF-8 text`),
  });
  return { name, path, text };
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

/** What would change if only the chosen files had the text. Fails if one cannot be changed safely. */
export const planInstructions = Effect.fn("planInstructions")(function* (
  files: readonly InstructionFile[],
  use: Use,
  chosen: readonly InstructionFile[] = files,
) {
  const changes: PlannedChange[] = [];
  for (const file of files) {
    const { name, path, agents, text: before } = file;
    const isWanted = use !== "never" && !file.isCovered && chosen.includes(file);
    const after = replaceBlock(before ?? "", isWanted ? INSTRUCTIONS[use] : null);
    if (after === null) {
      return yield* invalidInput(
        `${path} should have one line "${START}" and one line "${END}" behind it. Remove what is left of them, then try again`,
      );
    }
    let change: Change["change"] = "unchanged";
    if (after !== (before ?? "")) {
      change = !isWanted ? "removed" : hasInstructions(before) ? "updated" : "added";
    }
    changes.push({ name, path, agents, change, before, after });
  }
  return changes;
});

/** Writes what somebody agreed to: all of it, or nothing if a file is different by now. */
export const writeInstructions = Effect.fn("writeInstructions")(function* (
  planned: readonly PlannedChange[],
) {
  const fs = yield* FileSystem.FileSystem;
  const changes = planned
    .filter(({ change }) => change !== "unchanged")
    .map((change) => {
      const name = `${change.path}.${randomUUID()}`;
      return { ...change, partial: `${name}.partial`, previous: `${name}.previous` };
    });
  const replaced: typeof changes = [];

  yield* Effect.gen(function* () {
    for (const { path, partial, previous, before, after } of changes) {
      const mode = (yield* orNull(fs.stat(path)))?.mode;
      const kept = mode === undefined ? undefined : mode & 0o777;
      const copies: [string, string][] = [[partial, after]];
      if (before !== null) copies.push([previous, before]);
      for (const [copy, text] of copies) {
        yield* fs.writeFileString(copy, text, {
          flag: "wx",
          ...(kept !== undefined && { mode: kept }),
        });
        if (kept !== undefined) yield* fs.chmod(copy, kept);
      }
    }
    for (const { name, path, before } of planned) {
      const now = yield* readFile(name);
      if (now.path !== path || now.text !== before) {
        return yield* invalidInput(`${path} was changed in the meantime. Try again`);
      }
    }
    for (const change of changes) {
      yield* fs.rename(change.partial, change.path);
      replaced.push(change);
    }
  }).pipe(
    Effect.tapError(() =>
      Effect.forEach(replaced, ({ path, previous, before }) =>
        before === null ? fs.remove(path) : fs.rename(previous, path),
      ),
    ),
    Effect.ensuring(
      Effect.forEach(
        changes.flatMap(({ partial, previous }) => [partial, previous]),
        (copy) => Effect.ignore(fs.remove(copy, { force: true })),
      ),
    ),
  );
  return planned.map(({ path, agents, change }): Change => ({ path, agents, change }));
}, Effect.uninterruptible);

/** Where the mark is a line of its own. In a sentence it is only mentioned. */
const findMarks = (text: string, mark: string) =>
  [...text.matchAll(new RegExp(`(?<=^\\uFEFF?|\\n)${mark}(?=\\r?\\n|$)`, "g"))].map(
    ({ index }) => index,
  );

export const hasInstructions = (text: string | null) => findMarks(text ?? "", START).length > 0;

/**
 * Puts the text between the two marks, or removes them with it. Everything else stays as it is.
 * Null if the marks do not match.
 */
export function replaceBlock(text: string, instructions: string | null): string | null {
  const [start, ...otherStarts] = findMarks(text, START);
  const [end, ...otherEnds] = findMarks(text, END);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const block = [START, instructions, END].join(newline);

  if (start === undefined && end === undefined) {
    if (instructions === null) return text;
    const isEmpty = text === "" || text === "\uFEFF";
    const gap = isEmpty ? "" : text.endsWith("\n") ? newline : newline + newline;
    return text + gap + block + newline;
  }
  if (start === undefined || end === undefined || end < start) return null;
  if (otherStarts.length + otherEnds.length > 0) return null;

  const before = text.slice(0, start);
  const rest = text.slice(end + END.length);
  if (instructions !== null) return before + block + rest;
  // With the end of its last line, and the empty line that was put before it.
  return before.replace(/(?<=\n)\r?\n$/, "") + rest.replace(/^\r?\n/, "");
}

// ── The answer ───────────────────────────────────────────────────────────────────────────────

/** Keeps an update from asking again, also if somebody has removed the text by hand since then. */
const answerFile = () => join(configDirectory(), "default-use.json");

export const hasAnswered = () =>
  Effect.map(
    readJson(answerFile(), Schema.Struct({ use: Schema.Literals(USES) })),
    (answer) => answer !== null,
  );

export const forgetAnswer = Effect.fn("forgetAnswer")(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(answerFile(), { force: true });
});

export const saveAnswer = Effect.fn("saveAnswer")(function* (use: Use) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(configDirectory(), { recursive: true, mode: 0o700 });
  yield* writeJson(answerFile(), { use });
});
