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
  forgetAnswer,
  hasAnswered,
  hasInstructions,
  INSTRUCTIONS,
  type InstructionFile,
  planInstructions,
  saveAnswer,
  type Use,
  writeInstructions,
} from "../instructions.ts";
import { inLine, printResult, progress } from "../output.ts";
import { findSkills, hasOutdatedSkill, installSkills, removeSkills } from "../skill.ts";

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
  // The skill is installed, so a file that nobody can read is no reason to fail.
  const files = yield* findInstructionFiles().pipe(Effect.catch(() => Effect.succeed([])));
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
  const result =
    use === undefined ? yield* ask(files) : yield* apply(yield* planInstructions(files, use), use);
  yield* printChanges(json, result);
});

/** Undoes both of the above. The pages and the login stay. */
export const uninstallSkillCommand = Effect.fn("skill uninstall")(function* (options: {
  yes: boolean;
  json: boolean;
}) {
  const { yes, json } = options;
  if (!yes && (json || !canAsk())) {
    return yield* invalidInput("Agree with --yes, because nobody can be asked here");
  }
  const skills = yield* findSkills(skill);
  const planned = (yield* planInstructions(yield* findInstructionFiles(), "never")).filter(
    ({ change }) => change === "removed",
  );
  const removable = skills.filter(({ isLink }) => !isLink);
  const links = skills
    .filter(({ isLink }) => isLink)
    .map(({ path }) => `This is a link that you made, so it stays: ${shorten(path)}`);
  const isNothing = removable.length + planned.length === 0;

  if (!yes && !isNothing) {
    const parts = [
      ...removable.map(({ path }) => `  The skill in ${shorten(path)}`),
      ...planned.map((file) => `  The text about KeepStuff in ${label(file)}`),
    ];
    yield* show(`\nThis would be removed:\n\n${[...parts, ...links].join("\n")}\n`);
    const isSure = yield* Prompt.run(Prompt.Confirm({ message: "Remove it?", initial: true })).pipe(
      Effect.catchTag("QuitError", () => Effect.succeed(false)),
    );
    if (!isSure) return yield* printChanges(false, null);
  }

  // This one can still fail without having changed anything, so it goes first.
  const files = yield* writeInstructions(planned);
  const removed = yield* removeSkills(skills);
  yield* forgetAnswer();
  const lines = [
    ...removed.map((path) => `Removed ${shorten(path)}`),
    ...files.map((file) => `${DONE.removed} ${label(file)}`),
    ...(isNothing ? ["Nothing to remove."] : []),
    ...links,
    'Your pages and your login stay. To remove the CLI too, run "npm uninstall --global keepstuff".',
  ];
  yield* printResult(json, { ok: true, skills: removed, files }, lines.join("\n"));
});

/** Never fails, because an unreadable skill must not stop the command the user asked for. */
export const warnAboutOldSkill = Effect.fn("warnAboutOldSkill")(function* () {
  if (yield* hasOutdatedSkill(skill).pipe(Effect.catch(() => Effect.succeed(false)))) {
    yield* progress('The installed agent skill is out of date. Run "keepstuff skill install".');
  }
});

// ── Asking ───────────────────────────────────────────────────────────────────────────────────

/** What agents set for the commands they run. Some of them give a command a terminal. */
const AGENTS = ["AI_AGENT", "CLAUDECODE", "CODEX_THREAD_ID", "CURSOR_AGENT", "GEMINI_CLI"];

/** An agent or a script might wait for an answer forever, and must not give it either. */
const canAsk = () =>
  process.stdin.isTTY &&
  process.stdout.isTTY &&
  !["CI", ...AGENTS].some((name) => process.env[name]);

/** Shows everything that would change before anything does. Null if nobody agreed. */
const ask = Effect.fn("ask")(
  function* (files: readonly InstructionFile[]) {
    const isInUse = files.some((file) => hasInstructions(file.text));
    const suggested = yield* planInstructions(files, "always");
    yield* show(`
Agents use KeepStuff when you name it. It can also be what they use by default,
in place of artifacts or Sites. For that, it needs a text in the instructions that
they read in every project.

${describe(suggested, "always")}
`);
    const answer = yield* Prompt.run(
      Prompt.Select({
        message: "Use KeepStuff every time you ask for a page or a link?",
        choices: [
          { title: "Yes, change these files", value: "yes" },
          { title: "Let me choose", value: "choose" },
          // Whoever only presses Enter has not agreed to anything.
          isInUse
            ? { title: "Leave everything as it is", value: "leave", selected: true }
            : { title: "No, change nothing", value: "never", selected: true },
          ...(isInUse ? [{ title: "No, remove the text", value: "never" }] : []),
        ],
      }),
    );
    if (answer === "leave") return null;
    if (answer === "yes") return yield* apply(suggested, "always");
    if (answer === "never") return yield* apply(yield* planInstructions(files, "never"), "never");

    const use = yield* Prompt.run(
      Prompt.Select<"always" | "sharing">({
        message: "When?",
        choices: [
          { title: "Every time I ask for a page or a link", value: "always" },
          { title: "Only for what somebody else should open", value: "sharing" },
        ],
      }),
    );
    const possible = files.filter((file) => !file.isCovered);
    const chosen =
      possible.length === 1
        ? possible
        : yield* Prompt.run(
            Prompt.MultiSelect({
              message: "Which files? Space selects, Enter continues",
              choices: possible.map((file) => ({
                title: label(file),
                value: file,
                selected: !isInUse || hasInstructions(file.text),
              })),
              min: 1,
            }),
          );
    const planned = yield* planInstructions(files, use, chosen);
    yield* show(`\n${describe(planned, use)}\n`);
    const isSure = yield* Prompt.run(
      Prompt.Confirm({ message: "Change these files?", initial: false }),
    );
    return isSure ? yield* apply(planned, use) : null;
  },
  Effect.catchTag("QuitError", () => Effect.succeed(null)),
);

/** Where the questions are, so that nobody sees one without what it is about. */
const show = (text: string) => printResult(false, null, text);

const apply = Effect.fn("apply")(function* (planned: Planned, use: Use) {
  const files = yield* writeInstructions(planned);
  yield* saveAnswer(use);
  return { use, files };
});
type Planned = Parameters<typeof writeInstructions>[0];

const PLANS = {
  added: "Add to",
  updated: "Replace in",
  removed: "Remove from",
  unchanged: "Leave",
};

const describe = (planned: Planned, use: "always" | "sharing") =>
  `${planned
    .map((file) => {
      const isNew = file.change === "added" && file.before === null;
      return `  ${PLANS[file.change]} ${label(file)}${isNew ? " (a new file)" : ""}`;
    })
    .join("\n")}

The text:

${wrap(INSTRUCTIONS[use])}`;

const label = ({ path, agents }: Pick<InstructionFile, "path" | "agents">) =>
  `${shorten(path)} for ${agents.join(" and ")}`;
const shorten = (path: string) =>
  inLine(path.startsWith(`${homedir()}/`) ? path.replace(homedir(), "~") : path);
const wrap = (text: string) =>
  text.replace(/(.{1,76})(?: |$)/g, (_, line: string) => `  ${line}\n`).trimEnd();

const DONE = {
  added: "Added to",
  updated: "Updated in",
  removed: "Removed from",
};

const printChanges = Effect.fn("printChanges")(function* (
  json: boolean,
  result: { use: Use; files: Change[] } | null,
) {
  if (result === null) return yield* progress("\nNothing was changed.");
  const lines = result.files.flatMap((file) =>
    file.change === "unchanged" ? [] : `${DONE[file.change]} ${label(file)}`,
  );
  const text = lines.length
    ? [...lines, "New conversations follow this."].join("\n")
    : "Nothing was changed.";
  yield* printResult(
    json,
    { ok: true, ...result },
    `${text} To decide again, run "keepstuff skill default".`,
  );
});
