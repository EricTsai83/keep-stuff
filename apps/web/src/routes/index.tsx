import { createFileRoute } from "@tanstack/react-router";
import { HOME } from "../addresses.ts";
import { homeForStrangers } from "../owner-only.ts";
import { Home } from "../pages/home.tsx";
import { previewOf } from "../preview.ts";
import { siteOrigin, trialState } from "../read-public.ts";

const TITLE = "KeepStuff: keep what AI makes for you";
const DESCRIPTION =
  "Turn AI-made HTML tutorials, diagrams and prototypes into pages you can share, embed and revisit. Open source, on your own Cloudflare account.";

/** What KeepStuff is, for everybody who is not signed in. */
export const Route = createFileRoute("/")({
  server: { middleware: [homeForStrangers] },
  loader: async () => ({ origin: siteOrigin(), trial: await trialState() }),
  staleTime: Number.POSITIVE_INFINITY,
  head: ({ loaderData }) => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      ...previewOf(loaderData?.origin),
    ],
    links: loaderData ? [{ rel: "canonical", href: loaderData.origin + HOME }] : [],
  }),
  component: Page,
});

function Page() {
  return <Home canTry={Route.useLoaderData().trial === "open"} />;
}
