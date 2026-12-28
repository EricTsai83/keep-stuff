import { createReadStream } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ENTRY_FILE, siteMediaType, workHeaders } from "@keepstuff/core";
import { readSite } from "./local-files.ts";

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
      // Read again for every request, so a reload shows the latest edit. The lookup only finds
      // files that would be published, which keeps everything else on the disk out of reach.
      const file = (await readSite(input)).files.find((candidate) => candidate.path === path);
      if (!file) {
        response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
        return;
      }
      const baseUrl = `http://${request.headers.host}/`;
      const headers = workHeaders(siteMediaType(path) ?? "application/octet-stream", { baseUrl });
      headers.set("Cache-Control", "no-store");
      response.writeHead(200, Object.fromEntries(headers));
      createReadStream(file.absolutePath).pipe(response);
    } catch {
      response.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const { port: actualPort } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${actualPort}/`, server };
}
