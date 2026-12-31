import type { SharedPage } from "@keepstuff/core";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { FileX } from "lucide-react";
import { Problem, Unavailable } from "../../pages/problems.tsx";
import { Share } from "../../pages/share.tsx";
import { readPublic } from "../../read-public.ts";

export const Route = createFileRoute("/a/$name/")({
  loader: async ({ params, location }) => {
    const answer = await readPublic<SharedPage>(
      `/a/${encodeURIComponent(params.name)}/latest.json${location.searchStr}`,
    );
    const { data } = answer;
    if (!data) return answer;
    // Links from before the key moved to the query. The address bar gets the current form.
    const { pathname, search } = new URL(data.shareUrl);
    if (location.pathname !== pathname) throw redirect({ href: pathname + search });
    return answer;
  },
  // What is new is offered, and never taken for what somebody is looking at.
  staleTime: Number.POSITIVE_INFINITY,
  headers: ({ loaderData }) =>
    loaderData?.data?.visibility === "link" ? { "X-Robots-Tag": "noindex" } : undefined,
  head: ({ loaderData }) => {
    const page = loaderData?.data;
    if (!page) return {};
    const { title, summary, shareUrl, manifestUrl } = page;
    return {
      meta: [
        { title },
        { name: "description", content: summary },
        { property: "og:title", content: title },
        { property: "og:description", content: summary },
      ],
      links: [
        { rel: "canonical", href: shareUrl },
        { rel: "alternate", type: "application/json", href: manifestUrl },
      ],
    };
  },
  component: Page,
  notFoundComponent: Missing,
});

function Page() {
  const { data, outage } = Route.useLoaderData();
  return outage ? <Unavailable outage={outage} /> : <Share page={data} />;
}

/** The same whether a page never existed, is private, or was withdrawn. */
function Missing() {
  return (
    <Problem
      icon={<FileX />}
      title="This page isn’t available"
      text="The link may be incomplete, or the author stopped sharing it. Ask them for the full link."
    />
  );
}
