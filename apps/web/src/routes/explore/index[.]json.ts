import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { ask } from "../../services.ts";

/** The public list for programs. */
export const Route = createFileRoute("/explore/index.json")({
  server: { handlers: { ANY: ({ request }) => ask(env.CONTENT, request) } },
});
