import { availableParallelism, loadavg } from "node:os";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { runs } from "./ports.ts";

/**
 * Says how busy the computer was when tests failed. A test that ran out of time because of that looks
 * like one that found a mistake.
 */
export default class Busy implements Reporter {
  #load = 0;
  #others = 0;
  readonly #asking: Promise<void>[] = [];

  onTestEnd(test: TestCase, { status }: TestResult) {
    if (status === "skipped" || status === test.expectedStatus) return;
    this.#load = Math.max(this.#load, loadavg()[0] ?? 0);
    const count = async () => {
      this.#others = Math.max(this.#others, (await runs()).length - 1);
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
  }

  printsToStdio() {
    return false;
  }
}
