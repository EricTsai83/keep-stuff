// Fails if a pull request changes what users of the CLI get, but has no changeset to release it.
//
//   node scripts/check-changeset.ts origin/main
//
// Compares the finished packages, because much of the CLI comes from outside `apps/cli`: the shared
// rules in `packages/core` and the skill. What only the website uses does not count.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const target = process.argv[2] ?? "origin/main";
const base = read("git", ["merge-base", target, "HEAD"]);

if (hasNewChangeset()) console.log("Has a changeset");
else if (isPackageChanged()) {
  console.error(`
This changes the CLI, so it needs a changeset. Otherwise nobody gets the change from npm.
Run "pnpm changeset" and commit the file it creates.
If users would not notice the change, run "pnpm changeset --empty" instead.`);
  process.exitCode = 1;
} else console.log("The CLI stays the same, so no changeset is needed");

function hasNewChangeset(): boolean {
  const added = ["diff", "--name-only", "--diff-filter=A", base, "HEAD", "--", ".changeset/*.md"];
  return read("git", added) !== "";
}

function isPackageChanged(): boolean {
  const folder = mkdtempSync(join(tmpdir(), "keepstuff-changeset-"));
  try {
    const old = join(folder, "checkout");
    mkdirSync(old);
    run("git", ["archive", "--output", join(folder, "base.tar"), base], root);
    run("tar", ["-xf", join(folder, "base.tar")], old);
    run("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], old);
    unpack(old, join(folder, "before"));
    unpack(root, join(folder, "after"));
    const compare = ["diff", "--no-index", "--stat", "before", "after"];
    const { status } = spawnSync("git", compare, { cwd: folder, stdio: "inherit" });
    if (status !== 0 && status !== 1) throw new Error("Could not compare the packages");
    return status === 1;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Unpacks what a release of this checkout would contain. */
function unpack(checkout: string, into: string): void {
  mkdirSync(into);
  run("pnpm", ["--filter", "keepstuff", "pack", "--pack-destination", into], checkout);
  const archive = readdirSync(into).find((file) => file.endsWith(".tgz"));
  if (!archive) throw new Error("The package was not created");
  run("tar", ["-xzf", archive], into);
  rmSync(join(into, archive));
}

function read(command: string, args: string[]): string {
  return execFileSync(command, args, { cwd: root, encoding: "utf8" }).trim();
}

function run(command: string, args: string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
}
