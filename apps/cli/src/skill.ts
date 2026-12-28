import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { configDirectory } from "./credentials.ts";

/** `linked` is a symbolic link, so it follows whatever it points to. */
export type SkillState = "missing" | "linked" | "current" | "outdated";
export type InstalledSkill = { path: string; before: SkillState };

/** Where Claude Code looks for skills that work in every project. */
const defaultSkillsFolder = () =>
  join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills");

const skillFolder = (skillsFolder: string) => join(skillsFolder, "keepstuff");
/** Remembers the folders of other agents, so that later updates and reminders reach them too. */
const foldersFile = () => join(configDirectory(), "skills.json");
const skillFile = (skillsFolder: string) => join(skillFolder(skillsFolder), "SKILL.md");

/**
 * Installs into one folder and remembers it. Without a folder, installs for Claude Code and updates
 * every remembered folder. A folder whose skill was removed is forgotten instead of filled again.
 */
export async function installSkills(skill: string, folder?: string): Promise<InstalledSkill[]> {
  const others = await readFolders();
  if (folder !== undefined) {
    const installed = await installSkill(folder, skill);
    if (folder !== defaultSkillsFolder()) await saveFolders([...new Set([...others, folder])]);
    return [installed];
  }
  const kept: string[] = [];
  for (const other of others) {
    if ((await skillState(other, skill)) !== "missing") kept.push(other);
  }
  if (kept.length < others.length) await saveFolders(kept);

  const installed: InstalledSkill[] = [];
  for (const target of [defaultSkillsFolder(), ...kept]) {
    installed.push(await installSkill(target, skill));
  }
  return installed;
}

export async function hasOutdatedSkill(skill: string): Promise<boolean> {
  for (const folder of [defaultSkillsFolder(), ...(await readFolders())]) {
    if ((await skillState(folder, skill)) === "outdated") return true;
  }
  return false;
}

/** Compares an installed skill with the one that belongs to this CLI. */
async function skillState(skillsFolder: string, skill: string): Promise<SkillState> {
  for (const path of [skillFolder(skillsFolder), skillFile(skillsFolder)]) {
    if ((await lstat(path).catch(ignoreMissing))?.isSymbolicLink()) return "linked";
  }
  const installed = await readFile(skillFile(skillsFolder), "utf8").catch(ignoreMissing);
  if (installed === null) return "missing";
  return installed === skill ? "current" : "outdated";
}

/** The installed file belongs to the CLI, so any other content is replaced. Links are left alone. */
async function installSkill(skillsFolder: string, skill: string): Promise<InstalledSkill> {
  const before = await skillState(skillsFolder, skill);
  if (before === "missing" || before === "outdated") {
    await mkdir(skillFolder(skillsFolder), { recursive: true });
    await writeFile(skillFile(skillsFolder), skill);
  }
  return { path: skillFolder(skillsFolder), before };
}

async function readFolders(): Promise<string[]> {
  const text = await readFile(foldersFile(), "utf8").catch(ignoreMissing);
  return text === null ? [] : JSON.parse(text);
}

async function saveFolders(folders: string[]): Promise<void> {
  await mkdir(configDirectory(), { recursive: true, mode: 0o700 });
  await writeFile(foldersFile(), `${JSON.stringify(folders, null, 2)}\n`);
}

function ignoreMissing(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}
