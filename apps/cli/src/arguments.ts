import type * as Command from "effect/cli/Command";
import * as CommandSpec from "effect/cli/CommandSpec";
import * as Option from "effect/Option";

const LONG_FLAG = /^--([^=]+)(?:=(.*))?$/s;

/**
 * Attaches each value to its flag, as in `--title=<text>`. Left alone, Effect looks at the argument
 * behind a flag to decide whether it is the value: a title could not begin with a dash, and in
 * `history --json 0` the page would be taken for the value of `--json`. Here the flag decides. Of a
 * flag that takes one value, the last one counts, so that a script can add to what it was given.
 */
export function attachValues(root: Command.Command.Any, args: readonly string[]): string[] {
  let attached: string[] = [];
  const rest = [...args];
  let path: readonly string[] = [root.name];
  let flags = flagsOf(root, path) ?? [];
  for (let argument = rest.shift(); argument !== undefined; argument = rest.shift()) {
    if (argument === "--") return [...attached, argument, ...rest];
    const [, given = "", inline] = LONG_FLAG.exec(argument) ?? [];
    const flag = flags.find(({ name, negation }) => given === name || given === negation);
    if (flag && (given === flag.name || inline === undefined)) {
      const isToggle = flag.type._tag === "Boolean";
      const value = inline ?? (isToggle ? String(given === flag.name) : rest.shift());
      const prefix = `--${flag.name}=`;
      if (!flag.variadic) attached = attached.filter((earlier) => !earlier.startsWith(prefix));
      attached.push(value === undefined ? argument : prefix + value);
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

const flagsOf = (root: Command.Command.Any, path: readonly string[]) =>
  CommandSpec.resolve(root, path, { builtIns: [] }).pipe(
    Option.map((spec) => spec.flags),
    Option.getOrUndefined,
  );
