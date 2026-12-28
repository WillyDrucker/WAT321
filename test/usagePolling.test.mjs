// When the usage bars ask the provider: windows share one answer, all of them wait out a 429 that any
// of them got, and a start never shows a reading that may be another account's.
import { home } from "./support/extensionHost.mjs";
import { claudePayload, codexLimit, codexPayload, FIVE_HOURS, holdRequests, SEVEN_DAYS, settle, signIn } from "./support/usage.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { ClaudeUsageService } from "../out/usage/claude/claudeUsageService.js";
import { CodexUsageService } from "../out/usage/codex/codexUsageService.js";
import { HttpError } from "../out/usage/service/httpClient.js";

const MINUTE = 60_000;
/** Longer than the wait before the first request. */
const START = 4_000;
const CACHE = join(home, ".wat321", "claude-usage.cache.json");
const CLAIM = join(home, ".wat321", "claude-usage.claim");

const cached = (state, ageMs) => {
  mkdirSync(dirname(CACHE), { recursive: true });
  writeFileSync(CACHE, JSON.stringify({ timestamp: Date.now() - ageMs, state }));
};
const okState = (used = 40, ageMs = 0) => ({ status: "ok", data: claudePayload(used), fetchedAt: Date.now() - ageMs });
const park = (waitMs, ageMs, isColdStart = false) => ({ status: "rate-limited", retryAfterMs: waitMs, rateLimitedAt: Date.now() - ageMs, isColdStart });
const tooMany = (waitMs) => new HttpError(429, "", waitMs);

beforeEach((t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.UTC(2026, 5, 15, 16, 20) });
  signIn();
});

/** A started service, its requests, and `pass` to let time go by. */
function start(t, Service = ClaudeUsageService, activeAt = () => null) {
  const requests = holdRequests(t);
  const service = new Service();
  service.setActivityProbe(activeAt);
  service.start();
  t.after(() => service.dispose());
  const pass = async (ms) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  const answer = async (how, value) => {
    requests.shift()[how](value);
    await settle();
  };
  return { service, requests, pass, answer };
}

describe("a start", () => {
  test("shows what another window fetched just now, and asks nobody", async (t) => {
    cached(okState(55), MINUTE);
    const { service, requests, pass } = start(t);
    assert.equal(service.getState().data.five_hour.utilization, 55);
    await pass(START);
    assert.equal(requests.length, 0);
  });

  test("shows nothing older, and asks within seconds", async (t) => {
    cached(okState(55), 10 * MINUTE);
    const { service, requests, pass, answer } = start(t);
    assert.equal(service.getState().status, "loading");
    await pass(START);
    assert.equal(requests.length, 1);
    await answer("resolve", claudePayload(12));
    assert.equal(service.getState().data.five_hour.utilization, 12);
  });

  test("waits for the window that's asking, then shows its answer", async (t) => {
    mkdirSync(dirname(CLAIM), { recursive: true });
    writeFileSync(CLAIM, JSON.stringify({ acquiredAt: Date.now(), pid: process.ppid, host: hostname(), owner: "another window" }));
    cached(okState(55), 10 * MINUTE);
    const { service, requests, pass } = start(t);
    await pass(START);
    assert.equal(service.getState().status, "loading", "an old reading isn't taken over meanwhile");
    cached(okState(12), 0);
    await pass(16_000);
    assert.equal(service.getState().data?.five_hour.utilization, 12);
    assert.equal(requests.length, 0);
  });
});

describe("a pause the provider asked for", () => {
  test("holds every request until it's over", async (t) => {
    const { service, requests, pass, answer } = start(t, ClaudeUsageService, () => Date.now() - 1_000);
    await pass(START);
    await answer("reject", tooMany(10 * MINUTE));
    assert.equal(service.getState().status, "rate-limited");
    service.setActivityProbe(() => null);
    rmSync(CACHE);
    for (let i = 0; i < 9; i++) await pass(MINUTE);
    void service.fetchCycle.run(true);
    await settle();
    assert.equal(requests.length, 0);
    await pass(MINUTE + 2_000);
    assert.equal(requests.length, 1, "and asks right after");
  });

  test("of a second isn't taken at its word, or we'd ask a busy server without end", async (t) => {
    const { requests, pass, answer } = start(t, ClaudeUsageService, () => Date.now() - 1_000);
    await pass(START);
    await answer("reject", tooMany(1_000));
    for (let i = 0; i < 11; i++) await pass(10_000);
    assert.equal(requests.length, 0);
    await pass(15_000);
    assert.equal(requests.length, 1, "with the next poll");
  });

  test("holds them when another window got it, however old its note is", async (t) => {
    const { service, requests, pass, answer } = start(t);
    await pass(START);
    await answer("reject", new Error("HTTP 500"));
    cached(park(10 * MINUTE, 3 * MINUTE), 3 * MINUTE);
    void service.fetchCycle.run(true);
    await settle();
    assert.equal(requests.length, 0);
    assert.equal(service.getState().status, "rate-limited");
  });

  test("ends early once the user works again", async (t) => {
    let activeAt = null;
    const { service, requests, pass, answer } = start(t, ClaudeUsageService, () => activeAt);
    activeAt = Date.now();
    await pass(START);
    await answer("reject", tooMany(10 * MINUTE));
    activeAt = null;
    await pass(3 * MINUTE);
    assert.equal(requests.length, 0);
    activeAt = Date.now() + MINUTE;
    await pass(MINUTE);
    assert.equal(requests.length, 1, "though the pause is still on the shared note");
    await answer("resolve", claudePayload());
    assert.equal(service.getState().status, "ok");
  });

  test("on a cold start holds nothing back, since the next prompt clears it", async (t) => {
    cached(park(10 * MINUTE, 3 * MINUTE, true), 3 * MINUTE);
    const { requests, pass } = start(t);
    await pass(START);
    assert.equal(requests.length, 1);
  });

  test("doesn't slow down a window that goes on with another one's answers", async (t) => {
    const { service, requests, pass, answer } = start(t, ClaudeUsageService, () => Date.now() - 1_000);
    await pass(START);
    await answer("reject", tooMany(14 * MINUTE));
    service.setActivityProbe(() => null);
    for (const used of [12, 34, 56]) {
      await pass(MINUTE);
      cached(okState(used), 0);
      await pass(MINUTE + 3_000);
      assert.equal(service.getState().data?.five_hour.utilization, used);
    }
    assert.equal(requests.length, 0);
  });
});

test("a network that's gone shows on the second try, half a minute later, and is tried on", async (t) => {
  const { service, requests, pass, answer } = start(t);
  // The code tells. The second one is an answer that broke off, and says no more than that.
  const fail = (message, code) => answer("reject", Object.assign(new Error(message), { code }));
  await pass(START);
  await fail("getaddrinfo ENOTFOUND api.example", "ENOTFOUND");
  assert.equal(service.getState().status, "loading");
  await pass(32_000);
  await fail("aborted", "ECONNRESET");
  assert.equal(service.getState().status, "offline");
  await pass(32_000);
  assert.equal(requests.length, 1);
  await answer("resolve", claudePayload(12));
  assert.equal(service.getState().status, "ok");
});

test("another window's failures are taken over for a quarter of an hour, and then it asks itself", async (t) => {
  const { service, requests, pass } = start(t);
  const failing = async (minutes) => {
    for (let i = 0; i < minutes * 4; i++) {
      cached({ status: "offline", message: "ENOTFOUND" }, 0);
      await pass(MINUTE / 4);
    }
  };
  cached({ status: "offline", message: "ENOTFOUND" }, 0);
  await failing(14);
  assert.equal(service.getState().status, "offline");
  assert.equal(requests.length, 0);
  await failing(2);
  assert.equal(requests.length, 1);
});

test("the last good numbers stay through a 429 while the user is away", async (t) => {
  const { service, pass, answer } = start(t);
  await pass(START);
  await answer("resolve", claudePayload(33));
  await pass(3 * MINUTE);
  await answer("reject", tooMany(10 * MINUTE));
  assert.equal(service.getState().data?.five_hour.utilization, 33);
});

test("a closed window shares neither an answer nor an error that comes late", async (t) => {
  for (const [how, value] of [["resolve", claudePayload()], ["reject", tooMany(MINUTE)]]) {
    signIn();
    const { service, pass, answer } = start(t);
    await pass(START);
    service.dispose();
    await answer(how, value);
    assert.equal(existsSync(CACHE), false);
    t.mock.restoreAll();
  }
});

test("the same numbers fetched again still reach the bars, with their new time", async (t) => {
  const { service, pass, answer } = start(t);
  const times = [];
  service.subscribe((state) => state.status === "ok" && times.push(state.fetchedAt));
  const payload = claudePayload();
  await pass(START);
  await answer("resolve", payload);
  await pass(3 * MINUTE);
  await answer("resolve", structuredClone(payload));
  assert.equal(times.length, 2);
});

test("signing out shows, and is shared", async (t) => {
  rmSync(join(home, ".claude", ".credentials.json"));
  const { service, pass } = start(t);
  await pass(START);
  assert.equal(service.getState().status, "no-auth");
  assert.equal(JSON.parse(readFileSync(CACHE, "utf8")).state.status, "no-auth");
});

test("a shared note nobody can use is passed over", async (t) => {
  const notes = {
    "no time": (now, good) => ({ state: good }),
    "time as text": (now, good) => ({ timestamp: String(now), state: good }),
    "time in the future": (now, good) => ({ timestamp: now + 2 * MINUTE, state: good }),
    "unknown status": (now) => ({ timestamp: now, state: { status: "bogus" } }),
    "pause without numbers": (now) => ({ timestamp: now, state: { status: "rate-limited" } }),
    "error without a message": (now) => ({ timestamp: now, state: { status: "error" } }),
    "numbers without their time": (now, good) => ({ timestamp: now, state: { ...good, fetchedAt: null } }),
    "numbers as text": (now, good) => ({ timestamp: now, state: { ...good, data: { five_hour: { utilization: "12", resets_at: "x" } } } }),
  };
  for (const [what, note] of Object.entries(notes)) {
    signIn();
    mkdirSync(dirname(CACHE), { recursive: true });
    writeFileSync(CACHE, JSON.stringify(note(Date.now(), okState())));
    const { service, requests, pass } = start(t);
    assert.equal(service.getState().status, "loading", what);
    await pass(70_000);
    assert.equal(requests.length, 1, what);
    service.dispose();
    t.mock.restoreAll();
  }
});

test("what's shared is only what's shown, without the account's owner", async (t) => {
  const { pass, answer } = start(t, CodexUsageService);
  await pass(START);
  const whole = codexPayload(codexLimit(10, FIVE_HOURS), codexLimit(20, SEVEN_DAYS));
  await answer("resolve", { ...whole, user_id: "user-1", account_id: "account-1", email: "somebody@example.com" });
  const shared = readFileSync(join(home, ".wat321", "codex-usage.cache.json"), "utf8");
  assert.equal(JSON.parse(shared).state.data.rate_limit.secondary_window.used_percent, 20);
  assert.doesNotMatch(shared, /user-1|account-1|example\.com/);
});

test("a limit whose time hasn't started is a good answer", async (t) => {
  const { service, pass, answer } = start(t);
  await pass(START);
  await answer("resolve", { ...claudePayload(), five_hour: { utilization: 0, resets_at: null } });
  assert.deepEqual(service.getState().data.five_hour, { utilization: 0, resets_at: null });
});

test("a Codex limit that can't be read counts as none, and the rest is kept", async (t) => {
  const { service, pass, answer } = start(t, CodexUsageService);
  await pass(START);
  await answer("resolve", codexPayload({ ...codexLimit(0, FIVE_HOURS), used_percent: null }, codexLimit(20, SEVEN_DAYS)));
  const { primary_window, secondary_window } = service.getState().data.rate_limit;
  assert.equal(primary_window, null);
  assert.equal(secondary_window.used_percent, 20);
});
