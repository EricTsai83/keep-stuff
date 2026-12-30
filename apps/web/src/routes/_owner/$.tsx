import { createFileRoute } from "@tanstack/react-router";
import { Unknown } from "../../pages/unknown.tsx";

export const Route = createFileRoute("/_owner/$")({ component: Unknown });
