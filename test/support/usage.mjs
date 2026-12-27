// What both providers answer when asked for usage, and a stand-in for the network that a test answers by
// hand. Every value is made up.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { home } from "./extensionHost.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const claudePayload = (used = 40) => ({
  five_hour: { utilization: used, resets_at: new Date(Date.now() + HOUR).toISOString() },
  seven_day: { utilization: 20, resets_at: new Date(Date.now() + 3 * DAY).toISOString() },
  limits: [],
});

export const FIVE_HOURS = 18_000;
export const SEVEN_DAYS = 604_800;
/** One Codex limit: how much is used, and its length in seconds. */
export const codexLimit = (used, seconds) => ({
  used_percent: used,
  limit_window_seconds: seconds,
  reset_after_seconds: 3_600,
  reset_at: Math.round((Date.now() + HOUR) / 1000),
});
export const codexPayload = (primary, secondary, more = {}) => ({
  plan_type: "plus",
  rate_limit: { allowed: true, limit_reached: false, primary_window: primary, secondary_window: secondary },
  credits: null,
  ...more,
});

/** Both CLIs signed in, and nothing of WAT321's on disk. */
export function signIn() {
  rmSync(join(home, ".wat321"), { recursive: true, force: true });
  for (const [folder, file, content] of [
    [".claude", ".credentials.json", { claudeAiOauth: { accessToken: "example-token" } }],
    [".codex", "auth.json", { tokens: { access_token: "example-token" } }],
  ]) {
    mkdirSync(join(home, folder), { recursive: true });
    writeFileSync(join(home, folder, file), JSON.stringify(content));
  }
}

/** Holds every request until the test answers it with `resolve` or `reject`. */
export function holdRequests(t) {
  const requests = [];
  const httpClient = createRequire(import.meta.url)("../../out/usage/service/httpClient.js");
  t.mock.method(httpClient, "httpGetJson", (options) => new Promise((resolve, reject) => requests.push({ url: options.url, resolve, reject })));
  return requests;
}

/** Lets everything that waits on a settled promise run. */
export const settle = () => new Promise((done) => setImmediate(done));
