import { type PublishResult, sha256Hex, type VersionContent, versionsUrl } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Schema from "effect/Schema";
import { CliError } from "./errors.ts";

const Versions = Schema.fromJsonString(Schema.Struct({ latestVersion: Schema.Number }));

/** Confirms that readers of a shared item really get the version that was just published. */
export const verifyPublished = Effect.fn("verifyPublished")(
  function* (result: PublishResult, files: VersionContent["files"]) {
    const { shareUrl, versionUrl, version } = result;
    if (!shareUrl || !versionUrl) return; // Private: there is nothing a reader could open.

    const entry = files.find((file) => file.kind === "site" && file.path === "index.html");
    const fail = (reason: string) =>
      new CliError({
        code: "VERIFY_FAILED",
        message: `Published, but ${reason}. Run the same command again`,
        details: { ...result },
      });
    /** Reads an answer to its end in any case, so that no connection stays open. */
    const read = Effect.fnUntraced(function* (name: string, url: string) {
      const response = yield* HttpClient.get(url);
      const body = new Uint8Array(yield* response.arrayBuffer);
      if (response.status >= 200 && response.status < 300) return body;
      return yield* fail(`${name} answers HTTP ${response.status}`);
    });
    const check = Effect.gen(function* () {
      const [page, versions] = yield* Effect.all(
        [read("the page", versionUrl), read("its list of versions", versionsUrl(shareUrl))],
        { concurrency: "unbounded" },
      );
      const hash = yield* sha256Hex(page);
      if (hash !== entry?.sha256) return yield* fail("the page shows different content");
      const { latestVersion } = yield* Schema.decodeEffect(Versions)(
        new TextDecoder().decode(versions),
      );
      if (latestVersion < version) {
        return yield* fail("the share link still shows an older version");
      }
    });
    yield* check.pipe(
      Effect.mapError((error) =>
        error instanceof CliError ? error : fail(`the page could not be reached (${error})`),
      ),
    );
  },
  Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  Effect.provide(FetchHttpClient.layer),
);
