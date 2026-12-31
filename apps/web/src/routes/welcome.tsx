import { createFileRoute } from "@tanstack/react-router";
import { WELCOME } from "../addresses.ts";
import { Welcome } from "../pages/welcome.tsx";
import { previewOf } from "../preview.ts";
import { siteOrigin, trialState } from "../read-public.ts";

const TITLE = "KeepStuff: keep what AI makes for you";
const DESCRIPTION =
  "Turn AI-made HTML tutorials, diagrams and prototypes into pages you can share, embed and revisit. Open source, on your own Cloudflare account.";

/** Where the name of the site leads everybody but its owner. See owner-only.ts. */
export const Route = createFileRoute("/welcome")({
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
    links: loaderData ? [{ rel: "canonical", href: loaderData.origin + WELCOME }] : [],
  }),
  component: Page,
});

function Page() {
  return <Welcome canTry={Route.useLoaderData().trial === "open"} />;
}
