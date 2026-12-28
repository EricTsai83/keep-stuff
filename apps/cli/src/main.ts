#!/usr/bin/env node
import { VISIBILITIES } from "@keepstuff/core";
import { Command, InvalidArgumentError, Option } from "commander";
import manifest from "../package.json" with { type: "json" };
import { ApiClient } from "./api-client.ts";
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
import { installSkillCommand, warnAboutOldSkill } from "./commands/skill.ts";
import { loadConnection } from "./credentials.ts";
import { printError } from "./output.ts";

function count(value: string): number {
  if (!/^\d+$/.test(value)) throw new InvalidArgumentError("Expected a whole number.");
  return Number(value);
}
const collect = (value: string, previous: string[] = []) => [...previous, value];
const api = async () => new ApiClient(await loadConnection());

const program = new Command("keepstuff")
  .description("Keep, publish and share AI-made web pages")
  .version(manifest.version)
  .enablePositionalOptions() // Keeps `get --version <number>` apart from `keepstuff --version`.
  .showHelpAfterError()
  .hook("preAction", async (_program, action) => {
    if (action.parent !== skill) await warnAboutOldSkill();
  });
const skill = program.command("skill").description("teach AI agents to use this CLI");

/** Adds a command. `--json` makes both its result and its errors machine-readable. */
const command = (usage: string, description: string, parent = program) =>
  parent.command(usage).description(description).option("--json", "print JSON", false);

const upload = (target: Command) =>
  target
    .option("--id <id>", "the page to change. Leave it out to make a new page")
    .option("--title <text>", "defaults to the current title, then to the page's <title>")
    .option("--summary <text>")
    .option("--tag <tag>", "repeat for several tags", collect)
    .option("--source <folder>", "editable source, stored privately with this version");

command("validate <page>", "check a page without uploading it")
  .option("--source <folder>")
  .action(validateCommand);

program
  .command("preview <page>")
  .description("open a page locally with the restrictions it will have once published")
  .option("--port <number>", "defaults to a free port", count, 0)
  .option("--no-open", "only print the URL")
  .action(previewCommand);

upload(command("save <page>", "save a private draft without publishing a version"))
  .option("--expected-revision <number>", "the draft revision this replaces. Needs --id", count)
  .action(async (page, options) => saveCommand(await api(), page, options));

upload(command("publish [page]", "add a version. New pages stay private until they are shared"))
  .option("--expected-version <number>", "the latest version this replaces. Needs --id", count)
  .option("--draft", "publish the saved draft. Needs --id")
  .action(async (page, options) => publishCommand(await api(), page, options));

command("share <id>", "change who can see a page")
  .addOption(new Option("--to <visibility>").choices(VISIBILITIES).makeOptionMandatory())
  .option("--expected-version <number>", "the latest version you reviewed", count)
  .action(async (id, options) => shareCommand(await api(), id, options));

command("list", "find pages")
  .option("--query <text>")
  .option("--limit <number>")
  .option("--cursor <cursor>")
  .action(async (options) => listCommand(await api(), options));

command("get <id>", "download a page to edit it")
  .requiredOption("--out <folder>", "must be empty")
  .option("--version <number>", "defaults to the latest", count)
  .option("--draft", "download the draft")
  .option("--source", "download the editable source instead of the page")
  .action(async (id, options) => getCommand(await api(), id, options));

command("history <id>", "list the versions of a page with their times").action(
  async (id, options) => historyCommand(await api(), id, options),
);

command("export", "back up everything as plain files. Repeat runs only add what is new")
  .requiredOption("--out <folder>")
  .option("--verify", "also read every file that is already there, and replace damaged ones")
  .action(async (options) => exportCommand(await api(), options));

command("import <backup>", "restore a backup into an installation in maintenance mode").action(
  async (backup, options) => importCommand(await api(), backup, options),
);

command("login", "connect to your KeepStuff")
  .requiredOption("--url <url>", "address of the management UI")
  .action(loginCommand);

command("manage", "open the management UI").action(manageCommand);

command("install", "install or update the skill for Claude Code and Codex", skill)
  .option(
    "--dir <folder>",
    "only this skills folder, for another agent. Remembered for later updates",
  )
  .action(installSkillCommand);

try {
  await program.parseAsync();
} catch (error) {
  printError(process.argv.includes("--json"), error);
  process.exitCode = 1;
}
