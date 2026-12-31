import { createFileRoute, redirect } from "@tanstack/react-router";
import { DASHBOARD } from "../addresses.ts";

/** Where public pages led the owner in v0.6. Some may still be open. */
export const Route = createFileRoute("/manage")({
  beforeLoad: () => {
    throw redirect({ href: DASHBOARD, replace: true });
  },
});
