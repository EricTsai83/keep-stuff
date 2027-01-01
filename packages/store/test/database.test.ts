import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { Flag, JsonTexts } from "../src/columns.ts";
import { all, batch, decodeFirst, first, join, listOf, run, sql } from "../src/database.ts";
import { store, useDatabase } from "./helpers.ts";
import { run as inStore, listItems } from "./promised.ts";

useDatabase();

const ValueRow = Schema.Struct({ value: Schema.String });

it("never takes a value for SQL, wherever it is", async () => {
  const text = `'); DELETE FROM workspaces; -- ?1`;
  const part = sql`SELECT ${text} AS value`;
  const both = join([part, sql`SELECT ${"b"}`], " UNION ALL ");
  const rows = await inStore(store, all(ValueRow, sql`SELECT * FROM (${both}) LIMIT ${2}`));
  expect(rows).toEqual([{ value: text }, { value: "b" }]);
});

it("keeps a NULL apart from a value that is not there", async () => {
  const query = sql`SELECT 'yes' AS value WHERE ${null} IS NULL AND ${0} = 0 AND ${""} = ''`;
  expect(await inStore(store, first(ValueRow, query))).toEqual({ value: "yes" });
});

it("finds what is in a list of any length", async () => {
  const many = Array.from({ length: 500 }, (_, i) => `id-${i}`);
  const query = (list: string[]) => sql`SELECT 'id-499' AS value WHERE 'id-499' IN ${listOf(list)}`;
  expect(await inStore(store, first(ValueRow, query(many)))).toEqual({ value: "id-499" });
  expect(await inStore(store, first(ValueRow, query([])))).toBeNull();
});

it("reads the columns as what they stand for", async () => {
  const row = Schema.Struct({ isNew: Flag, tags: JsonTexts });
  const query = sql`SELECT 1 AS isNew, ${JSON.stringify(["a", "b"])} AS tags`;
  const [rows] = await inStore(store, batch([query]));
  expect(await Effect.runPromise(decodeFirst(row, rows))).toEqual({
    isNew: true,
    tags: ["a", "b"],
  });
});

it.each([
  ["a column that has another name", sql`SELECT 'a' AS other`],
  ["a value of another type", sql`SELECT 1 AS value`],
  ["NULL where there has to be something", sql`SELECT NULL AS value`],
])("fails for %s", async (_, query) => {
  await expect(inStore(store, first(ValueRow, query))).rejects.toMatchObject({
    _tag: "SchemaError",
  });
});

it("tells how many rows a write has changed", async () => {
  const add = sql`INSERT INTO system_state (key, value) VALUES (${"a"}, ${"1"}), (${"b"}, ${"2"})`;
  expect(await inStore(store, run(add))).toBe(2);
  expect(await inStore(store, run(sql`DELETE FROM system_state WHERE key = ${"c"}`))).toBe(0);
});

it("does not show a page whose tags are damaged as one without tags", async () => {
  const at = "2026-01-01T00:00:00.000Z";
  const actor = { workspaceId: "default", name: "eric" };
  const insertions = batch([
    sql`INSERT INTO items (id, workspace_id, created_by, created_at, updated_at)
        VALUES ('a', 'default', 'eric', ${at}, ${at})`,
    sql`INSERT INTO drafts (item_id, workspace_id, revision, base_version, title, summary, tags,
                            fingerprint, updated_by, updated_at)
        VALUES ('a', 'default', 1, 0, 'A', '', 'null', 'f', 'eric', ${at})`,
  ]);
  await inStore(store, insertions);
  const input = { query: "", sort: "updated" as const, limit: 10 };
  await expect(listItems(store, actor, input)).rejects.toMatchObject({ _tag: "SchemaError" });
});
