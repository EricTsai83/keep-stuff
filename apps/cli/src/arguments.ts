import type * as Command from "effect/cli/Command";
import * as CommandSpec from "effect/cli/CommandSpec";
import * as Option from "effect/Option";

const LONG_FLAG = /^--([^=]+)(?:=(.*))?$/s;

/**
 * Attaches each value to its flag, as in `--title=<text>`. Left alone, Effect looks at the argument
 * behind a flag to decide whether it is the value: a title could not begin with a dash, and in
 * `history --json 0` the page would be taken for the value of `--json`. Here the flag decides.
 */
export function attachValues(root: Command.Command.Any, args: readonly string[]): string[] {
  const attached: string[] = [];
  const rest = [...args];
  let path: readonly string[] = [root.name];
  let flags = flagsOf(root, path) ?? [];
  let hasHelp = false;
  for (let argument = rest.shift(); argument !== undefined; argument = rest.shift()) {
    if (argument === "--") return [...attached, argument, ...rest];
    if (argument === "--help" || argument === "-h") {
      // Effect refuses to be asked twice.
      if (!hasHelp) attached.push(argument);
      hasHelp = true;
      continue;
    }
    const [, given = "", inline] = LONG_FLAG.exec(argument) ?? [];
    const flag = flags.find(({ name, negation }) => given === name || given === negation);
    if (flag && (given === flag.name || inline === undefined)) {
      const isToggle = flag.type._tag === "Boolean";
      const value = inline ?? (isToggle ? String(given === flag.name) : rest.shift());
      attached.push(value === undefined ? argument : `--${flag.name}=${value}`);
      continue;
    }
    attached.push(argument);
    const subcommand = flagsOf(root, [...path, argument]);
    if (subcommand) {
      path = [...path, argument];
      flags = subcommand;
    }
  }
  return attached;
}

/** What comes behind `--` are no flags, whatever they look like. */
export const beforeDashes = (args: readonly string[]) =>
  args.includes("--") ? args.slice(0, args.indexOf("--")) : args;

/**
 * `keepstuff help publish` asks for the same as `keepstuff publish --help`. So does `skill help`.
 * Only the names of commands count. Whatever else was given must never lead to running one of them.
 * Null if the arguments do not ask for help in this way.
 */
export function readHelpRequest(
  root: Command.Command.Any,
  args: readonly string[],
): string[] | null {
  const at = args[0] === "skill" ? 1 : 0;
  if (args[at] !== "help") return null;
  const path = args.slice(0, at);
  for (const name of args.slice(at + 1)) {
    if (!flagsOf(root, [root.name, ...path, name])) break;
    path.push(name);
  }
  return [...path, "--help"];
}

const flagsOf = (root: Command.Command.Any, path: readonly string[]) =>
  CommandSpec.resolve(root, path, { builtIns: [] }).pipe(
    Option.map((spec) => spec.flags),
    Option.getOrUndefined,
  );
