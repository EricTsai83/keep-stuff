import { availableParallelism, loadavg } from "node:os";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { runs } from "./ports.ts";
import { screenIsOff } from "./screen.ts";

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
      console.log(`  The screen was off, although every run turns it on, and then clicks in WebKit miss.
  Open the lid or turn the screen on, and run those again.
`);
    }
  }

  printsToStdio() {
    return false;
  }
}
