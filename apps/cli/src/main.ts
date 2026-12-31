#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { VISIBILITIES } from "@keepstuff/core";
import * as Cause from "effect/Cause";
import * as Argument from "effect/cli/Argument";
import * as CliConfig from "effect/cli/CliConfig";
import { ShowHelp } from "effect/cli/CliError";
import * as CliOutput from "effect/cli/CliOutput";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";
import manifest from "../package.json" with { type: "json" };
import { ApiClient } from "./api-client.ts";
import { attachValues, beforeDashes, readHelpRequest } from "./arguments.ts";
import { exportCommand, importCommand } from "./commands/backup.ts";
import { loginCommand, manageCommand } from "./commands/connection.ts";
import {
  getCommand,
  historyCommand,
  listCommand,
  publishCommand,
  saveCommand,
  shareCommand,
} from "./commands/library.ts";
import { previewCommand, validateCommand } from "./commands/local.ts";
import {
  defaultUseCommand,
  installSkillCommand,
  uninstallSkillCommand,
  warnAboutOldSkill,
} from "./commands/skill.ts";
import { USES } from "./instructions.ts";
import { printError, printHelp, printResult } from "./output.ts";

// ── Flags ────────────────────────────────────────────────────────────────────────────────────

/**
 * If a flag is repeated, the last one counts, so that a script can add to what it was given. The
 * ones before it have to make sense all the same.
 */
const last = <A>(flag: Flag.Flag<A>) =>
  flag.pipe(
    Flag.atLeast(1),
    Flag.map((values) => values.at(-1) as A),
  );
const optional = <A>(flag: Flag.Flag<A>) =>
  Flag.optional(flag).pipe(Flag.map(Option.getOrUndefined));
const anyText = (name: string, metavar: string, description = "") =>
  Flag.String(name).pipe(Flag.withMetavar(`<${metavar}>`), Flag.withDescription(description));
const text = (...input: Parameters<typeof anyText>) => last(anyText(...input));
const toggle = (name: string, description: string, value = false) =>
  last(Flag.Boolean(name).pipe(Flag.withDescription(description))).pipe(Flag.withDefault(value));
const wholeNumber = (name: string, description: string) =>
  last(
    anyText(name, "number", description).pipe(
      Flag.filterMap(
        (value) => (/^\d+$/.test(value) ? Option.some(Number(value)) : Option.none()),
        () => "Expected a whole number",
      ),
    ),
  );

const json = toggle("json", "print JSON");
const upload = {
  json,
  id: optional(text("id", "id", "the page to change. Leave it out to make a new page")),
  title: optional(
    text("title", "text", "defaults to the current title, then to the page's <title>"),
  ),
  summary: optional(text("summary", "text")),
  tag: anyText("tag", "tag", "repeat for several tags").pipe(
    Flag.atLeast(0),
    Flag.map((tags) => (tags.length > 0 ? tags : undefined)),
  ),
  source: optional(text("source", "folder", "editable source, stored privately with this version")),
};
const id = Argument.String("id");
const page = Argument.String("page");

// ── Commands ─────────────────────────────────────────────────────────────────────────────────

/** For commands that talk to the server. The others work without being connected to one. */
const connected = Effect.provide(ApiClient.layer);
const reminding = <A, E, R>(command: Effect.Effect<A, E, R>) =>
  Effect.andThen(warnAboutOldSkill(), command);

const validate = Command.make(
  "validate",
  { page, json, source: optional(text("source", "folder")) },
  ({ page, ...options }) => reminding(validateCommand(page, options)),
).pipe(Command.withDescription("check a page without uploading it"));

const preview = Command.make(
  "preview",
  {
    page,
    port: wholeNumber("port", "defaults to a free port").pipe(Flag.withDefault(0)),
    open: toggle("open", "open the browser. With --no-open, only print the URL", true),
  },
  ({ page, ...options }) => reminding(previewCommand(page, options)),
).pipe(
  Command.withDescription("open a page locally with the restrictions it will have once published"),
);

const save = Command.make(
  "save",
  {
    page,
    ...upload,
    expectedRevision: optional(
      wholeNumber("expected-revision", "the draft revision this replaces. Needs --id"),
    ),
  },
  ({ page, ...options }) => reminding(connected(saveCommand(page, options))),
).pipe(Command.withDescription("save a private draft without publishing a version"));

const publish = Command.make(
  "publish",
  {
    page: Argument.optional(page),
    ...upload,
    expectedVersion: optional(
      wholeNumber("expected-version", "the latest version this replaces. Needs --id"),
    ),
    draft: toggle("draft", "publish the saved draft. Needs --id"),
  },
  ({ page, ...options }) =>
    reminding(connected(publishCommand(Option.getOrUndefined(page), options))),
).pipe(Command.withDescription("add a version. New pages stay private until they are shared"));

const share = Command.make(
  "share",
  {
    id,
    json,
    to: last(Flag.Literals("to", VISIBILITIES).pipe(Flag.withDescription("who can see it"))),
    expectedVersion: optional(wholeNumber("expected-version", "the latest version you reviewed")),
  },
  ({ id, ...options }) => reminding(connected(shareCommand(id, options))),
).pipe(Command.withDescription("change who can see a page"));

const list = Command.make(
  "list",
  {
    json,
    query: optional(text("query", "text")),
    // The server knows how many it allows, so it judges anything that is not a number as well.
    limit: optional(
      text("limit", "number").pipe(Flag.map((limit) => (limit ? Number(limit) : undefined))),
    ),
    cursor: optional(text("cursor", "cursor")),
  },
  (options) => reminding(connected(listCommand(options))),
).pipe(Command.withDescription("find pages"));

const get = Command.make(
  "get",
  {
    id,
    json,
    out: text("out", "folder", "must be empty"),
    version: optional(wholeNumber("version", "defaults to the latest")),
    draft: toggle("draft", "download the draft"),
    source: toggle("source", "download the editable source instead of the page"),
  },
  ({ id, ...options }) => reminding(connected(getCommand(id, options))),
).pipe(Command.withDescription("download a page to edit it"));

const history = Command.make("history", { id, json }, ({ id, ...options }) =>
  reminding(connected(historyCommand(id, options))),
).pipe(Command.withDescription("list the versions of a page with their times"));

const exportAll = Command.make(
  "export",
  {
    json,
    out: text("out", "folder"),
    verify: toggle(
      "verify",
      "also read every file that is already there, and replace damaged ones",
    ),
  },
  (options) => reminding(connected(exportCommand(options))),
).pipe(
  Command.withDescription("back up everything as plain files. Repeat runs only add what is new"),
);

const importAll = Command.make(
  "import",
  { backup: Argument.String("backup"), json },
  ({ backup, ...options }) => reminding(connected(importCommand(backup, options))),
).pipe(
  Command.withDescription(
    "restore in maintenance mode. All imported items become private and lose their share links",
  ),
);

const login = Command.make(
  "login",
  { json, url: text("url", "url", "address of the management UI") },
  (options) => reminding(loginCommand(options)),
).pipe(Command.withDescription("connect to your KeepStuff"));

const manage = Command.make("manage", { json }, (options) =>
  reminding(manageCommand(options)),
).pipe(Command.withDescription("open the management UI"));

const installSkill = Command.make(
  "install",
  {
    json,
    dir: optional(
      text(
        "dir",
        "folder",
        "only this skills folder, for another agent. Remembered for later updates",
      ),
    ),
  },
  installSkillCommand,
).pipe(Command.withDescription("install or update the skill for Claude Code and Codex"));

const defaultUse = Command.make(
  "default",
  {
    json,
    use: optional(
      last(
        Flag.Literals("use", USES).pipe(
          Flag.withDescription(
            "always, sharing (only for what others should open) or never. Leave it out to be asked",
          ),
        ),
      ),
    ),
  },
  defaultUseCommand,
).pipe(
  Command.withDescription(
    "choose whether agents use KeepStuff without being told to. Changes CLAUDE.md and AGENTS.md",
  ),
);

const uninstallSkill = Command.make(
  "uninstall",
  {
    json,
    yes: toggle("yes", "remove it without asking"),
  },
  uninstallSkillCommand,
).pipe(
  Command.withDescription(
    "remove the skill, and what this CLI added to CLAUDE.md and AGENTS.md. Pages stay",
  ),
);

const skill = Command.make("skill").pipe(
  Command.withDescription("teach AI agents to use this CLI"),
  Command.withSubcommands([installSkill, defaultUse, uninstallSkill]),
);

const keepstuff = Command.make(
  "keepstuff",
  // Not a global flag, because `get` has a `--version` of its own, and any other command must not
  // pass for one that worked if it is given one.
  {
    version: last(
      Flag.Boolean("version").pipe(
        Flag.withDescription("print the version of this CLI"),
        Flag.withAlias("V"),
      ),
    ).pipe(Flag.withDefault(false)),
  },
  ({ version }): Effect.Effect<void, ShowHelp> =>
    version
      ? printResult(false, null, manifest.version)
      : Effect.fail(new ShowHelp({ commandPath: ["keepstuff"], errors: [] })),
).pipe(
  Command.withDescription("Keep, publish and share AI-made web pages"),
  Command.withSubcommands([
    skill,
    validate,
    preview,
    save,
    publish,
    share,
    list,
    get,
    history,
    exportAll,
    importAll,
    login,
    manage,
  ]),
);

// ── Running ──────────────────────────────────────────────────────────────────────────────────

/** Help that was not asked for is about a mistake, so it must not pass for a result. */
const presenter = CliOutput.Presenter.of({
  present: (event) => {
    if (event._tag === "Version") return printResult(false, null, event.version);
    const { formatHelpDoc, formatErrors } = CliOutput.defaultFormatter();
    const help = formatHelpDoc(event.helpDoc);
    if (event._tag === "InvalidInvocation") {
      return printHelp(false, `${formatErrors(event.errors)}\n\n${help}`);
    }
    return printHelp(event.reason === "Requested", help);
  },
});

/** Asks the arguments themselves, because the mistake may be in another one of them. */
const wantsJson = () => {
  const flag = beforeDashes(attached).findLast((argument) => /^--json(?:=|$)/.test(argument)) ?? "";
  return /^--json(?:=(?:true|1|y|yes|on))?$/.test(flag);
};

const fail = Effect.fnUntraced(function* (cause: Cause.Cause<unknown>) {
  if (Cause.hasInterruptsOnly(cause)) return yield* Effect.interrupt;
  const error = Cause.squash(cause);
  if (!(error instanceof ShowHelp)) yield* printError(wantsJson(), error);
  // Ending by itself, instead of with `process.exit`, lets a piped result get through completely.
  process.exitCode = 1;
});

/**
 * Ends the way it would have without any cleaning up, so that a caller can tell the signals apart.
 * Effect has removed its own listeners by now, and `once` those here.
 */
let received: NodeJS.Signals | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    received = signal;
  });
}
const teardown: Runtime.Teardown = (exit, onExit) =>
  received ? void process.kill(process.pid, received) : Runtime.defaultTeardown(exit, onExit);

const given = process.argv.slice(2);
const attached = readHelpRequest(keepstuff, given) ?? attachValues(keepstuff, given);

Command.runWith(keepstuff, { version: manifest.version })(attached).pipe(
  Effect.catchCause(fail),
  Effect.provide(
    Layer.mergeAll(
      NodeServices.layer,
      CliConfig.layer({ builtIns: [GlobalFlag.Help] }),
      CliOutput.layerPresenter(presenter),
    ),
  ),
  NodeRuntime.runMain({ teardown }),
);
