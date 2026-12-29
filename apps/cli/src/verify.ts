import { type PublishResult, sha256Hex, type VersionContent, versionsUrl } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Schema from "effect/Schema";
import { CliError } from "./errors.ts";

const Versions = Schema.fromJsonString(Schema.Struct({ latestVersion: Schema.Number }));
const Index = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.Number })),
  }),
);

/** Confirms that readers of a shared item really get the version that was just published. */
export const verifyPublished = Effect.fn("verifyPublished")(
  function* (result: PublishResult, files: VersionContent["files"]) {
    const { id, visibility, shareUrl, versionUrl, version } = result;
    if (!shareUrl || !versionUrl) return; // Private: there is nothing a reader could open.

    const entry = files.find((file) => file.kind === "site" && file.path === "index.html");
    const fail = (reason: string, cause?: unknown) =>
      new CliError({
        code: "VERIFY_FAILED",
        message: `Published, but ${reason}. Run the same command again`,
        details: { ...result },
        cause,
      });
    /** Reads an answer to its end in any case, so that no connection stays open. */
    const read = Effect.fnUntraced(
      function* (name: string, url: string) {
        const response = yield* HttpClient.get(url);
        const body = new Uint8Array(yield* response.arrayBuffer);
        if (response.status >= 200 && response.status < 300) return body;
        return yield* fail(`${name} answers HTTP ${response.status}`);
      },
      // An error names the address, and that of a page shared by link holds its key.
      (effect, name) =>
        Effect.mapError(effect, (error) =>
          error instanceof CliError ? error : fail(`${name} could not be reached`, error),
        ),
    );
    const readAs = <A>(name: string, url: string, schema: Schema.ConstraintDecoder<A>) =>
      Effect.flatMap(read(name, url), (body) =>
        Schema.decodeUnknownEffect(schema)(new TextDecoder().decode(body)).pipe(
          Effect.mapError((error) => fail(`${name} makes no sense`, error)),
        ),
      );
    const checkPage = Effect.gen(function* () {
      const hash = yield* sha256Hex(yield* read("the page", versionUrl));
      if (hash !== entry?.sha256) return yield* fail("the page shows different content");
    });
    const checkVersions = Effect.gen(function* () {
      const url = versionsUrl(shareUrl);
      const { latestVersion } = yield* readAs("its list of versions", url, Versions);
      if (latestVersion < version) {
        return yield* fail("the share link still shows an older version");
      }
    });
    const checkIndex = Effect.gen(function* () {
      const url = new URL("/explore/index.json", shareUrl).href;
      const { items } = yield* readAs("the public list", url, Index);
      const listed = items.find((item) => item.id === id);
      if (!listed || listed.version < version) {
        return yield* fail("the public list does not show this version");
      }
    });
    const checks = [checkPage, checkVersions, ...(visibility === "public" ? [checkIndex] : [])];
    yield* Effect.all(checks, { concurrency: "unbounded", discard: true });
  },
  Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  Effect.provide(FetchHttpClient.layer),
);
