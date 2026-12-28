// What the Claude item reads of its session's file, and when: once for each write, all of a large one, and
// again when a setting moved the point where it compacts.
import { home } from "./support/extensionHost.mjs";
import { claudeSettings, compaction } from "./support/claudeSessions.mjs";
import { ClaudeWindow } from "./support/claudeWindow.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const readers = createRequire(import.meta.url)("../out/engine/fs/fileReaders.js");

test("a file is read once for each write, and otherwise not at all", (t) => {
  const w = new ClaudeWindow("reads");
  for (const [i, id] of ["a", "b", "c"].entries()) w.start(id, { typed: 60 + i }).prompt(id, 60).reply(id, 1_000, 50 + i);
  w.open(t);
  assert.equal(w.look().id, "a");
  const read = t.mock.method(readers, "readNewTail");
  const reads = () => [w.look(), read.mock.callCount(), read.mock.resetCalls()][1];
  assert.equal(reads(), 0);
  w.reply("a", 2_000, 1);
  assert.equal(reads(), 1);
  const { lastActiveAt } = w.look().session;
  w.service.readAgain();
  assert.equal(reads(), 1, "though nothing was written");
  assert.equal(w.look().session.lastActiveAt, lastActiveAt, "and that's no sign of life");
});

test("a compaction shows, though Claude Code writes a megabyte of files after it", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const w = new ClaudeWindow("compacted");
  const answer = (written, id) => w.reply("s", 60_000, 0, { written, id });
  w.start("s", { typed: 60 }).prompt("s", 60).reply("s", 380_000, 50, { id: "m1" }).open(t).look();
  t.mock.timers.tick(60_000);
  w.write("s", 0, compaction(Date.now(), { attached: 1_000_000 }));
  assert.equal(w.look().tokens, 380_000);
  assert.equal(w.item.text, "$(claude) 🟧🟧🟧🟧🟧 100%");
  t.mock.timers.tick(5_000);
  answer(20_000, "m2");
  w.look();
  assert.match(w.item.text, /🟡LOAD🟡/);
  assert.match(w.tooltip(), /LOAD - post-compact rebuild \(this turn\)/);
  t.mock.timers.tick(5_000);
  // The rest of the same answer, and then another one.
  answer(20_000, "m2");
  w.look();
  assert.doesNotMatch(w.item.text, /MISS|LOAD/);
  assert.match(w.tooltip(), /LOAD - post-compact rebuild \(this turn\)/);
  w.result("s");
  answer(100, "m3");
  w.look();
  assert.match(w.tooltip(), /LOAD - post-compact rebuild \(1 turn ago\)/);
});

test("the speed goes a while after the last word", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const w = new ClaudeWindow("speed");
  w.start("s", { typed: 60 }).prompt("s", 60).reply("s", 10_000, 0).open(t).look();
  for (const used of [10_500, 11_000, 11_500]) {
    t.mock.timers.tick(3_000);
    w.reply("s", used);
    w.look();
  }
  assert.ok(w.look().session.tokensPerSecond > 100);
  t.mock.timers.tick(11_000);
  assert.equal(w.look().session.tokensPerSecond, null);
});

test("the user's own limit counts from the moment it's set", (t) => {
  const w = new ClaudeWindow("limit");
  w.start("s", { typed: 60 }).prompt("s", 60).reply("s", 100_000, 50).open(t);
  assert.equal(w.look().session.ceiling, 367_000);
  claudeSettings({ autoCompactWindow: "200k" });
  w.service.readAgain();
  assert.equal(w.look().session.ceiling, 167_000);
  assert.match(w.tooltip(), /100k \/ 167k\n\n.* 60% used/);
});

test("the settings are still watched after something replaced their file", (t) => {
  const watched = [];
  const fs = createRequire(import.meta.url)("node:fs");
  t.mock.method(fs, "watch", (path, options, onEvent) => {
    const watcher = { path, onEvent, isOpen: true, on() {}, close: () => void (watcher.isOpen = false) };
    watched.push(watcher);
    return watcher;
  });
  const onSettings = () => watched.filter(({ path }) => path.endsWith("settings.json"));
  const w = new ClaudeWindow("replaced");
  claudeSettings({});
  w.start("s", { typed: 60 }).prompt("s", 60).reply("s", 100_000, 50).open(t).look();
  assert.equal(onSettings().length, 1);
  // On Linux and macOS the watcher stays with the file that's gone.
  onSettings()[0].onEvent("rename");
  w.look();
  assert.deepEqual(onSettings().map(({ isOpen }) => isOpen), [false, true]);
});

test("a deleted session's count goes with its file", (t) => {
  const w = new ClaudeWindow("deleted");
  w.start("s").prompt("s", 60).reply("s", 5_000, 50).exit("s").open(t);
  assert.equal(w.look().tokens, 5_000);
  rmSync(w.sessions.s.transcript);
  w.service.transcripts.noteChange();
  assert.equal(w.look().status, "no-session");
  rmSync(join(home, ".claude"), { recursive: true });
  w.look();
  assert.equal(w.item.visible, false, "without Claude Code there's no item");
});
