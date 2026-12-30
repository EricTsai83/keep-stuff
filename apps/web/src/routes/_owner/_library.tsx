import { createFileRoute } from "@tanstack/react-router";
import { Library } from "../../pages/library.tsx";

/** One page for the list and for an item in it, so the list stays as it is when another one opens. */
export const Route = createFileRoute("/_owner/_library")({ component: Library });
