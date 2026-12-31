import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { configDirectory } from "./credentials.ts";
import { orNull, readJson } from "./disk.ts";
import { invalidInput } from "./errors.ts";

/** `linked` is a symbolic link, so it follows whatever it points to. */
export type SkillState = "missing" | "linked" | "current" | "outdated";
export type InstalledSkill = { path: string; before: SkillState };
export type FoundSkill = { path: string; isLink: boolean };

/** Where agents look for skills that work in every project. */
const knownAgents = () => {
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const codex = process.env.CODEX_HOME || join(homedir(), ".codex");
  return [
    { home: claude, skillsFolder: join(claude, "skills") },
    // Codex shares this folder with other agents. Its own `~/.codex/skills` is deprecated.
    { home: codex, skillsFolder: join(homedir(), ".agents/skills") },
  ];
};

const detectSkillsFolders = Effect.fn("detectSkillsFolders")(function* () {
  const folders: string[] = [];
  for (const { home, skillsFolder } of knownAgents()) {
    if (yield* exists(home)) folders.push(skillsFolder);
  }
  return folders;
});

const skillFolder = (skillsFolder: string) => join(skillsFolder, "keepstuff");
/** Remembers folders that cannot be detected, so that later updates and reminders reach them too. */
const foldersFile = () => join(configDirectory(), "skills.json");
const skillFile = (skillsFolder: string) => join(skillFolder(skillsFolder), "SKILL.md");

/**
 * Installs into one folder and remembers it. Without a folder, installs for every detected agent and
 * updates the remembered folders. One whose skill was removed is forgotten instead of filled again.
 */
export const installSkills = Effect.fn("installSkills")(function* (skill: string, folder?: string) {
  const detected = yield* detectSkillsFolders();
  const others = yield* readFolders();
  if (folder !== undefined) {
    const installed = yield* installSkill(folder, skill);
    if (!detected.includes(folder)) yield* saveFolders([...new Set([...others, folder])]);
    return [installed];
  }
  const kept: string[] = [];
  for (const other of others) {
    if ((yield* skillState(other, skill)) !== "missing") kept.push(other);
  }
  if (kept.length < others.length) yield* saveFolders(kept);

  const targets = new Set([...detected, ...kept]);
  if (targets.size === 0) {
    return yield* invalidInput(
      "Found neither Claude Code nor Codex. Pass the skills folder of your agent with --dir",
    );
  }
  const installed: InstalledSkill[] = [];
  for (const target of targets) {
    installed.push(yield* installSkill(target, skill));
  }
  return installed;
});

/** Everywhere the skill is, also for an agent that has been removed since then. */
export const findSkills = Effect.fn("findSkills")(function* (skill: string) {
  const folders = [...knownAgents().map((agent) => agent.skillsFolder), ...(yield* readFolders())];
  const found: FoundSkill[] = [];
  for (const folder of new Set(folders)) {
    const state = yield* skillState(folder, skill);
    if (state !== "missing") found.push({ path: skillFolder(folder), isLink: state === "linked" });
  }
  return found;
});

/**
 * Removes what `installSkills` made, and forgets the other folders. A link was made by somebody
 * else, so it stays, and so does a folder that has more in it. Returns what is really gone.
 */
export const removeSkills = Effect.fn("removeSkills")(function* (skills: readonly FoundSkill[]) {
  const fs = yield* FileSystem.FileSystem;
  const removed: string[] = [];
  for (const { path } of skills) {
    // Looks again, because a link may have taken its place while a question was open.
    if (["linked", "missing"].includes(yield* skillState(dirname(path), ""))) continue;
    const file = join(path, "SKILL.md");
    yield* fs.remove(file);
    const isEmpty = (yield* fs.readDirectory(path)).length === 0;
    if (isEmpty) yield* fs.remove(path, { recursive: true });
    removed.push(isEmpty ? path : file);
  }
  yield* fs.remove(foldersFile(), { force: true });
  return removed;
});

export const hasOutdatedSkill = Effect.fn("hasOutdatedSkill")(function* (skill: string) {
  for (const folder of [...(yield* detectSkillsFolders()), ...(yield* readFolders())]) {
    if ((yield* skillState(folder, skill)) === "outdated") return true;
  }
  return false;
});

/** Compares an installed skill with the one that belongs to this CLI. */
const skillState = Effect.fn("skillState")(function* (skillsFolder: string, skill: string) {
  const fs = yield* FileSystem.FileSystem;
  for (const path of [skillFolder(skillsFolder), skillFile(skillsFolder)]) {
    if ((yield* orNull(fs.lstat(path)))?.type === "SymbolicLink") return "linked";
  }
  const installed = yield* orNull(fs.readFileString(skillFile(skillsFolder)));
  if (installed === null) return "missing";
  return installed === skill ? "current" : "outdated";
});

/** The installed file belongs to the CLI, so any other content is replaced. Links are left alone. */
const installSkill = Effect.fn("installSkill")(function* (skillsFolder: string, skill: string) {
  const fs = yield* FileSystem.FileSystem;
  const before: SkillState = yield* skillState(skillsFolder, skill);
  if (before === "missing" || before === "outdated") {
    yield* fs.makeDirectory(skillFolder(skillsFolder), { recursive: true });
    yield* fs.writeFileString(skillFile(skillsFolder), skill);
  }
  return { path: skillFolder(skillsFolder), before };
});

/** Earlier versions of this CLI also remembered an empty name, which is a different folder each time. */
const readFolders = () =>
  Effect.map(readJson(foldersFile(), Schema.Array(Schema.String)), (folders) =>
    (folders ?? []).filter((folder) => isAbsolute(folder)),
  );

const saveFolders = Effect.fn("saveFolders")(function* (folders: readonly string[]) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(configDirectory(), { recursive: true, mode: 0o700 });
  yield* fs.writeFileString(foldersFile(), `${JSON.stringify(folders, null, 2)}\n`);
});

const exists = Effect.fn("exists")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* orNull(fs.lstat(path))) !== null;
});
