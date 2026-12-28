import { spawn } from "node:child_process";
import * as Effect from "effect/Effect";

/** Starts the browser on its own, so it stays open when this command ends. */
export const openBrowser = (url: string) =>
  Effect.sync(() => {
    const command = { darwin: "open", win32: "explorer" }[process.platform as string] ?? "xdg-open";
    const child = spawn(command, [url], { stdio: "ignore", detached: true });
    child.on("error", () => {}); // The URL is printed as well.
    child.unref();
  });
