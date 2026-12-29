import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import skill from "../../../../skills/keepstuff/SKILL.md";
import { checkFolderName } from "../disk.ts";
import { printResult, progress } from "../output.ts";
import { hasOutdatedSkill, installSkills } from "../skill.ts";

const MESSAGES = {
  missing: "Installed",
  linked: "Nothing to install. This is a link, so it follows its target:",
  current: "Already up to date:",
  outdated: "Updated",
};

export const installSkillCommand = Effect.fn("skill install")(function* (options: {
  dir?: string | undefined;
  json: boolean;
}) {
  const { dir } = options;
  if (dir !== undefined) yield* checkFolderName(dir);
  const skills = yield* installSkills(skill, dir && resolve(dir));
  const text = skills.map(({ path, before }) => `${MESSAGES[before]} ${path}`).join("\n");
  yield* printResult(options.json, { ok: true, skills }, text);
});

/** Never fails, because an unreadable skill must not stop the command the user asked for. */
export const warnAboutOldSkill = Effect.fn("warnAboutOldSkill")(function* () {
  if (yield* hasOutdatedSkill(skill).pipe(Effect.catch(() => Effect.succeed(false)))) {
    yield* progress('The installed agent skill is out of date. Run "keepstuff skill install".');
  }
});
