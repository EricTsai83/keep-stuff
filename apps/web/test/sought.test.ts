import { expect, it } from "vitest";
import { ALL, EVERYTHING, goBack, pick, seek } from "../src/sought.ts";

const search = { ...EVERYTHING, query: "grid", filter: "Drafts", tag: "css" };

it("shows all that have the tag of an item, and goes back to what was there", () => {
  const picked = pick(search, "tutorial", "one");
  expect(picked).toMatchObject({ query: "", filter: ALL, tag: "tutorial" });
  expect(goBack(picked, "one")).toEqual(search);
});

it("only lets go of the tag in another item", () => {
  expect(goBack(pick(search, "tutorial", "one"), "two")).toEqual(EVERYTHING);
});

it("goes back one step only", () => {
  const twice = pick(pick(search, "tutorial", "one"), "react", "one");
  expect(goBack(twice, "one")).toEqual({ ...EVERYTHING, tag: "tutorial" });
});

it("does not go back once the tools were used", () => {
  const picked = pick(search, "tutorial", "one");
  expect(seek(picked, { tag: null })).toEqual(EVERYTHING);
  expect(goBack(seek(picked, { query: "x" }), "one")).toEqual({ ...EVERYTHING, query: "x" });
});
