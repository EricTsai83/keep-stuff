import { cp, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { RESTORE_ORIGIN, SITE_ORIGIN } from "../addresses.ts";
import { Cli, createToken, expect, SITE, test } from "../support/keepstuff.ts";

// Both restore into the same installation, and the first one brings everything that there is.
test.describe.configure({ mode: "default" });

test("a backup restores into an empty installation, and deleted items stay deleted", async ({
  page,
  request,
  cli,
  folder,
  writePage,
}, info) => {
  test.skip(info.project.name !== "chromium", "The browser makes no difference here");
  const { id } = await cli.create(SITE);
  await cli.publish(id, await writePage("第二版"), 1);
  await cli.share(id, "link", 2);
  await cli.run("save", await writePage("草稿"), "--id", id, "--expected-revision", "0");
  const { id: removed } = await cli.create(await writePage("已刪除"));
  const deletion = await request.delete(`${SITE_ORIGIN}/admin/api/items/${removed}`, {
    headers: { Origin: SITE_ORIGIN, "X-KeepStuff": "1" },
    data: { expectedVersion: 1, expectedDraftRevision: 0 },
  });
  expect(deletion.ok()).toBe(true);

  const backup = join(folder, "backup");
  expect(await cli.run("export", "--out", backup)).toMatchObject({ ok: true });
  const saved = await readFile(join(backup, "items", id, "versions/1/site/data.json"), "utf8");
  expect(saved).toBe(await readFile(join(SITE, "data.json"), "utf8"));
  const second = await cli.run("export", "--out", backup);
  expect(second.ok).toBe(true);

  const scopes = ["read", "write", "restore"];
  const target = new Cli(RESTORE_ORIGIN, await createToken(request, RESTORE_ORIGIN, scopes));
  for (let run = 0; run < 2; run++) {
    expect(await target.run("import", backup), `run ${run}`).toMatchObject({ ok: true });
  }

  const [before, after] = await Promise.all([cli.run("history", id), target.run("history", id)]);
  expect(after).toMatchObject({
    title: before.title,
    latestVersion: 2,
    visibility: "link",
    shareUrl: before.shareUrl.replace(SITE_ORIGIN, RESTORE_ORIGIN),
    draftRevision: 1,
  });
  expect(after.versions.map((v: { publishedAt: string }) => v.publishedAt)).toEqual(
    before.versions.map((v: { publishedAt: string }) => v.publishedAt),
  );
  expect(await target.run("history", removed)).toMatchObject({
    ok: false,
    error: { code: "ITEM_DELETED" },
  });

  const out = join(folder, "restored");
  expect(await target.run("get", id, "--version", "1", "--out", out)).toMatchObject({ ok: true });
  expect(await readFile(join(out, "main.js"))).toEqual(await readFile(join(SITE, "main.js")));

  // Replaying the journal on top of the restored database changes nothing.
  await page.goto(`${RESTORE_ORIGIN}/settings`);
  await page.getByRole("button", { name: "開始重建" }).click();
  await expect(page.getByText("重建完成，所有檔案都在")).toBeVisible();
  expect((await target.run("history", id)).latestVersion).toBe(2);
});

test("backups of two days share nothing together that neither of them shares", async ({
  page,
  request,
  cli,
  folder,
  writePage,
}, info) => {
  test.skip(info.project.name !== "chromium", "The browser makes no difference here");
  const first = await writePage("公開的第一版");
  const ids: string[] = [];
  for (let count = 0; count < 4; count++) ids.push((await cli.create(first)).id);
  const [forward = "", backward = "", leftover = "", whole = ""] = ids;
  for (const id of ids) await cli.share(id, "public");
  const [monday, tuesday] = [join(folder, "monday"), join(folder, "tuesday")];
  await cli.run("export", "--out", monday);
  for (const id of ids) {
    await cli.share(id, "private");
    await cli.publish(id, await writePage("沒有公開過的第二版"), 1);
  }
  await cli.run("export", "--out", tuesday);
  // As an older CLI leaves it that was stopped before it got to the decision about sharing.
  for (const id of ids.slice(0, 3)) await rm(join(tuesday, "items", id, "sharing.json"));

  const token = await createToken(request, RESTORE_ORIGIN, ["read", "write", "restore"]);
  const target = new Cli(RESTORE_ORIGIN, token);
  /** Imports a single item, because others of this test are still to come. */
  const restore = async (backup: string, id: string) => {
    const part = join(backup, "..", `part-${Date.now()}`);
    await mkdir(join(part, "items"), { recursive: true });
    for (const name of ["backup.json", "deletions.json", `items/${id}`]) {
      await cp(join(backup, name), join(part, name), { recursive: true });
    }
    return target.run("import", part);
  };

  expect(await restore(monday, forward)).toMatchObject({ ok: true });
  expect(await restore(tuesday, forward)).toMatchObject({ error: { code: "RESTORE_INCOMPLETE" } });
  expect(await restore(tuesday, backward)).toMatchObject({ ok: true });
  expect(await restore(monday, backward)).toMatchObject({ ok: true, unshared: [backward] });
  const versions = (backup: string) => join(backup, "items", leftover, "versions");
  await rename(join(versions(tuesday), "2"), join(versions(monday), "2.partial"));
  expect(await restore(monday, leftover)).toMatchObject({ ok: true, unshared: [leftover] });
  expect(await restore(monday, whole)).toMatchObject({ ok: true });
  expect(await restore(tuesday, whole)).toMatchObject({ ok: true });

  await page.goto(`${RESTORE_ORIGIN}/settings`);
  await page.getByRole("button", { name: "開始重建" }).click();
  await expect(page.getByText("重建完成，所有檔案都在")).toBeVisible();
  const shown = async (id: string) => {
    const { visibility, latestVersion } = await target.run("history", id);
    return `${visibility} v${latestVersion}`;
  };
  expect(await Promise.all([forward, backward, leftover, whole].map(shown))).toEqual([
    "public v1",
    "private v2",
    "private v2",
    "private v2",
  ]);
});
