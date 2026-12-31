// Stores the production secrets. Run it once, before the first release. Running it again replaces
// the preview key, which only ends the previews that are open at that moment.
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { type AppName, requireSettings, run } from "./production.ts";

requireSettings();
const prompt = createInterface({ input: process.stdin, output: process.stdout });
const OWNER_EMAIL = (
  await prompt.question("Email of the Google account you sign in with: ")
).trim();
prompt.close();
if (!/^\S+@\S+\.\S+$/.test(OWNER_EMAIL)) {
  console.error("That is not an email address");
  process.exit(1);
}

// One Worker signs preview links and the other checks them, so both need the same key.
const PREVIEW_SIGNING_KEY = randomBytes(32).toString("base64url");
store("content", { PREVIEW_SIGNING_KEY });
store("api", { PREVIEW_SIGNING_KEY, OWNER_EMAIL });

/** Sends the values through stdin, which keeps them out of files and process lists. */
function store(app: AppName, secrets: Record<string, string>): void {
  run(app, "wrangler", ["secret", "bulk", "--env", "production"], JSON.stringify(secrets));
}
