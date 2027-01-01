import { readFile } from "node:fs/promises";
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
  // Revised after it was saved, so the draft is done with.
  const { id: revised } = await cli.create(await writePage("定稿"));
  await cli.run("save", await writePage("草稿"), "--id", revised, "--expected-revision", "0");
  await cli.publish(revised, await writePage("修訂"), 1);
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
    visibility: "private",
    shareUrl: null,
    draftRevision: 1,
    hasUnpublishedChanges: true,
  });
  expect(await target.run("history", revised)).toMatchObject({
    draftRevision: 1,
    hasUnpublishedChanges: false,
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
  await page.goto(`${RESTORE_ORIGIN}/settings/admin`);
  await page.getByRole("button", { name: "Start rebuild" }).click();
  // It goes on while another page is open.
  const pages = page.getByRole("navigation");
  await pages.getByRole("link", { name: "Library" }).click();
  await expect(page.getByRole("searchbox")).toBeVisible();
  await pages.getByRole("link", { name: "Settings" }).click();
  await pages.getByRole("link", { name: "Admin" }).click();
  await expect(page.getByText(/^Finished: \d+ records, and no files are missing/)).toBeVisible();
  expect(await target.run("history", id)).toMatchObject({
    latestVersion: 2,
    visibility: "private",
    shareUrl: null,
  });
});
