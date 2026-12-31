import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INSTRUCTIONS, readImports, replaceBlock, type Use } from "../src/instructions.ts";
import { findInstructionFiles, writeInstructions } from "./promised.ts";

const OWN = "# Mine\n\nBe brief.\n";

describe("the instructions of the agents", () => {
  let home: string;
  let claude: string;
  let codex: string;
  const read = (path: string) => readFile(path, "utf8");
  const use = async (use: Use) => {
    const files = await findInstructionFiles();
    const changes = await writeInstructions(files.map((file) => ({ ...file, use })));
    return changes.map(({ path, agents, change }) => [path, agents.join("+"), change]);
  };

  beforeEach(async () => {
    // By its real name, because the temporary folder of macOS is behind a link.
    home = await realpath(await mkdtemp(join(tmpdir(), "keepstuff-instructions-")));
    vi.stubEnv("HOME", home);
    for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME"]) vi.stubEnv(name, "");
    claude = join(home, ".claude/CLAUDE.md");
    codex = join(home, ".codex/AGENTS.md");
    await mkdir(join(home, ".claude"));
    await mkdir(join(home, ".codex"));
  });
  afterEach(() => vi.unstubAllEnvs());

  it("go into both files, and leave them as they were when they are removed", async () => {
    await writeFile(claude, OWN);
    await writeFile(codex, "One line without an end");
    expect(await use("always")).toEqual([
      [claude, "Claude Code", "added"],
      [codex, "Codex", "added"],
    ]);
    expect(await read(claude)).toContain(`${OWN}\n<!-- keepstuff:start -->\n`);
    expect(await read(codex)).toContain(INSTRUCTIONS.always);

    expect((await use("always")).map(([, , change]) => change)).toEqual(["unchanged", "unchanged"]);
    expect((await use("sharing")).map(([, , change]) => change)).toEqual(["updated", "updated"]);
    expect(await read(claude)).not.toContain(INSTRUCTIONS.always);

    expect((await use("never")).map(([, , change]) => change)).toEqual(["removed", "removed"]);
    expect(await read(claude)).toBe(OWN);
    expect(await read(codex)).toBe("One line without an end\n");
  });

  it("make a new file only if there is something to write", async () => {
    await use("never");
    await expect(read(claude)).rejects.toThrow("ENOENT");
    await use("always");
    expect(await read(claude)).toMatch(/^<!-- keepstuff:start -->\n/);
  });

  it.each([
    ["directly", "@../.codex/AGENTS.md\n"],
    ["from the home folder", "Read @~/.codex/AGENTS.md first.\n"],
    ["through another file", "@more.md\n"],
  ])("are written once if Claude Code imports the file of Codex %s", async (_, text) => {
    await writeFile(claude, text);
    await writeFile(join(home, ".claude/more.md"), "@../.codex/AGENTS.md");
    await writeFile(codex, OWN);
    expect(await use("always")).toEqual([[codex, "Claude Code+Codex", "added"]]);
    expect(await read(claude)).toBe(text);
  });

  it("are written once if the import is of a file that does not exist yet", async () => {
    await writeFile(claude, "@../.codex/AGENTS.md\n");
    expect(await use("always")).toEqual([[codex, "Claude Code+Codex", "added"]]);
  });

  it("are written once behind a link, which stays one", async () => {
    await writeFile(codex, OWN);
    await symlink(codex, claude);
    expect(await use("always")).toEqual([[codex, "Claude Code+Codex", "added"]]);
    expect((await lstat(claude)).isSymbolicLink()).toBe(true);
    expect(await read(claude)).toContain(INSTRUCTIONS.always);
  });

  it("are written once if both are links to the same file", async () => {
    const shared = join(home, "shared.md");
    await writeFile(shared, OWN);
    await symlink(shared, claude);
    await symlink(shared, codex);
    expect(await use("always")).toEqual([[shared, "Claude Code+Codex", "added"]]);
  });

  it("do not count files that import each other twice", async () => {
    await writeFile(claude, "@more.md\n");
    await writeFile(join(home, ".claude/more.md"), "@CLAUDE.md");
    expect((await use("always")).map(([path]) => path)).toEqual([claude, codex]);
  });

  it("go where Codex reads them", async () => {
    const override = join(home, ".codex/AGENTS.override.md");
    await writeFile(override, "\n");
    expect((await use("always"))[1]?.[0]).toBe(codex); // Codex skips an empty one.
    await writeFile(override, OWN);
    expect((await use("always"))[1]).toEqual([override, "Codex", "added"]);
  });

  it("keep who may read the file", async () => {
    await writeFile(claude, OWN);
    await chmod(claude, 0o600);
    await use("always");
    expect((await stat(claude)).mode & 0o777).toBe(0o600);
  });

  it("change nothing at all if one file cannot be changed safely", async () => {
    await writeFile(claude, OWN);
    await writeFile(codex, "<!-- keepstuff:start -->\nHalf of it\n");
    await expect(use("always")).rejects.toThrow("AGENTS.md should have one");
    expect(await read(claude)).toBe(OWN);
  });

  it("do not follow a link to nothing", async () => {
    await symlink(join(home, "gone.md"), claude);
    await expect(use("always")).rejects.toThrow("does not exist");
  });
});

it("only takes for an import what Claude Code imports", () => {
  const text = [
    "@a.md and @docs/b.md, but not me@c.md",
    "@My\\ notes/d.md",
    "`@e.md` and ``x ` @f.md``",
    "```",
    "@g.md",
    "```",
    "<!-- @h.md -->",
    "@i.md",
  ].join("\n");
  expect(readImports(text)).toEqual(["a.md", "docs/b.md,", "My notes/d.md", "i.md"]);
});

it("replaces only its own part", () => {
  const added = replaceBlock("Before\r\n", "Text") ?? "";
  expect(added).toBe(
    "Before\r\n\r\n<!-- keepstuff:start -->\r\nText\r\n<!-- keepstuff:end -->\r\n",
  );
  const more = `${added}\r\nAfter\r\n`;
  expect(replaceBlock(more, "New")).toBe(more.replace("Text", "New"));
  expect(replaceBlock(more, null)).toBe("Before\r\n\r\nAfter\r\n");
  expect(replaceBlock(added + added, "New")).toBeNull();
});
