// Loaded ahead of a server, it makes that process wait 120 times as fast, so a poll every half second comes
// every few milliseconds. With `FAST_CLOCK_SINCE` its clock and the times of files run along, so two minutes
// take one second. That leaves a busy PC no time to spare, so it's not for tests of who comes first.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const SPEED = 120;
const realNow = Date.now;
export const fastNow = (since, at = realNow()) => since + (at - since) * SPEED;

if (process.env.FAST_TIMERS) {
  const { setTimeout: later } = globalThis;
  globalThis.setTimeout = (run, ms, ...args) => later(run, ms / SPEED, ...args);
}
if (process.env.FAST_CLOCK_SINCE) {
  const since = Number(process.env.FAST_CLOCK_SINCE);
  const { statSync } = fs;
  Date.now = () => fastNow(since);
  fs.statSync = (...args) => {
    const stat = statSync(...args);
    return Object.assign(stat, { mtimeMs: fastNow(since, stat.mtimeMs) });
  };
  syncBuiltinESMExports();
}
