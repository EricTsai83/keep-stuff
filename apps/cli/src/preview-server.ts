import { open } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";
import { ENTRY_FILE, siteMediaType, workHeaders } from "@keepstuff/core";
import { findSite } from "./local-files.ts";

/** Serves a local page with the same restrictions it will have once published. */
export async function startPreview(
  input: string,
  port = 0,
): Promise<{ url: string; server: Server }> {
  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url ?? "/", "http://localhost");
      const requested = decodeURIComponent(pathname.slice(1));
      const path = requested === "" || requested.endsWith("/") ? requested + ENTRY_FILE : requested;
      // Listed again for every request, so a reload shows the latest edit. The lookup only finds
      // files that would be published, which keeps everything else on the disk out of reach.
      const file = (await findSite(input)).files.find((candidate) => candidate.path === path);
      if (!file) {
        response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
        return;
      }
      const baseUrl = `http://${request.headers.host}/`;
      const headers = workHeaders(siteMediaType(path) ?? "application/octet-stream", { baseUrl });
      headers.set("Cache-Control", "no-store");
      const content = await open(file.absolutePath); // Fails before an answer has begun.
      response.writeHead(200, Object.fromEntries(headers));
      await pipeline(content.createReadStream(), response);
    } catch {
      // The file cannot be read, or the browser left before it got everything.
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const { port: actualPort } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${actualPort}/`, server };
}
