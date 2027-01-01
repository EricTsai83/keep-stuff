import { execFile } from "node:child_process";
import { availableParallelism, loadavg } from "node:os";
import { promisify } from "node:util";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { runs } from "./ports.ts";

const SCREEN = 'ObjC.import("CoreGraphics"); $.CGDisplayIsAsleep($.CGMainDisplayID())';

/** On a Mac with its screen off, clicks in WebKit land somewhere else until it is on again. */
async function screenIsOff(): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  const asked = promisify(execFile)("osascript", ["-l", "JavaScript", "-e", SCREEN]);
  return asked.then(
    ({ stdout }) => stdout.trim() === "1",
    () => false,
  );
}

/**
 * Says how busy the computer was when tests failed. A test that ran out of time because of that looks
 * like one that found a mistake.
 */
export default class Busy implements Reporter {
  #load = 0;
  #others = 0;
  #dark = false;
  readonly #asking: Promise<void>[] = [];

  onTestEnd(test: TestCase, { status }: TestResult) {
    if (status === "skipped" || status === test.expectedStatus) return;
    this.#load = Math.max(this.#load, loadavg()[0] ?? 0);
    const count = async () => {
      const [found, dark] = await Promise.all([runs(), screenIsOff()]);
      this.#others = Math.max(this.#others, found.length - 1);
      this.#dark ||= dark;
    };
    this.#asking.push(count());
  }

  async onEnd({ status }: FullResult) {
    await Promise.all(this.#asking);
    if (status === "passed" || this.#asking.length === 0) return;
    console.log(`
  When tests failed, the load of this computer was up to ${this.#load.toFixed(0)} with ${availableParallelism()} cores,
  and ${this.#others} other checkouts were running browser tests. Those that only had too little time pass alone:
    pnpm exec playwright test --last-failed --workers=1
`);
    if (this.#dark) {
      console.log(`  The screen was off, and then clicks in WebKit miss. Run those again with the screen on, as with
    caffeinate -du pnpm exec playwright test --last-failed --workers=1
`);
    }
  }

  printsToStdio() {
    return false;
  }
}
