import { createFileRoute } from "@tanstack/react-router";
import { DASHBOARD } from "../addresses.ts";
import { neverFramed } from "../owner-only.ts";
import { SignIn } from "../pages/sign-in.tsx";

/** For people who are not signed in. The API Worker decides who may be. */
export const Route = createFileRoute("/sign-in")({
  validateSearch: ({ to, error }: Record<string, unknown>) => ({
    to: to ? String(to) : undefined,
    error: error ? String(error) : undefined,
  }),
  server: { middleware: [neverFramed] },
  head: () => ({
    meta: [{ title: "Sign in · KeepStuff" }, { name: "robots", content: "noindex" }],
  }),
  component: Page,
});

function Page() {
  const { to = DASHBOARD, error } = Route.useSearch();
  return <SignIn to={to} error={error} />;
}
