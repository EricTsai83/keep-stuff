import { createFileRoute } from "@tanstack/react-router";
import { DASHBOARD } from "../addresses.ts";
import { neverFramed } from "../owner-only.ts";
import { SignIn } from "../pages/sign-in.tsx";
import { trialState } from "../read-public.ts";

/** For people who are not signed in. The API Worker decides who may be. */
export const Route = createFileRoute("/sign-in")({
  validateSearch: ({ to, error }: Record<string, unknown>) => ({
    to: to ? String(to) : undefined,
    error: error ? String(error) : undefined,
  }),
  server: { middleware: [neverFramed] },
  loader: async () => ({ trial: await trialState() }),
  staleTime: Number.POSITIVE_INFINITY,
  head: () => ({
    meta: [{ title: "Sign in · KeepStuff" }, { name: "robots", content: "noindex" }],
  }),
  component: Page,
});

function Page() {
  const { to = DASHBOARD, error } = Route.useSearch();
  const { trial } = Route.useLoaderData();
  return <SignIn to={to} error={error} trial={trial} />;
}
