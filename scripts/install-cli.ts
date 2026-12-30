// Installs the CLI of this checkout as `keepstuff`, together with its skill.
//
//   pnpm cli:install
//
// It installs a package, just like the released one, so each replaces the other. To go back to the
// released CLI, install `keepstuff@latest`.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const folder = mkdtempSync(join(tmpdir(), "keepstuff-cli-"));

try {
  const version = install();
  const problem = findPathProblem(version);
  if (problem) {
    console.error(`Installed keepstuff ${version}, but ${problem}`);
    process.exitCode = 1;
  } else {
    execFileSync("keepstuff", ["skill", "install"], { cwd: folder, stdio: "inherit" });
    console.log(`Installed keepstuff ${version}`);
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}

/** Takes what a release would contain, and names it after the commit instead of a release. */
function install(): string {
  run("pnpm", ["--filter", "keepstuff", "pack", "--pack-destination", folder], root);
  run("tar", ["-xzf", findArchive()], folder);
  rmSync(join(folder, findArchive()));

  const contents = join(folder, "package");
  const manifestFile = join(contents, "package.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  manifest.version = `0.0.0-dev-${describeCommit()}`;
  writeFileSync(manifestFile, JSON.stringify(manifest));
  run("npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", folder], contents);

  const archive = join(folder, findArchive());
  // Vite+ keeps what npm itself installs off the PATH. It has to install a command to offer it.
  if (isRunByVitePlus()) run("vp", ["install", "--global", archive], folder);
  else run("npm", ["install", "--global", archive], folder);
  return manifest.version;
}

/** An older installation that comes first on the PATH would hide the new one without a word. */
function findPathProblem(version: string): string | null {
  const { stdout } = spawnSync("keepstuff", ["--version"], { cwd: folder, encoding: "utf8" });
  if (stdout?.trim() === version) return null;
  const other = (process.env.PATH ?? "")
    .split(delimiter)
    .map((directory) => join(directory, "keepstuff"))
    .find((file) => existsSync(file));
  return other
    ? `${other} comes first on your PATH. Remove it and run this again.`
    : "the folder for global packages is not on your PATH.";
}

function findArchive(): string {
  const archive = readdirSync(folder).find((file) => file.endsWith(".tgz"));
  if (!archive) throw new Error("The package was not created");
  return archive;
}

function describeCommit(): string {
  const options = { cwd: root, encoding: "utf8" } as const;
  return execFileSync("git", ["describe", "--always", "--dirty", "--exclude=*"], options).trim();
}

function isRunByVitePlus(): boolean {
  return existsSync(resolve(process.execPath, "../../../../../bin/vp"));
}

function run(command: string, args: string[], cwd: string): void {
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
}
