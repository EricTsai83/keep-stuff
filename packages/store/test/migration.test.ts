import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";

const { DB, MIGRATIONS } = env;
const isTags = ({ name }: { name: string }) => name.startsWith("0003");
beforeAll(() =>
  applyD1Migrations(
    DB,
    MIGRATIONS.filter((one) => !isTags(one)),
  ),
);

const day = (number: number) => `2026-01-0${number}T00:00:00.000Z`;
const insertItem = (id: string, latest: number) =>
  DB.prepare(
    `INSERT INTO items (id, workspace_id, created_by, created_at, updated_at, latest_version, draft_revision)
     VALUES (?1, 'default', 'eric', ?2, ?2, ?3, 1)`,
  ).bind(id, day(1), latest);
const insertVersion = (id: string, version: number, tag: string, print: string) =>
  DB.prepare(
    `INSERT INTO versions (item_id, version, workspace_id, title, summary, tags, fingerprint,
                           published_by, published_at)
     VALUES (?1, ?2, 'default', '', '', ?3, ?4, 'eric', ?5)`,
  ).bind(id, version, JSON.stringify([tag]), print, day(version));
const insertDraft = (id: string, tag: string, at: string) =>
  DB.prepare(
    `INSERT INTO drafts (item_id, workspace_id, revision, base_version, title, summary, tags,
                         fingerprint, updated_by, updated_at)
     VALUES (?1, 'default', 1, 0, '', '', ?2, 'draft', 'eric', ?3)`,
  ).bind(id, JSON.stringify([tag]), at);

it("tells old versions that came back, and drafts whose tags were chosen, from the others", async () => {
  const between = "2026-01-02T12:00:00.000Z";
  await DB.batch([
    // Each was published with A, then with B, and then the first version came back.
    ...["same", "inherited", "chosen"].flatMap((id) => [
      insertItem(id, 3),
      insertVersion(id, 1, "A", "one"),
      insertVersion(id, 2, "B", "two"),
      insertVersion(id, 3, "A", "one"),
    ]),
    insertDraft("same", "A", between),
    insertDraft("inherited", "B", between),
    insertDraft("chosen", "C", between),
    insertItem("unpublished", 0),
    insertDraft("unpublished", "A", between),
  ]);
  await applyD1Migrations(DB, MIGRATIONS);

  const drafts = await DB.prepare("SELECT item_id, changes_tags FROM drafts").all();
  const flags = drafts.results.map((row) => [row.item_id, row.changes_tags]);
  expect(Object.fromEntries(flags)).toEqual({ same: 0, inherited: 0, chosen: 1, unpublished: 1 });
  const versions = await DB.prepare(
    "SELECT is_restored FROM versions WHERE item_id = 'same' ORDER BY version",
  ).all();
  expect(versions.results.map((row) => row.is_restored)).toEqual([0, 0, 1]);
});
