import { createFileRoute } from "@tanstack/react-router";
import { App } from "../app.tsx";
import { Starting } from "../components/starting.tsx";
import { ownerOnly } from "../owner-only.ts";

/** Everything in this folder is for the owner, and runs in the browser alone. */
export const Route = createFileRoute("/_owner")({
  ssr: false,
  server: { middleware: [ownerOnly] },
  component: App,
  pendingComponent: Starting,
  // The router would keep it for half a second, also if the page is ready.
  pendingMinMs: 0,
});
