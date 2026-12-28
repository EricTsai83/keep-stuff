import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Cli, createToken, expect, SITE, SITE_ORIGIN, test } from "../support/keepstuff.ts";

test.skip(({ browserName }) => browserName !== "chromium", "These tests use no browser");

test("an agent finds a page again, edits its source and publishes the next version", async ({
  cli,
  word,
  folder,
}) => {
  const { id } = await cli.create(SITE, "--source", SITE, "--tag", "測試", "--summary", word);
  const found = await cli.run("list", "--query", word);
  expect(found.items).toMatchObject([{ id, latestVersion: 1, tags: ["測試"] }]);

  const out = join(folder, "work");
  const downloaded = await cli.run("get", id, "--source", "--out", out);
  expect(downloaded).toMatchObject({ ok: true, expectedVersion: 1 });
  const page = join(out, "index.html");
  await writeFile(page, (await readFile(page, "utf8")).replaceAll("多檔案作品", "改過的作品"));
  await cli.publish(id, out, 1);

  const again = join(folder, "again");
  await cli.run("get", id, "--out", again);
  expect(await readFile(join(again, "index.html"), "utf8")).toContain("改過的作品");
  // The catalog keeps the title the author chose until --title changes it.
  expect(await cli.run("history", id)).toMatchObject({ title: "多檔案作品", latestVersion: 2 });
});

test("an agent with an outdated version is told so and changes nothing", async ({
  cli,
  writePage,
}) => {
  const { id } = await cli.create(await writePage("一"));
  await cli.publish(id, await writePage("二"), 1);
  const late = ["--id", id, "--expected-version", "1"];
  expect(await cli.run("publish", await writePage("三"), ...late)).toMatchObject({
    ok: false,
    error: { code: "VERSION_CONFLICT" },
  });
  expect((await cli.run("history", id)).versions).toHaveLength(2);
});

test("pages with the same title stay apart, and an ID always means an existing page", async ({
  cli,
  writePage,
}) => {
  const page = await writePage("同名");
  const [draft, published] = [await cli.run("save", page), await cli.create(page)];
  expect(draft).toMatchObject({ ok: true, revision: 1 });
  expect(draft.id).toMatch(/^[0-9a-z]{16}$/);
  expect(published.id).not.toBe(draft.id);
  expect(await cli.run("history", draft.id)).toMatchObject({ latestVersion: 0 });

  const invented = await cli.run("publish", page, "--id", "my-page", "--expected-version", "0");
  expect(invented).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  for (const flags of [
    ["--id", published.id],
    ["--expected-version", "0"],
    ["--id=x", "--draft"],
  ]) {
    expect(await cli.run("publish", page, ...flags), flags.join(" ")).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT" },
    });
  }
});

test("an agent cannot share with the default permissions", async ({ request, writePage }) => {
  const scopes = ["read", "write", "publish"];
  const agent = new Cli(SITE_ORIGIN, await createToken(request, SITE_ORIGIN, scopes));
  const { id } = await agent.create(await writePage("私有"));
  const attempt = await agent.run("share", id, "--to", "public", "--expected-version", "1");
  expect(attempt).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
});
