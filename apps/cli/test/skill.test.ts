import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findSkills, hasOutdatedSkill, installSkills, removeSkills } from "./promised.ts";

const OLD = "# Old\n";
const NEW = "# New\n";

describe("the agent skill", () => {
  let home: string;
  let claude: string;
  let codex: string;
  let other: string;
  const read = (skills: string) => readFile(join(skills, "keepstuff/SKILL.md"), "utf8");
  const states = async (skill: string, folder?: string) =>
    (await installSkills(skill, folder)).map(({ before }) => before);

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "keepstuff-skill-"));
    vi.stubEnv("HOME", home);
    for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME"]) vi.stubEnv(name, "");
    claude = join(home, ".claude/skills");
    codex = join(home, ".agents/skills");
    other = join(home, "other/skills");
    await mkdir(join(home, ".claude"));
  });
  afterEach(() => vi.unstubAllEnvs());

  it("installs once and updates when the CLI brings another one", async () => {
    expect(await hasOutdatedSkill(OLD)).toBe(false); // Not installed is not out of date.
    expect(await states(OLD)).toEqual(["missing"]);
    expect(await states(OLD)).toEqual(["current"]);

    expect(await hasOutdatedSkill(NEW)).toBe(true);
    expect(await states(NEW)).toEqual(["outdated"]);
    expect(await read(claude)).toBe(NEW);
    expect(await hasOutdatedSkill(NEW)).toBe(false);
  });

  it("installs for the agents on this computer", async () => {
    await installSkills(NEW);
    await expect(access(codex)).rejects.toThrow(); // Codex is not here yet.

    await mkdir(join(home, ".codex"));
    expect(await states(NEW)).toEqual(["current", "missing"]);
    expect(await read(codex)).toBe(NEW);

    vi.stubEnv("CLAUDE_CONFIG_DIR", home);
    await installSkills(NEW);
    expect(await read(join(home, "skills"))).toBe(NEW);
  });

  it("asks for a folder when it finds no agent", async () => {
    await rm(join(home, ".claude"), { recursive: true });
    await expect(installSkills(NEW)).rejects.toThrow("--dir");
  });

  it("remembers the folders of other agents", async () => {
    await installSkills(OLD, other);
    await expect(access(claude)).rejects.toThrow(); // Only the requested folder is touched.
    expect(await hasOutdatedSkill(NEW)).toBe(true);

    expect(await states(NEW)).toEqual(["missing", "outdated"]);
    expect(await read(other)).toBe(NEW);
  });

  it("does not bring back a skill that was removed from a remembered folder", async () => {
    await installSkills(OLD, other);
    await rm(join(other, "keepstuff"), { recursive: true });
    expect(await states(NEW)).toEqual(["missing"]);
    await expect(read(other)).rejects.toThrow("ENOENT");
  });

  it("forgets a folder that it could not have remembered", async () => {
    const config = join(home, ".config/keepstuff");
    await mkdir(config, { recursive: true });
    await writeFile(join(config, "skills.json"), JSON.stringify(["", "skills", other]));
    await installSkills(OLD, other);
    expect(JSON.parse(await readFile(join(config, "skills.json"), "utf8"))).toEqual([other]);
  });

  it("never writes through a link", async () => {
    const source = await mkdtemp(join(tmpdir(), "keepstuff-source-"));
    await writeFile(join(source, "SKILL.md"), OLD);
    await mkdir(claude, { recursive: true });
    await symlink(source, join(claude, "keepstuff"));
    expect(await hasOutdatedSkill(NEW)).toBe(false);
    expect(await states(NEW)).toEqual(["linked"]);
    expect(await readFile(join(source, "SKILL.md"), "utf8")).toBe(OLD);

    await removeSkills(await findSkills(NEW));
    expect(await read(claude)).toBe(OLD);
  });

  it("is not removed through a link that took its place meanwhile", async () => {
    await installSkills(OLD);
    const found = await findSkills(OLD);
    await rename(join(claude, "keepstuff"), join(home, "mine"));
    await symlink(join(home, "mine"), join(claude, "keepstuff"));
    expect(await removeSkills(found)).toEqual([]);
    expect(await readFile(join(home, "mine/SKILL.md"), "utf8")).toBe(OLD);
  });

  it("is removed from everywhere, but nothing else is", async () => {
    await mkdir(join(home, ".codex"));
    await installSkills(OLD);
    await installSkills(OLD, other);
    await writeFile(join(claude, "keepstuff/mine.md"), "Mine");
    await rm(join(home, ".codex"), { recursive: true }); // Its skill is still there.

    const found = await findSkills(NEW);
    expect(found.map(({ path }) => path)).toEqual(
      [claude, codex, other].map((folder) => join(folder, "keepstuff")),
    );
    expect(await removeSkills(found)).toEqual([
      join(claude, "keepstuff/SKILL.md"),
      join(codex, "keepstuff"),
      join(other, "keepstuff"),
    ]);
    expect(await findSkills(NEW)).toEqual([]);
    expect(await readdir(join(claude, "keepstuff"))).toEqual(["mine.md"]);
    expect([await readdir(codex), await readdir(other)]).toEqual([[], []]);
    expect(await states(NEW)).toEqual(["missing"]); // The other folder is forgotten.
  });
});
