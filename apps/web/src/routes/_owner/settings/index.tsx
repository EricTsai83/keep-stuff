import { createFileRoute } from "@tanstack/react-router";
import { Personal } from "../../../pages/settings.tsx";

export const Route = createFileRoute("/_owner/settings/")({ component: Personal });
