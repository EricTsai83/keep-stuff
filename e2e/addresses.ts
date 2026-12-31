import { takePorts } from "./ports.ts";

const first = await takePorts();

/** The management UI and the share pages. HTTPS as in production, because browsers care. */
export const SITE_ORIGIN = `https://localhost:${first}`;
/** Author-made pages run on a host of their own. */
export const CONTENT_ORIGIN = `https://127.0.0.1:${first + 1}`;
/** A second, empty installation in maintenance mode, for restoring a backup into. */
export const RESTORE_ORIGIN = `https://localhost:${first + 2}`;
/** Only the website asks these. */
export const API_PORT = first + 3;
export const RESTORE_API_PORT = first + 4;
