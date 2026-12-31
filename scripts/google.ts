// Lets the owner sign in with Google in KeepStuff itself. Stores what docs/operations.md says how to
// get. Running it again replaces the key of all sign-ins, so everybody has to sign in once more.
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { requireSettings, run } from "./production.ts";

requireSettings();
const GOOGLE_CLIENT_ID = await ask("Google client ID: ");
if (!GOOGLE_CLIENT_ID.endsWith(".apps.googleusercontent.com")) {
  console.error('That is not a client ID. It ends in ".apps.googleusercontent.com"');
  process.exit(1);
}
const GOOGLE_CLIENT_SECRET = await ask("Google client secret (not shown): ", true);
if (!GOOGLE_CLIENT_SECRET) {
  console.error("The client secret is missing");
  process.exit(1);
}
const SIGN_IN_SECRET = randomBytes(32).toString("base64url");
const secrets = { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SIGN_IN_SECRET };
// Through stdin, which keeps them out of files and process lists.
run("api", "wrangler", ["secret", "bulk", "--env", "production"], JSON.stringify(secrets));

async function ask(question: string, isHidden = false): Promise<string> {
  process.stdout.write(question);
  // The terminal shows what is typed because readline writes it.
  const output = isHidden ? new Writable({ write: (_, __, done) => done() }) : process.stdout;
  const prompt = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  const answer = (await prompt.question("")).trim();
  prompt.close();
  if (isHidden) process.stdout.write("\n");
  return answer;
}
