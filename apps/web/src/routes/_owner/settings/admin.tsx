import { createFileRoute } from "@tanstack/react-router";
import { Admin } from "../../../pages/settings.tsx";

export const Route = createFileRoute("/_owner/settings/admin")({ component: Admin });
