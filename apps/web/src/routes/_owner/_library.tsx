import { createFileRoute } from "@tanstack/react-router";

/**
 * One page for the list and for an item in it, so the list stays as it is when another one opens.
 * app.tsx shows it.
 */
export const Route = createFileRoute("/_owner/_library")({});
