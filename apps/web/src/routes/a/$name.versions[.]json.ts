import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { ask } from "../../services.ts";

/** Open share pages ask here for new versions, and the CLI after it has published one. */
export const Route = createFileRoute("/a/$name/versions.json")({
  server: { handlers: { ANY: ({ request }) => ask(env.CONTENT, request) } },
});
