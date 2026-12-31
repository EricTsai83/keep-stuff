import { expect, it, vi } from "vitest";
import { ask } from "../src/services.ts";

it("says that another Worker is away, and to try again", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const fetch = () => Promise.reject(new TypeError("Could not fetch https://site.example/a/x-1/"));
  const response = await ask({ fetch } as never, new Request("https://site.example/a/x-1/"));
  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBe("2");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  // An address with a share link in it grants access.
  expect(log.mock.calls).toEqual([[{ event: "service_failed", error: "TypeError" }]]);
});
