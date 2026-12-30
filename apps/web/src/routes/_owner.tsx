import { createFileRoute } from "@tanstack/react-router";
import { App } from "../app.tsx";
import { ownerOnly } from "../owner-only.ts";

/** Everything in this folder is for the owner, and runs in the browser alone. */
export const Route = createFileRoute("/_owner")({
  ssr: false,
  server: { middleware: [ownerOnly] },
  component: App,
});
