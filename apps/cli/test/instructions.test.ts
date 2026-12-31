import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INSTRUCTIONS, readImports, replaceBlock, type Use } from "../src/instructions.ts";
import {
  findInstructionFiles,
  planInstructions,
  writeInstructions,
  writeInstructionsExcept,
} from "./promised.ts";

const OWN = "# Mine\n\nBe brief.\n";

describe("the instructions of the agents", () => {
  let home: string;
  let claude: string;
  let codex: string;
  const read = (path: string) => readFile(path, "utf8");
  const use = async (use: Use) => {
    const changes = await writeInstructions(
      await planInstructions(await findInstructionFiles(), use),
    );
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

  it("go into the chosen files only, and leave the others", async () => {
    await use("always");
    const files = await findInstructionFiles();
    const plan = await planInstructions(files, "sharing", files.slice(1));
    expect(plan.map(({ change }) => change)).toEqual(["removed", "updated"]);
  });

  it("are not left behind where a later import makes them needless", async () => {
    await use("always");
    await writeFile(claude, `@../.codex/AGENTS.md\n\n${await read(claude)}`);
    expect(await use("always")).toEqual([
      [codex, "Claude Code+Codex", "unchanged"],
      [claude, "Claude Code", "removed"],
    ]);
    expect(await read(claude)).toBe("@../.codex/AGENTS.md\n");
  });

  it("never replace what somebody wrote while the question was open", async () => {
    await writeFile(claude, OWN);
    await writeFile(codex, OWN);
    const plan = await planInstructions(await findInstructionFiles(), "always");
    await writeFile(codex, "Newer\n");
    await expect(writeInstructions(plan)).rejects.toThrow("was changed in the meantime");
    expect([await read(claude), await read(codex)]).toEqual([OWN, "Newer\n"]);
    expect(await readdir(join(home, ".claude"))).toEqual(["CLAUDE.md"]);
  });

  it("change nothing if one folder cannot be written to", async () => {
    await writeFile(claude, OWN);
    await writeFile(codex, OWN);
    await chmod(join(home, ".codex"), 0o500);
    await expect(use("always")).rejects.toThrow();
    await chmod(join(home, ".codex"), 0o700);
    expect(await read(claude)).toBe(OWN);
    expect(await readdir(join(home, ".claude"))).toEqual(["CLAUDE.md"]);
  });

  it("are not removed where the last file with them has lost them by itself", async () => {
    await use("always");
    const files = await findInstructionFiles();
    const plan = await planInstructions(files, "always", files.slice(1));
    await writeFile(codex, "");
    await expect(writeInstructions(plan)).rejects.toThrow("was changed in the meantime");
    expect(await read(claude)).toContain(INSTRUCTIONS.always);
  });

  it("do not replace a link that was put there while the question was open", async () => {
    await writeFile(claude, OWN);
    const plan = await planInstructions(await findInstructionFiles(), "always");
    const elsewhere = join(home, "elsewhere.md");
    await rename(claude, elsewhere);
    await symlink(elsewhere, claude);
    await expect(writeInstructions(plan)).rejects.toThrow("was changed in the meantime");
    expect((await lstat(claude)).isSymbolicLink()).toBe(true);
  });

  it("do not go where a link pointed before the question", async () => {
    const [old, now] = [join(home, "old.md"), join(home, "now.md")];
    for (const path of [old, now]) await writeFile(path, OWN);
    await symlink(old, claude);
    const plan = await planInstructions(await findInstructionFiles(), "always");
    await rm(claude);
    await symlink(now, claude);
    await expect(writeInstructions(plan)).rejects.toThrow("was changed in the meantime");
    expect(await read(old)).toBe(OWN);
  });

  it("are all taken back if the last file cannot be replaced", async () => {
    await writeFile(claude, OWN);
    const plan = await planInstructions(await findInstructionFiles(), "always");
    await expect(writeInstructionsExcept(codex, plan)).rejects.toThrow("PermissionDenied");
    expect(await read(claude)).toBe(OWN);
    expect(await readdir(join(home, ".claude"))).toEqual(["CLAUDE.md"]);
  });

  it("do not stay in the file that Codex no longer reads", async () => {
    const override = join(home, ".codex/AGENTS.override.md");
    await writeFile(claude, "@../.codex/AGENTS.md\n");
    await use("always");
    await writeFile(override, OWN);
    expect(await use("sharing")).toEqual([
      [claude, "Claude Code", "added"],
      [override, "Codex", "added"],
      [codex, "Codex", "removed"],
    ]);
    await use("never");
    for (const path of [claude, codex, override]) {
      expect(await read(path)).not.toContain("keepstuff");
    }
  });

  it.each(["\uFEFFMine", "Mine"])("do not go into a file that is not UTF-8: %j", async (mine) => {
    const text = Buffer.from(mine, "utf16le");
    await writeFile(claude, text);
    await expect(use("always")).rejects.toThrow("is not UTF-8");
    expect(await readFile(claude)).toEqual(text);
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

it.each([
  "Mine\n",
  "Mine  \n\n\n",
  "\uFEFFMine\n",
  "\uFEFF",
  "Mine\r\n",
  "",
  "Mentions <!-- keepstuff:start --> in a sentence\n",
])("leaves nothing behind in %j", (text) => {
  expect(replaceBlock(replaceBlock(text, "Text") ?? "", null)).toBe(text);
});

it("keeps the spaces of what follows", () => {
  const added = replaceBlock("", "Text");
  expect(replaceBlock(`${added}    code\n`, null)).toBe("    code\n");
});
