import * as Effect from "effect/Effect";
import { formatIssue, hasErrors, readPage } from "../content.ts";
import { openBrowser } from "../open-browser.ts";
import { printResult, progress } from "../output.ts";
import { startPreview } from "../preview-server.ts";

export const validateCommand = Effect.fn("validate")(function* (
  input: string,
  options: { source?: string | undefined; json: boolean },
) {
  const { files, issues, metadata } = yield* readPage(input, options.source);
  const valid = !hasErrors(issues);
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const text = [
    ...issues.map(formatIssue),
    `${valid ? "Ready to publish" : "Not ready"}: ${files.length} files, ${bytes} bytes`,
  ].join("\n");
  const result = { ok: valid, valid, files: files.length, bytes, metadata, issues };
  yield* printResult(options.json, result, text);
  if (!valid) process.exitCode = 1;
});

export const previewCommand = Effect.fn("preview")(function* (
  input: string,
  options: { port: number; open: boolean },
) {
  const url = yield* startPreview(input, options.port);
  yield* progress("Reload the page to see changes. Press Ctrl+C to stop.");
  yield* printResult(false, null, url);
  if (options.open) yield* openBrowser(url);
  return yield* Effect.never;
}, Effect.scoped);
