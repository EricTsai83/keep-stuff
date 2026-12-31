import { createFileRoute } from "@tanstack/react-router";
import { PRIVACY } from "../addresses.ts";
import { Privacy } from "../pages/privacy.tsx";
import { siteOrigin } from "../read-public.ts";

const DESCRIPTION = "What this site stores about you, for how long, and who can see it.";

/** For everybody, also while the other Workers cannot answer. It asks them for nothing. */
export const Route = createFileRoute("/privacy")({
  loader: () => ({ origin: siteOrigin() }),
  staleTime: Number.POSITIVE_INFINITY,
  head: ({ loaderData }) => ({
    meta: [{ title: "Privacy · KeepStuff" }, { name: "description", content: DESCRIPTION }],
    links: loaderData ? [{ rel: "canonical", href: loaderData.origin + PRIVACY }] : [],
  }),
  component: Privacy,
});
