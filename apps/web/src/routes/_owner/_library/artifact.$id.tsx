import { createFileRoute } from "@tanstack/react-router";
import { shownIn } from "../../../library.ts";
import { select } from "../../../selection.ts";

export const Route = createFileRoute("/_owner/_library/artifact/$id")({
  validateSearch: shownIn,
  beforeLoad: ({ params }) => select(params.id),
});
