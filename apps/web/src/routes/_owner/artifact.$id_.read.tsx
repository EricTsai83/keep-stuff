import { createFileRoute } from "@tanstack/react-router";
import { shownIn } from "../../library.ts";
import { Reader } from "../../pages/reader.tsx";
import { select } from "../../selection.ts";

export const Route = createFileRoute("/_owner/artifact/$id_/read")({
  validateSearch: shownIn,
  beforeLoad: ({ params }) => select(params.id),
  component: Page,
});

function Page() {
  const { id } = Route.useParams();
  const { version = null } = Route.useSearch();
  return <Reader key={id} id={id} version={version} />;
}
