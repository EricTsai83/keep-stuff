import { createFileRoute } from "@tanstack/react-router";
import { Settings } from "../../pages/settings.tsx";

export const Route = createFileRoute("/_owner/settings")({ component: Settings });
