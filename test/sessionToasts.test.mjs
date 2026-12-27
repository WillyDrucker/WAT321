// Which finished Claude turns raise a toast, by the session they were in and by the app it runs in.
import { ClaudeWindow } from "./support/claudeWindow.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

test("another tab's turn does, and none of Claude Desktop's or of a run in a folder below", (t) => {
  const w = new ClaudeWindow("toasts");
  w.start("own", { typed: 60 }).prompt("own", 60).reply("own", 90_000, 50);
  w.start("tab", { typed: 900 }).prompt("tab", 900).tool("tab", 40_000, 2);
  w.start("desk", { app: "claude-desktop", typed: 90 }).prompt("desk", 90).tool("desk", 10_000, 2);
  w.start("run", { at: join(w.folder, "TEMP", "x") }).prompt("run", 9).tool("run", 10_000, 2);
  w.open(t).look();
  for (const id of ["tab", "desk", "run"]) w.result(id).reply(id, 41_000);
  w.look();
  w.look();
  assert.deepEqual(["tab", "desk", "run"].map((id) => w.toasted(id)), [1, 0, 0]);
});

test("Claude Desktop's own turn never does, not even when it closes with it", (t) => {
  const w = new ClaudeWindow("desktop");
  w.start("desk", { app: "claude-desktop", typed: 20 }).prompt("desk", 20).tool("desk", 10_000, 2).open(t).look();
  w.result("desk").reply("desk", 12_000);
  assert.deepEqual([w.look().tokens, w.toasted("desk")], [12_000, 0]);
  w.result("desk").reply("desk", 13_000).exit("desk");
  w.service.transcripts.noteChange();
  const { source, tokens } = w.look();
  assert.deepEqual([source, tokens, w.toasted("desk")], ["lastKnown", 13_000, 0]);
  w.start("ed", { typed: 0 }).prompt("ed");
  w.look();
  w.reply("ed", 30_000);
  w.look();
  assert.equal(w.toasted("ed"), 1, "the editor's session after it");
});

test("the editor's session does when it closes with its turn, and so does one below that's followed", (t) => {
  const w = new ClaudeWindow("closing");
  w.start("ed", { typed: 20 }).prompt("ed", 20).tool("ed", 10_000, 2).open(t).look();
  w.result("ed").reply("ed", 12_000).exit("ed");
  w.service.transcripts.noteChange();
  w.look();
  assert.equal(w.toasted("ed"), 1);
  const below = new ClaudeWindow("below");
  below.start("sub", { app: "cli", at: join(below.folder, "app"), typed: 20 }).prompt("sub", 20).tool("sub", 10_000, 2).open(t).look();
  below.result("sub").reply("sub", 12_000);
  below.look();
  assert.equal(below.toasted("sub"), 1);
});

test("another session's turn does while the followed one still waits, with its own time and text", (t) => {
  const w = new ClaudeWindow("waiting");
  w.start("a", { typed: 1 }).prompt("a", 1);
  w.start("b", { typed: 30 }).prompt("b", 30).open(t);
  assert.equal(w.look().status, "waiting");
  w.reply("b", 5_000);
  w.look();
  const [toast] = w.toasts;
  assert.deepEqual([w.toasts.length, toast.sessionId, toast.responsePreview, toast.sessionTitle], [1, "b", "done", "title of b"]);
  assert.ok(Date.now() - toast.completionMs < 5_000);
});
