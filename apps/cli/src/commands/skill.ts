import { homedir } from "node:os";
import { resolve } from "node:path";
import * as Prompt from "effect/cli/Prompt";
import * as Effect from "effect/Effect";
import skill from "../../../../skills/keepstuff/SKILL.md";
import { checkFolderName } from "../disk.ts";
import { invalidInput } from "../errors.ts";
import {
  type Change,
  findInstructionFiles,
  hasAnswered,
  hasInstructions,
  INSTRUCTIONS,
  type InstructionFile,
  saveAnswer,
  type Use,
  writeInstructions,
} from "../instructions.ts";
import { inLine, printResult, progress } from "../output.ts";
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
  if (options.json || dir !== undefined || (yield* hasAnswered())) return;
  const files = yield* findInstructionFiles();
  if (files.length === 0 || files.some((file) => hasInstructions(file.text))) return;
  if (canAsk()) return yield* printChanges(false, yield* ask(files));
  yield* progress(
    '\nAgents use KeepStuff when you name it. To make it their default, run "keepstuff skill default" in a terminal.',
  );
});

/** Decides when agents use KeepStuff although nobody names it. Without `use`, asks. */
export const defaultUseCommand = Effect.fn("skill default")(function* (options: {
  use?: Use | undefined;
  json: boolean;
}) {
  const { use, json } = options;
  if (use === undefined && (json || !canAsk())) {
    return yield* invalidInput("Say when with --use, because nobody can be asked here");
  }
  const files = yield* findInstructionFiles();
  if (files.length === 0) return yield* invalidInput("Found neither Claude Code nor Codex");
  yield* printChanges(json, use === undefined ? yield* ask(files) : yield* apply(files, use));
});

/** Never fails, because an unreadable skill must not stop the command the user asked for. */
export const warnAboutOldSkill = Effect.fn("warnAboutOldSkill")(function* () {
  if (yield* hasOutdatedSkill(skill).pipe(Effect.catch(() => Effect.succeed(false)))) {
    yield* progress('The installed agent skill is out of date. Run "keepstuff skill install".');
  }
});

// ── Asking ───────────────────────────────────────────────────────────────────────────────────

/** An agent or a script would wait for an answer forever. */
const canAsk = () => process.stdin.isTTY && process.stdout.isTTY && !process.env.CI;

/** Shows everything that would change before anything does. Null if nobody answered. */
const ask = Effect.fn("ask")(
  function* (files: readonly InstructionFile[]) {
    yield* progress(`
Agents use KeepStuff when you name it. It can also be what they use by default,
in place of artifacts or Sites.

${describe(files, "always")}
`);
    const answer = yield* Prompt.run(
      Prompt.Select({
        message: "Use KeepStuff every time you ask for a page or a link?",
        choices: [
          { title: "Yes", value: "yes" },
          { title: "Let me choose", value: "choose" },
          {
            title: files.some((file) => hasInstructions(file.text)) ? "No, remove it" : "No",
            value: "no",
          },
        ],
      }),
    );
    if (answer !== "choose") return yield* apply(files, answer === "yes" ? "always" : "never");

    const use = yield* Prompt.run(
      Prompt.Select<"always" | "sharing">({
        message: "When?",
        choices: [
          { title: "Every time I ask for a page or a link", value: "always" },
          { title: "Only for what somebody else should open", value: "sharing" },
        ],
      }),
    );
    const chosen = yield* Prompt.run(
      Prompt.MultiSelect({
        message: "Which files? Space selects, Enter continues",
        choices: files.map((file) => ({ title: label(file), value: file, selected: true })),
        min: 1,
      }),
    );
    yield* progress(`\n${describe(chosen, use)}\n`);
    const isSure = yield* Prompt.run(Prompt.Confirm({ message: "Add this?", initial: true }));
    return isSure ? yield* apply(files, use, chosen) : null;
  },
  Effect.catchTag("QuitError", () => Effect.succeed(null)),
);

/** What was not chosen loses the text, if it had any. */
const apply = Effect.fn("apply")(function* (
  files: readonly InstructionFile[],
  use: Use,
  chosen = files,
) {
  const changes = yield* writeInstructions(
    files.map((file) => ({ ...file, use: chosen.includes(file) ? use : "never" })),
  );
  yield* saveAnswer(use);
  return { use, files: changes };
});

const describe = (files: readonly InstructionFile[], use: "always" | "sharing") =>
  `This text would be in
${files.map((file) => `  ${label(file)}${file.text === null ? ", a new file" : ""}`).join("\n")}

${wrap(INSTRUCTIONS[use])}`;

const label = ({ path, agents }: Pick<InstructionFile, "path" | "agents">) =>
  `${shorten(path)} for ${agents.join(" and ")}`;
const shorten = (path: string) =>
  inLine(path.startsWith(`${homedir()}/`) ? path.replace(homedir(), "~") : path);
const wrap = (text: string) =>
  text.replace(/(.{1,76})(?: |$)/g, (_, line: string) => `  ${line}\n`).trimEnd();

const CHANGES = {
  added: "Added to",
  updated: "Updated in",
  removed: "Removed from",
  unchanged: "Nothing to change in",
};

const printChanges = Effect.fn("printChanges")(function* (
  json: boolean,
  result: { use: Use; files: Change[] } | null,
) {
  if (result === null) return yield* progress("\nNothing was changed.");
  const lines = result.files.map((file) => `${CHANGES[file.change]} ${label(file)}`);
  const next = 'New conversations follow this. Change it with "keepstuff skill default".';
  yield* printResult(json, { ok: true, ...result }, [...lines, next].join("\n"));
});
