import { resolve } from "node:path";
import skill from "../../../../skills/keepstuff/SKILL.md";
import { printResult, progress } from "../output.ts";
import { hasOutdatedSkill, installSkills } from "../skill.ts";

const MESSAGES = {
  missing: "Installed",
  linked: "Nothing to install. This is a link, so it follows its target:",
  current: "Already up to date:",
  outdated: "Updated",
};

export async function installSkillCommand(options: { dir?: string; json: boolean }) {
  const skills = await installSkills(skill, options.dir && resolve(options.dir));
  const text = skills.map(({ path, before }) => `${MESSAGES[before]} ${path}`).join("\n");
  printResult(options.json, { ok: true, skills }, text);
}

/** Never fails, because an unreadable skill must not stop the command the user asked for. */
export async function warnAboutOldSkill(): Promise<void> {
  if (await hasOutdatedSkill(skill).catch(() => false)) {
    progress('The installed agent skill is out of date. Run "keepstuff skill install".');
  }
}
