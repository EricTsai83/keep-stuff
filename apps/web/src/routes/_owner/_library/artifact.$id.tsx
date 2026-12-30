import { createFileRoute } from "@tanstack/react-router";
import { itemIn, shownIn } from "../../../library.ts";
import { select } from "../../../selection.ts";

export const Route = createFileRoute("/_owner/_library/artifact/$id")({
  validateSearch: shownIn,
  params: { parse: itemIn },
  onEnter: ({ params }) => select(params.id),
  onStay: ({ params }) => select(params.id),
});
