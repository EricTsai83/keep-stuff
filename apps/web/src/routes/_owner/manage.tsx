import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * To the library, by way of signing in if need be. The library's own address leads everybody else to
 * the welcome page, where the owner would go round in circles once a sign-in has expired.
 */
export const Route = createFileRoute("/_owner/manage")({
  beforeLoad: () => {
    throw redirect({ href: "/", replace: true });
  },
});
