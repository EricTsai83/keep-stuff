import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fingerprint, type PublishResult, sha256Hex } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import { afterEach, expect, it } from "vitest";
import { verifyPublished } from "../src/verify.ts";

let close = () => {};
afterEach(() => close());

/** Publishes "page" as version 2 to a server that answers like this. */
async function verify(answers: { page?: [number, string]; versions?: [number, string] }) {
  const { page = [200, "page"], versions = [200, '{"latestVersion":2}'] } = answers;
  const server = createServer((request, response) => {
    const [status, body] = request.url?.endsWith("versions.json") ? versions : page;
    response.writeHead(status).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  close = () => server.close();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/a/key/`;
  const sha256 = await Effect.runPromise(sha256Hex(new TextEncoder().encode("page")));
  const file = { kind: "site" as const, path: "index.html", sha256 };
  const content = { title: "", summary: "", tags: [], files: [file] };
  const result = {
    ...{ shareUrl: url, versionUrl: `${url}v/2/`, version: 2 },
    fingerprint: await Effect.runPromise(fingerprint(content)),
  } as unknown as PublishResult;
  return Effect.runPromise(verifyPublished(result, content.files));
}

it("accepts what readers get", async () => {
  await expect(verify({})).resolves.toBeUndefined();
});

it.each([
  [{ page: [404, "gone"] }, "the page answers HTTP 404"],
  [{ versions: [500, "broken"] }, "its list of versions answers HTTP 500"],
  [{ versions: [200, "<html>"] }, "the page could not be reached"],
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
