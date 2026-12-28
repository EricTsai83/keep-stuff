import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Cli, createToken, expect, SITE, SITE_ORIGIN, test } from "../support/keepstuff.ts";

test.skip(({ browserName }) => browserName !== "chromium", "These tests use no browser");

test("an agent finds a page again, edits its source and publishes the next version", async ({
  cli,
  id,
  folder,
}) => {
  await cli.run("publish", SITE, "--id", id, "--expect-new", "--source", SITE, "--tag", "測試");
  const found = await cli.run("list", "--query", id);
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
  id,
  writePage,
}) => {
  await cli.publish(id, await writePage("一"));
  await cli.publish(id, await writePage("二"), 1);
  const late = ["--id", id, "--expected-version", "1"];
  expect(await cli.run("publish", await writePage("三"), ...late)).toMatchObject({
    ok: false,
    error: { code: "VERSION_CONFLICT" },
  });
  expect((await cli.run("history", id)).versions).toHaveLength(2);
});

test("an agent cannot share with the default permissions", async ({ request, id, writePage }) => {
  const scopes = ["read", "write", "publish"];
  const agent = new Cli(SITE_ORIGIN, await createToken(request, SITE_ORIGIN, scopes));
  await agent.publish(id, await writePage("私有"));
  const attempt = await agent.run("share", id, "--to", "public", "--expected-version", "1");
  expect(attempt).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
});
