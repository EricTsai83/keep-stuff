import type { PublicList } from "@keepstuff/core";
import { createFileRoute } from "@tanstack/react-router";
import { Explore } from "../../pages/explore.tsx";
import { Unavailable } from "../../pages/problems.tsx";
import { readPublic } from "../../read-public.ts";

const TITLE = "Public list · KeepStuff";
const DESCRIPTION = "Pages worth keeping, made with AI.";

export const Route = createFileRoute("/explore/")({
  // A field has one line. It would drop the breaks, and join the words around them.
  validateSearch: ({ q }: Record<string, unknown>): { q?: string } =>
    q ? { q: String(q).replace(/[\r\n]+/g, " ") } : {},
  loader: () => readPublic<PublicList>("/explore/index.json"),
  // Looking for something changes the address, but not the list.
  staleTime: Number.POSITIVE_INFINITY,
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
    ],
    links: [{ rel: "alternate", type: "application/json", href: "/explore/index.json" }],
  }),
  component: Page,
});

function Page() {
  const { data, outage } = Route.useLoaderData();
  const { q = "" } = Route.useSearch();
  const navigate = Route.useNavigate();
  if (outage) return <Unavailable outage={outage} />;
  // Kept in the address, so that the way back leads to what was found.
  const remember = (q: string) => navigate({ search: q ? { q } : {}, replace: true });
  return (
    <Explore description={DESCRIPTION} items={data.items} initialQuery={q} onQuery={remember} />
  );
}
