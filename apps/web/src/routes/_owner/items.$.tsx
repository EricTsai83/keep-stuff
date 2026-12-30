import { createFileRoute, redirect } from "@tanstack/react-router";

/** The address of an item until v0.6. Old bookmarks and conversations still use it. */
export const Route = createFileRoute("/_owner/items/$")({
  beforeLoad: ({ params, location }) => {
    throw redirect({ href: `/artifact/${params._splat}${location.searchStr}`, replace: true });
  },
});
