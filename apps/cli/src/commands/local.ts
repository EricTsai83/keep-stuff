import { formatIssue, hasErrors, readPage } from "../content.ts";
import { openBrowser } from "../open-browser.ts";
import { printResult, progress } from "../output.ts";
import { startPreview } from "../preview-server.ts";

export async function validateCommand(input: string, options: { source?: string; json: boolean }) {
  const { files, issues, metadata } = await readPage(input, options.source);
  const valid = !hasErrors(issues);
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const text = [
    ...issues.map(formatIssue),
    `${valid ? "Ready to publish" : "Not ready"}: ${files.length} files, ${bytes} bytes`,
  ].join("\n");
  printResult(
    options.json,
    { ok: valid, valid, files: files.length, bytes, metadata, issues },
    text,
  );
  if (!valid) process.exitCode = 1;
}

export async function previewCommand(input: string, options: { port: number; open: boolean }) {
  const { url } = await startPreview(input, options.port);
  progress("Reload the page to see changes. Press Ctrl+C to stop.");
  process.stdout.write(`${url}\n`);
  if (options.open) openBrowser(url);
}
