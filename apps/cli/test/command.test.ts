import { execFileSync, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterAll, beforeAll, expect, it } from "vitest";
import manifest from "../package.json" with { type: "json" };

/**
 * Runs the command that users get, installed from the package that a release would publish. How it
 * reads its arguments is a promise to scripts.
 */

const root = join(import.meta.dirname, "..");
let folder: string;
let command: string;
let server: Server;
let requests: string[] = [];
/** Of the only item on the server, if there is one. */
let title: string | null = null;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "keepstuff-command-"));
  execFileSync("pnpm", ["pack", "--pack-destination", folder], { cwd: root, stdio: "ignore" });
  const archive = join(folder, `keepstuff-${manifest.version}.tgz`);
  const target = ["--global", "--prefix", join(folder, "installed")];
  // Offline, because it must not need anything that is not in the package.
  execFileSync("npm", ["install", "--offline", ...target, archive], { stdio: "ignore" });
  command = join(folder, "installed/bin/keepstuff");
  await writeFile(join(folder, "index.html"), "<!doctype html><title>Page</title>");
  server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url?.replace("/api/v1", "")}`);
    const isList = request.url?.startsWith("/api/v1/items?");
    response.writeHead(isList ? 200 : 404, { "Content-Type": "application/json" });
    const missing = { ok: false, error: { code: "NOT_FOUND", message: "It does not exist" } };
    response.end(
      JSON.stringify(isList ? { items: title ? [anItem(title)] : [], nextCursor: null } : missing),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
});
afterAll(() => server.close());

const anItem = (title: string) => ({
  id: "a",
  visibility: "private",
  latestVersion: 1,
  draftRevision: 0,
  title,
  summary: "",
  tags: [],
  publishedAt: "2026-01-02T03:04:05.000Z",
  draftUpdatedAt: null,
  draftFingerprint: null,
  hasUnpublishedChanges: false,
  updatedAt: "2026-01-02T03:04:05.000Z",
  shareUrl: null,
  manageUrl: "",
});

const urlOf = (port = (server.address() as AddressInfo).port) => `http://localhost:${port}`;
const start = (...args: string[]) => startWith({}, ...args);
function startWith(environment: Record<string, string>, ...args: string[]) {
  const child = spawn(process.execPath, [command, ...args], {
    cwd: folder,
    env: {
      ...process.env,
      HOME: folder,
      XDG_CONFIG_HOME: folder,
      KEEPSTUFF_URL: urlOf(),
      KEEPSTUFF_TOKEN: "ks_test",
      ...environment,
    },
  });
  const end = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.on("close", (code, signal) => resolve({ code, signal })),
  );
  return { child, end };
}

const run = (...args: string[]) => runWith({}, ...args);
async function runWith(environment: Record<string, string>, ...args: string[]) {
  requests = [];
  const { child, end } = startWith(environment, ...args);
  child.stdin.end();
  const [out, err, { code }] = await Promise.all([text(child.stdout), text(child.stderr), end]);
  return { code, out, err, requests };
}

it.each([["--version"], ["-V"], ["--version", "--version"], ["--version", "-V"]])(
  "prints its version with %s %s",
  async (...flags) => {
    expect(await run(...flags)).toMatchObject({
      code: 0,
      out: `${manifest.version}\n`,
      requests: [],
    });
  },
);

it("does not take the version of another command for its own", async () => {
  const publish = await run("publish", ".", "--id", "a", "--version", "1", "--json");
  expect(publish).toMatchObject({ code: 1, out: "", requests: [] });
  expect(publish.err).toContain("--version");
  expect((await run("get", "a", "--out", "new", "--version", "x")).err).toContain("whole number");
  expect((await run("get", "a", "--out", "new", "--version", "2")).requests).toEqual([
    "GET /items/a",
  ]);
});

const query = (request: string | undefined) =>
  Object.fromEntries(new URL(request?.split(" ")[1] ?? "", "http://localhost").searchParams);

it("leaves out what is empty, so that a script can pass on the cursor it was given", async () => {
  const { code, requests } = await run("list", "--query", "", "--cursor", "", "--limit", "");
  expect(code).toBe(0);
  expect(query(requests[0])).toEqual(query((await run("list")).requests[0]));
  expect(query(requests[0])).not.toHaveProperty("cursor");
});

it.each<[string[], Record<string, string>]>([
  [["--query", "-draft-"], { query: "-draft-" }],
  [["--query=--json", "--json"], { query: "--json" }],
  [["--query", "--json"], { query: "--json" }],
  [["--json", "--query", "a=b"], { query: "a=b" }],
  [["--limit", "3", "--query", "0"], { limit: "3", query: "0" }],
  [["--query", "a", "--json", "--query=b", "--json"], { query: "b" }],
])("reads %j as its flags say", async (args, expected) => {
  expect(query((await run("list", ...args)).requests[0])).toMatchObject(expected);
});

it("uses the last one of a repeated flag, but only if all of them make sense", async () => {
  const share = (...args: string[]) => run("share", "a", ...args, "--json");
  for (const args of [
    ["--to", "oops", "--to", "public", "--expected-version", "1"],
    ["--to", "public", "--expected-version", "oops", "--expected-version", "1"],
  ]) {
    expect(await share(...args)).toMatchObject({ code: 1, requests: [] });
  }
  const version = ["--expected-version", "1"];
  const { requests } = await share("--to", "private", "--to", "public", ...version, ...version);
  expect(requests).toEqual(["PUT /items/a/sharing"]);
});

it.each(["--json", "--json=true"])("reports a failure as JSON with %s", async (flag) => {
  const { code, out } = await run("history", "a", flag);
  expect(code).toBe(1);
  expect(JSON.parse(out)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
});

it.each([
  ["--json", "--no-json"],
  ["--json", "--json=false"],
])("reports a failure as text with %s %s, as it does with a result", async (...flags) => {
  expect((await run("list", ...flags)).out).not.toContain("{");
  const { code, out, err } = await run("history", "a", ...flags);
  expect({ code, out }).toEqual({ code: 1, out: "" });
  expect(err).toContain("It does not exist");
});

it.each([".", ".."])("does not take %j for a page", async (id) => {
  for (const args of [
    ["history", id],
    ["share", id, "--to", "private"],
  ]) {
    const { code, out, requests } = await run(...args, "--json");
    expect({ code, requests }).toEqual({ code: 1, requests: [] });
    expect(JSON.parse(out)).toMatchObject({ error: { code: "NOT_FOUND" } });
  }
});

it("does not take the page for the value of the flag before it", async () => {
  expect(await run("history", "--json", "0")).toMatchObject({
    code: 1,
    requests: ["GET /items/0"],
  });
  expect((await run("history", "--", "0")).requests).toEqual(["GET /items/0"]);
});

it("explains itself on request, and mistakes where they cannot pass for a result", async () => {
  const help = await run("publish", "--help");
  expect(help).toMatchObject({ code: 0, err: "" });
  expect(help.out).toContain("--expected-version");
  expect(await run("help", "publish")).toEqual(help);
  const install = await run("skill", "install", "--help");
  expect(await run("skill", "help", "install")).toEqual(install);
  expect(await run("skill", "help")).toMatchObject({ code: 0, err: "" });
  expect(await run("publish", "--help", "--help")).toEqual(help);
  expect(await run("-h", "-h")).toEqual(await run("help"));
  for (const args of [[], ["skill"], ["nonsense"], ["list", "--nonsense"], ["history"]]) {
    const mistake = await run(...args);
    expect(mistake).toMatchObject({ code: 1, out: "", requests: [] });
    expect(mistake.err).not.toBe("");
  }
});

it("runs nothing when it is asked for help, whatever else it was given", async () => {
  const help = await run("publish", "--help");
  const publishing = ["publish", "index.html", "--id", "a", "--expected-version", "1"];
  for (const rest of [["--summary"], ["--"], ["--nonsense"], ["--json"]]) {
    expect(await run("help", ...publishing, ...rest)).toEqual(help);
  }
  const install = await run("skill", "install", "--help");
  expect(await run("skill", "help", "install", "--dir")).toEqual(install);
  expect(await run("help", "skill", "install", "--dir", "x")).toEqual(install);
});

it("sends no control characters of a page or the server to the terminal", async () => {
  const page = join(await mkdtemp(join(folder, "hostile-")), "index.html");
  const link = "&#27;]52;c;eA==&#7;&#10;Ready to publish\u009b2J";
  await writeFile(page, `<title>T</title><a href="${link}">x</a>`);
  const { out } = await run("validate", page);
  expect(out).toContain("\\u001b]52;c;eA==\\u0007\\u000aReady to publish\\u009b2J");
  expect(out.split("\n")).toHaveLength(3);
  const json = (await run("validate", page, "--json")).out;
  expect(json).toContain("\\u009b2J");
  const { issues } = JSON.parse(json);
  expect(issues[0].message).toContain("\u001b]52;c;eA==\u0007\nReady to publish\u009b2J");

  title = "\u001b[2JOne\tprivate\nTwo";
  const list = await run("list");
  title = null;
  expect(list.out.trimEnd().split("\n")).toHaveLength(1);
  expect(list.out).toContain("\\u001b[2JOne\\u0009private\\u000aTwo");
});

it("takes nothing behind two dashes for a flag", async () => {
  const mistake = await run("history", "--", "a", "--json");
  expect(mistake).toMatchObject({ code: 1, out: "", requests: [] });
  expect(mistake.err).not.toBe("");
  const missing = await run("history", "--", "--json");
  expect(missing).toMatchObject({ code: 1, out: "", requests: ["GET /items/--json"] });
  expect(missing.err).toContain("NOT_FOUND");
});

it.each(["SIGINT", "SIGTERM"] as const)("ends with the signal it was sent, %s", async (signal) => {
  const { child, end } = start("preview", ".", "--no-open");
  await new Promise((resolve) => child.stdout.once("data", resolve));
  child.kill(signal);
  expect(await end).toEqual({ code: null, signal });
});

it("overwrites nothing when the name of the folder is empty, or its content cannot be seen", async () => {
  for (const command of [
    ["get", "a", "--out"],
    ["export", "--out"],
    ["skill", "install", "--dir"],
  ]) {
    const { code, out, requests } = await run(...command, "", "--json");
    expect({ code, requests }).toEqual({ code: 1, requests: [] });
    expect(JSON.parse(out).error.code).toBe("INVALID_INPUT");
  }
  // The folder that is written to is the one that was looked at.
  const used = await mkdtemp(join(folder, "used-"));
  await writeFile(join(used, "mine.txt"), "");
  const detour = await run("get", "a", "--out", `${used}/missing/..`, "--json");
  expect(JSON.parse(detour.out).error.code).toBe("OUTPUT_NOT_EMPTY");
  const backup = await run("export", "--out", `${used}/missing/..`, "--json");
  expect(JSON.parse(backup.out).error.message).toContain("is not a KeepStuff backup");
  const hidden = await mkdtemp(join(folder, "hidden-"));
  await chmod(hidden, 0o300);
  expect(await run("get", "a", "--out", hidden)).toMatchObject({ code: 1, requests: [] });
  await chmod(hidden, 0o700);
});

it("sends no token to an address without encryption", async () => {
  const { child, end } = start("login", "--url", "http://example.com", "--json");
  child.stdin.end("ks_secret\n");
  const [out, err] = await Promise.all([text(child.stdout), text(child.stderr), end]);
  expect(JSON.parse(out).error).toMatchObject({ code: "NOT_CONFIGURED" });
  expect(err).not.toContain("API token"); // It does not even ask for one.
});

it("does not repeat a token that no request can carry", async () => {
  const { child, end } = start("login", "--url", urlOf(), "--json");
  child.stdin.end("ks_secret\u0007more\n");
  const [out, err] = await Promise.all([text(child.stdout), text(child.stderr), end]);
  expect(JSON.parse(out).error).toMatchObject({ code: "NOT_CONFIGURED" });
  expect(out + err).not.toContain("secret");
});

it("never changes the instructions of the agents unless somebody says so", async () => {
  const file = join(folder, "home/.claude/CLAUDE.md");
  await mkdir(join(folder, "home/.claude"), { recursive: true });
  await writeFile(file, "Mine\n");
  const home = {
    HOME: join(folder, "home"),
    XDG_CONFIG_HOME: join(folder, "home/.config"),
    CLAUDE_CONFIG_DIR: "",
    CODEX_HOME: "",
  };
  const runAtHome = (...args: string[]) => runWith(home, ...args);

  const install = await runAtHome("skill", "install");
  expect(install).toMatchObject({ code: 0, out: expect.stringContaining("Installed") });
  expect(install.err).toContain("keepstuff skill default");
  expect((await runAtHome("skill", "install", "--json")).err).toBe("");
  const unclear = await runAtHome("skill", "default", "--json");
  expect(unclear.code).toBe(1);
  expect(JSON.parse(unclear.out).error).toMatchObject({ code: "INVALID_INPUT" });
  expect(await readFile(file, "utf8")).toBe("Mine\n");

  const always = await runAtHome("skill", "default", "--use", "always", "--json");
  expect(JSON.parse(always.out)).toMatchObject({
    ok: true,
    use: "always",
    files: [{ agents: ["Claude Code"], change: "added" }],
  });
  expect(await readFile(file, "utf8")).toContain("keepstuff:start");

  await runAtHome("skill", "default", "--use", "never");
  expect(await readFile(file, "utf8")).toBe("Mine\n");
  // The answer is remembered, so the next update does not bring it up again.
  expect((await runAtHome("skill", "install")).err).toBe("");

  await runAtHome("skill", "default", "--use", "always");
  const unsure = await runAtHome("skill", "uninstall");
  expect(unsure).toMatchObject({ code: 1, err: expect.stringContaining("--yes") });
  expect(await readFile(file, "utf8")).toContain("keepstuff:start");
  const uninstall = await runAtHome("skill", "uninstall", "--yes", "--json");
  expect(JSON.parse(uninstall.out)).toMatchObject({
    ok: true,
    skills: [join(folder, "home/.claude/skills/keepstuff")],
    files: [{ change: "removed" }],
  });
  expect(await readFile(file, "utf8")).toBe("Mine\n");
  expect((await runAtHome("skill", "uninstall", "--yes")).out).toContain("Nothing to remove");
});
