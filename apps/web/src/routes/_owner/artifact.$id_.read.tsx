import { createFileRoute } from "@tanstack/react-router";
import { itemIn, shownIn } from "../../library.ts";
import { Reader } from "../../pages/reader.tsx";
import { select } from "../../selection.ts";

export const Route = createFileRoute("/_owner/artifact/$id_/read")({
  validateSearch: shownIn,
  params: { parse: itemIn },
  onEnter: ({ params }) => select(params.id),
  onStay: ({ params }) => select(params.id),
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  const { version = null } = Route.useSearch();
  return <Reader key={id} id={id} version={version} />;
}
