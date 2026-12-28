import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasOutdatedSkill, installSkills } from "../src/skill.ts";

const OLD = "# Old\n";
const NEW = "# New\n";

describe("the agent skill", () => {
  let claude: string;
  let codex: string;
  const read = (skills: string) => readFile(join(skills, "keepstuff/SKILL.md"), "utf8");
  const states = async (skill: string, folder?: string) =>
    (await installSkills(skill, folder)).map(({ before }) => before);

  beforeEach(async () => {
    const root = await mkdtemp(join(tmpdir(), "keepstuff-skill-"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claude"));
    vi.stubEnv("XDG_CONFIG_HOME", join(root, "config"));
    claude = join(root, "claude/skills");
    codex = join(root, "codex/skills");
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

  it("remembers the folders of other agents", async () => {
    await installSkills(OLD, codex);
    await expect(access(claude)).rejects.toThrow(); // Only the requested folder is touched.
    expect(await hasOutdatedSkill(NEW)).toBe(true);

    expect(await states(NEW)).toEqual(["missing", "outdated"]);
    expect(await read(codex)).toBe(NEW);
    expect(await states(NEW, codex)).toEqual(["current"]);
    expect(await states(NEW)).toEqual(["current", "current"]);
  });

  it("does not bring back a skill that was removed", async () => {
    await installSkills(OLD, codex);
    await rm(join(codex, "keepstuff"), { recursive: true });
    expect(await states(NEW)).toEqual(["missing"]);
    await expect(read(codex)).rejects.toThrow("ENOENT");
  });

  it("never writes through a link", async () => {
    const source = await mkdtemp(join(tmpdir(), "keepstuff-source-"));
    await writeFile(join(source, "SKILL.md"), OLD);
    await mkdir(claude, { recursive: true });
    await symlink(source, join(claude, "keepstuff"));
    expect(await hasOutdatedSkill(NEW)).toBe(false);
    expect(await states(NEW)).toEqual(["linked"]);
    expect(await readFile(join(source, "SKILL.md"), "utf8")).toBe(OLD);
  });
});
