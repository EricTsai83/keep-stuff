import { execFile, spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";

const ASLEEP = 'ObjC.import("CoreGraphics"); $.CGDisplayIsAsleep($.CGMainDisplayID())';

/** On a Mac with its screen off, clicks in WebKit land somewhere else until it is on again. */
export async function screenIsOff(): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  const asked = promisify(execFile)("osascript", ["-l", "JavaScript", "-e", ASLEEP]);
  return asked.then(
    ({ stdout }) => stdout.trim() === "1",
    () => false,
  );
}

/** Turns the screen of a Mac on, and keeps it on until the tests have ended. */
export default async function keepScreenOn() {
  if (process.platform !== "darwin") return;
  // It also ends with this process, so an interrupted run does not keep the screen on.
  const awake = spawn("caffeinate", ["-du", "-w", String(process.pid)], { stdio: "ignore" });
  awake.on("error", () => {});
  // With a closed lid and no other screen it stays dark. The report says so if tests fail because of it.
  for (let tries = 0; tries < 20 && (await screenIsOff()); tries++) await wait(250);
  return () => {
    awake.kill();
  };
}
