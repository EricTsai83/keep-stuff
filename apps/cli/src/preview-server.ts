import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";
import { ENTRY_FILE, siteMediaType, workHeaders } from "@keepstuff/core";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import type * as FileSystem from "effect/FileSystem";
import { CliError } from "./errors.ts";
import { findSite } from "./local-files.ts";

/**
 * Serves a local page with the same restrictions it will have once published, until the scope
 * closes. Built on Node's own server, because the one of Effect brings WebSockets along.
 *
 * Any website that is open in the browser can send requests here, and could read the answers. Only
 * whoever knows the address gets one, as with the previews of pages that are not shared.
 */
export const startPreview = Effect.fn("startPreview")(function* (input: string, port = 0) {
  const folder = `/${randomBytes(16).toString("base64url")}/`;
  // Closed after the server, so nothing goes on reading once the scope has ended.
  const run = yield* FiberSet.makeRuntime<FileSystem.FileSystem>();
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      createServer((request, response) => {
        const fiber = run(answer(input, folder, request, response));
        response.once("close", () => fiber.interruptUnsafe()); // Also when the browser leaves.
      }),
    ),
    (server) =>
      Effect.sync(() => {
        server.close();
        server.closeAllConnections();
      }),
  );
  yield* Effect.callback<void, CliError>((resume) => {
    server.once("error", ({ message }) =>
      resume(Effect.fail(new CliError({ code: "INTERNAL", message }))),
    );
    server.listen(port, "127.0.0.1", () => resume(Effect.void));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}${folder}`;
});

const answer = (
  input: string,
  folder: string,
  request: IncomingMessage,
  response: ServerResponse,
) =>
  Effect.gen(function* () {
    const notFound = () =>
      void response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
    const { pathname, search } = yield* Effect.try(
      () => new URL(request.url ?? "/", "http://localhost"),
    );
    // As for the previews of KeepStuff itself. Without the slash, links would lead elsewhere.
    if (`${pathname}/` === folder) {
      return void response.writeHead(307, { Location: folder + search }).end();
    }
    if (!pathname.startsWith(folder)) return notFound();
    const requested = yield* Effect.try(() => decodeURIComponent(pathname.slice(folder.length)));
    const path = requested === "" || requested.endsWith("/") ? requested + ENTRY_FILE : requested;
    // Listed again for every request, so a reload shows the latest edit. The lookup only finds
    // files that would be published, which keeps everything else on the disk out of reach.
    const site = yield* findSite(input);
    const file = site.files.find((candidate) => candidate.path === path);
    if (!file) return notFound();
    const baseUrl = `http://${request.headers.host}${folder}`;
    const headers = workHeaders(siteMediaType(path) ?? "application/octet-stream", { baseUrl });
    headers.set("Cache-Control", "no-store");
    yield* Effect.tryPromise(async (signal) => {
      const content = await open(file.absolutePath); // Fails before an answer has begun.
      if (!signal.aborted) response.writeHead(200, Object.fromEntries(headers));
      await pipeline(content.createReadStream(), response, { signal });
    });
  }).pipe(
    // The path makes no sense, or the file cannot be read.
    Effect.catch(() =>
      Effect.sync(() => {
        if (response.headersSent) response.destroy();
        else response.writeHead(400).end();
      }),
    ),
  );
