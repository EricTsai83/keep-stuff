import { createFileRoute, redirect } from "@tanstack/react-router";
import { HOME } from "../addresses.ts";

/** The address of the home page in v0.6. Links to it may be anywhere. */
export const Route = createFileRoute("/welcome")({
  beforeLoad: () => {
    throw redirect({ href: HOME, replace: true });
  },
});
