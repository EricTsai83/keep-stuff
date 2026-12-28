import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { ApiClient } from "../api-client.ts";
import { loadConnection, saveConnection } from "../credentials.ts";
import { openBrowser } from "../open-browser.ts";
import { printResult, progress } from "../output.ts";

export async function loginCommand(options: { url: string; json: boolean }) {
  progress(`Create a token at ${new URL("/settings", options.url)}`);
  const connection = { url: options.url, token: await readSecret("API token: ") };
  await new ApiClient(connection).listItems({ limit: "1" }); // Proves the token works.
  await saveConnection(connection);
  printResult(options.json, { ok: true, url: options.url }, `Connected to ${options.url}`);
}

export async function manageCommand(options: { json: boolean }) {
  const { url } = await loadConnection();
  openBrowser(url);
  printResult(options.json, { ok: true, url }, url);
}

/** Asks without echoing what is typed. Also accepts a piped value. */
async function readSecret(question: string): Promise<string> {
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  process.stderr.write(question);
  const lines = createInterface({
    input: process.stdin,
    output: silent,
    terminal: process.stdin.isTTY,
  });
  try {
    return (await lines.question("")).trim();
  } finally {
    lines.close();
    process.stderr.write("\n");
  }
}
