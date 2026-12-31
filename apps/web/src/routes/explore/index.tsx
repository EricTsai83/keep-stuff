import type { PublicList } from "@keepstuff/core";
import { createFileRoute } from "@tanstack/react-router";
import { Explore, type Sought } from "../../pages/explore.tsx";
import { Unavailable } from "../../pages/problems.tsx";
import { previewOf } from "../../preview.ts";
import { readPublic, siteOrigin } from "../../read-public.ts";

const TITLE = "Public list · KeepStuff";
const DESCRIPTION = "Pages worth keeping, made with AI.";

export const Route = createFileRoute("/explore/")({
  validateSearch: ({ q, tag }: Record<string, unknown>): Sought => ({
    // A field has one line. It would drop the breaks, and join the words around them.
    q: q ? String(q).replace(/[\r\n]+/g, " ") : undefined,
    // Said in so many words, as the router would keep an empty one.
    tag: String(tag ?? "").trim() || undefined,
  }),
  loader: async () => ({
    answer: await readPublic<PublicList>("/explore/index.json"),
    origin: siteOrigin(),
  }),
  // Looking for something changes the address, but not the list.
  staleTime: Number.POSITIVE_INFINITY,
  head: ({ loaderData }) => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      ...previewOf(loaderData?.origin),
    ],
    links: [{ rel: "alternate", type: "application/json", href: "/explore/index.json" }],
  }),
  component: Page,
});

function Page() {
  const { data, outage } = Route.useLoaderData().answer;
  const sought = Route.useSearch();
  const navigate = Route.useNavigate();
  if (outage) return <Unavailable outage={outage} />;
  // Kept in the address, so that the way back leads to what was found.
  const remember = (search: Sought) => navigate({ search, replace: true });
  return (
    <Explore description={DESCRIPTION} items={data.items} initial={sought} onChange={remember} />
  );
}
