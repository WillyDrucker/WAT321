// The banner that flashes for a rebuilt prompt cache: red for one nobody asked for, yellow after a
// compaction, and nothing for what's normal.
import "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { CacheBanner } from "../out/sessionTokens/widget/cacheBanner.js";

const NOW = Date.UTC(2026, 5, 15);
let banner;
beforeEach((t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  banner = new CacheBanner();
});
const word = () => /MISS|LOAD/.exec(banner.textAt(Date.now()) ?? "")?.[0] ?? null;

/** Shows an answer that wrote and read this many cache tokens, and says what flashes. */
function turn(sessionId, written, read, lastCompactAt = null, output = 10) {
  const usage = { input: 0, cacheCreation: written, cacheRead: read, output };
  banner.observe({ sessionId, lastCompactAt, claudeTurn: { usage } });
  return word();
}
function codexTurn(sessionId, lastCompactAt) {
  banner.observe({ sessionId, lastCompactAt });
  return word();
}

test("a rebuild nobody asked for is a MISS, for two seconds", (t) => {
  assert.equal(turn("a", 0, 50_000), null);
  assert.equal(turn("a", 40_000, 1_000), "MISS");
  t.mock.timers.tick(2_000);
  assert.equal(turn("a", 40_000, 1_000), null, "the same turn again");
  assert.equal(turn("a", 6_000, 50_000), null, "a long paste");
});

test("the rebuild after a compaction is a LOAD, and the one after that a MISS", (t) => {
  turn("a", 0, 50_000);
  assert.equal(turn("a", 20_000, 30_000, NOW), "LOAD");
  t.mock.timers.tick(2_000);
  assert.equal(turn("a", 40_000, 1_000, NOW), "MISS");
  assert.equal(codexTurn("codex", null), null);
  assert.equal(codexTurn("codex", NOW), "LOAD");
});

test("a session's first turn builds its cache, which is neither", () => {
  assert.equal(turn("new", 0, 0), null);
  assert.equal(turn("new", 60_000, 0), null);
  assert.equal(turn("new", 61_000, 100), "MISS");
});

test("an answer that's still being written is judged once", (t) => {
  turn("a", 0, 50_000);
  assert.equal(turn("a", 40_000, 1_000, NOW, 1), "LOAD");
  t.mock.timers.tick(2_000);
  assert.equal(turn("a", 40_000, 1_000, NOW, 900), null);
});

test("a flash and an old compaction stay with their own session", () => {
  turn("a", 0, 50_000);
  assert.equal(turn("a", 40_000, 1_000), "MISS");
  assert.equal(turn("b", 0, 60_000, NOW - 3_600_000), null);
  assert.equal(turn("b", 0, 60_001, NOW - 3_600_000), null);
});
