import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type PublishResult, sha256Hex } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { afterEach, expect, it } from "vitest";
import { verifyPublished } from "../src/verify.ts";

let close = () => {};
afterEach(() => close());

type Answers = Partial<Record<"page" | "versions" | "index", [number, string] | "cut off">>;
const KEY = "secretkey1234567";

/** Publishes "page" as version 2 to a server that answers like this. */
async function verify(answers: Answers, visibility: "public" | "link" = "public") {
  const all: Required<Answers> = {
    page: [200, "page"],
    versions: [200, '{"latestVersion":2}'],
    index: [200, '{"items":[{"id":"a","version":2}]}'],
    ...answers,
  };
  const server = createServer(({ url = "" }, response) => {
    const name = url.startsWith("/explore/") ? "index" : url.includes("/v/") ? "page" : "versions";
    if (all[name] === "cut off") return void response.destroy();
    const [status, body] = all[name];
    response.writeHead(status).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  close = () => server.close();
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sha256 = await Effect.runPromise(sha256Hex(new TextEncoder().encode("page")));
  const result = {
    id: "a",
    version: 2,
    visibility,
    shareUrl: visibility === "public" ? `${origin}/a/a` : `${origin}/a/a?sk=${KEY}`,
    versionUrl: `${origin}/a/${visibility === "public" ? "a" : KEY}/v/2/`,
  } as PublishResult;
  const files = [{ kind: "site" as const, path: "index.html", sha256 }];
  return Effect.runPromise(verifyPublished(result, files));
}

it("accepts what readers get", async () => {
  await expect(verify({})).resolves.toBeUndefined();
  // One that is shared by link is not in the public list.
  await expect(verify({ index: [200, '{"items":[]}'] }, "link")).resolves.toBeUndefined();
});

it.each([
  [{ page: [404, "gone"] }, "the page answers HTTP 404"],
  [{ versions: [500, "broken"] }, "its list of versions answers HTTP 500"],
  [{ versions: [200, "<html>"] }, "its list of versions makes no sense"],
  [{ index: [500, "broken"] }, "the public list answers HTTP 500"],
  [{ index: [200, '{"items":[]}'] }, "the public list does not show this version"],
  [{ index: [200, '{"items":[{"id":"a","version":1}]}'] }, "the public list does not show"],
  [{ versions: [200, '{"latestVersion":1}'] }, "still shows an older version"],
  [{ page: [200, "another"] }, "shows different content"],
] satisfies [Parameters<typeof verify>[0], string][])(
  "says what is wrong: %o",
  async (answers, message) => {
    await expect(verify(answers)).rejects.toMatchObject({
      code: "VERIFY_FAILED",
      message: expect.stringContaining(message),
    });
  },
);

it.each(["page", "versions"])(
  "does not print the key of the %s that it cannot reach",
  async (name) => {
    const error = await verify({ [name]: "cut off" }, "link").catch((error) => error);
    expect(error).toMatchObject({ code: "VERIFY_FAILED", cause: expect.anything() });
    expect(error.message).toContain("could not be reached");
    expect(error.message).not.toContain(KEY);
  },
);
