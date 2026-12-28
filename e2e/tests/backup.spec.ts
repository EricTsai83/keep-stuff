import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { RESTORE_ORIGIN, SITE_ORIGIN } from "../addresses.ts";
import { Cli, createToken, expect, SITE, test } from "../support/keepstuff.ts";

test("a backup restores into an empty installation, and deleted items stay deleted", async ({
  page,
  request,
  cli,
  id,
  folder,
  writePage,
}, info) => {
  test.skip(info.project.name !== "chromium", "The browser makes no difference here");
  const removed = `${id}-removed`;
  await cli.publish(id, SITE);
  await cli.publish(id, await writePage("第二版"), 1);
  await cli.share(id, "link", 2);
  await cli.run("save", await writePage("草稿"), "--id", id, "--expect-new");
  await cli.publish(removed, await writePage("已刪除"));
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
