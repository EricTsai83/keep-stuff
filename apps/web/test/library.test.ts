import type { ItemSummary } from "@keepstuff/core";
import { expect, it } from "vitest";
import { tagsOf } from "../src/library.ts";

const items = [["css", "diagram"], ["css", "tutorial"], ["tutorial"], ["workflow"], []].map(
  (tags, i) => ({ id: `${i}`, tags }) as unknown as ItemSummary,
);
const but =
  (...ids: string[]) =>
  (item: ItemSummary) =>
    !ids.includes(item.id);

it("lists the tags of all items, the most used first", () => {
  expect(tagsOf(items, but(), null)).toEqual([
    ["css", 2],
    ["tutorial", 2],
    ["diagram", 1],
    ["workflow", 1],
  ]);
  expect(tagsOf([], but(), null)).toEqual([]);
});

it("counts what fits, and keeps the order whatever that is", () => {
  expect(tagsOf(items, but("0", "3"), null)).toEqual([
    ["css", 1],
    ["tutorial", 2],
  ]);
});

it("has the tags of a draft too, and counts an item once", () => {
  const drafted = { id: "5", tags: ["css"], draft: { tags: ["css", "new"] } };
  expect(tagsOf([drafted as unknown as ItemSummary], but(), null)).toEqual([
    ["css", 1],
    ["new", 1],
  ]);
});

it("keeps the chosen tag when nothing has it any more", () => {
  expect(tagsOf(items, but("3"), "workflow")).toContainEqual(["workflow", 0]);
  expect(tagsOf(items, but(), "gone").at(-1)).toEqual(["gone", 0]);
});

it("takes the numbers in a name for numbers", () => {
  const numbered = { id: "6", tags: ["v10", "v2"] } as unknown as ItemSummary;
  expect(tagsOf([numbered], but(), null).map(([tag]) => tag)).toEqual(["v2", "v10"]);
});

it("keeps the order of names that only differ in how a number is written", () => {
  const same = { id: "7", tags: ["v02", "v2"] } as unknown as ItemSummary;
  for (const chosen of [null, "v2", "v02"])
    expect(tagsOf([same], but(), chosen).map(([tag]) => tag)).toEqual(["v02", "v2"]);
});
