// Which Claude session the item on the status bar follows, and what it shows of one that's new.
import { home } from "./support/extensionHost.mjs";
import { prompt } from "./support/claudeSessions.mjs";
import { ClaudeWindow } from "./support/claudeWindow.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, test } from "node:test";

const DEAD_PID = spawnSync(process.execPath, ["-e", "0"]).pid;

describe("it follows", () => {
  test("the editor's session, also while Claude Desktop works in the same project", (t) => {
    const w = new ClaudeWindow("desktop-beside-editor");
    w.start("editor", { typed: 600 }).prompt("editor", 600).reply("editor", 90_000, 590);
    w.start("desktop", { app: "claude-desktop", typed: 5 }).prompt("desktop", 5).tool("desktop", 300_000, 4);
    assert.deepEqual(w.open(t).bothBusy("editor", "desktop"), { last: "editor", moves: 0 });
  });

  test("the tab the user typed into last, without jumping between two at work", (t) => {
    const w = new ClaudeWindow("two-tabs");
    w.start("a", { typed: 600 }).prompt("a", 600).tool("a", 90_000, 5);
    w.start("b", { typed: 60 }).prompt("b", 60).tool("b", 40_000, 5);
    assert.deepEqual(w.open(t).bothBusy("a", "b"), { last: "b", moves: 0 });
    w.start("a", { typed: 0 }).prompt("a");
    assert.equal(w.look().id, "a", "at the next look");
    w.result("b").tool("b", 41_000);
    assert.equal(w.look().id, "a", "while the other one goes on");
    w.exit("a");
    assert.equal(w.look().id, "b", "once that tab is closed");
  });

  test("a terminal's session the user typed into last", (t) => {
    const w = new ClaudeWindow("terminal");
    w.start("editor", { typed: 600 }).prompt("editor", 600).reply("editor", 90_000, 590);
    w.start("term", { app: "cli", typed: 20 }).prompt("term", 20).reply("term", 30_000, 10);
    assert.equal(w.open(t).look().id, "term");
  });

  test("the project's own session and never a script's or one in a folder below", (t) => {
    const w = new ClaudeWindow("runs");
    w.start("own", { typed: 900 }).prompt("own", 900).reply("own", 90_000, 880).open(t);
    w.start("below", { at: join(w.folder, "TEMP", "a"), typed: 3 }).prompt("below", 3).tool("below", 20_000, 1);
    assert.equal(w.look().id, "own");
    for (const app of ["sdk-cli", "claude-vscode"]) {
      w.start(`script-${app}`, { app }).prompt(`script-${app}`, 3).tool(`script-${app}`, 20_000, 1);
      assert.equal(w.look().id, "own", app);
    }
  });

  test("whatever there is when nothing is closer", (t) => {
    const desktop = new ClaudeWindow("only-desktop");
    desktop.start("blank").start("desktop", { app: "claude-desktop", typed: 60 }).prompt("desktop", 60).tool("desktop", 300_000, 1);
    assert.equal(desktop.open(t).look().id, "desktop", "beside an empty tab");
    const below = new ClaudeWindow("only-below");
    below.start("sub", { app: "cli", at: join(below.folder, "packages", "app"), typed: 60 }).prompt("sub", 60).reply("sub", 30_000, 50);
    assert.equal(below.open(t).look().id, "sub");
  });

  test("the last one typed into, in a window on the folder above and in one without a folder", (t) => {
    const parent = new ClaudeWindow("parent");
    parent.start("a", { at: join(parent.folder, "a"), typed: 600 }).prompt("a", 600).tool("a", 90_000, 5);
    parent.start("b", { at: join(parent.folder, "b"), typed: 60 }).prompt("b", 60).tool("b", 40_000, 5);
    assert.deepEqual(parent.open(t).bothBusy("a", "b"), { last: "b", moves: 0 });
    const bare = new ClaudeWindow("bare", { folder: "" });
    bare.start("far", { at: join(home, "work", "far"), typed: 600 }).prompt("far", 600).tool("far", 90_000, 5);
    bare.start("near", { at: join(home, "work", "near"), app: "cli", typed: 60 }).prompt("near", 60).tool("near", 40_000, 5);
    bare.start("desk", { at: join(home, "work", "desk"), app: "claude-desktop", typed: 1 }).prompt("desk", 1).tool("desk", 40_000);
    assert.deepEqual(bare.open(t).bothBusy("far", "near"), { last: "near", moves: 0 });
  });

  test("the one at work when an older Claude Code doesn't say when somebody typed", (t) => {
    const w = new ClaudeWindow("older");
    w.start("busy", { app: null }).prompt("busy", 40).tool("busy", 50_000, 2);
    w.start("idle", { app: null }).prompt("idle", 40).reply("idle", 90_000, 2);
    assert.equal(w.open(t).look().id, "busy");
  });

  test("the one written last after the window was reloaded, and none whose process is dead", (t) => {
    const w = new ClaudeWindow("reloaded");
    w.start("older").prompt("older", 9_000).reply("older", 50_000, 8_900);
    w.start("newer").prompt("newer", 4_000).reply("newer", 90_000, 3_900);
    w.start("crashed", { typed: 60, pid: DEAD_PID }).prompt("crashed", 60).reply("crashed", 50_000, 50);
    assert.equal(w.open(t).look().id, "newer");
  });

  test("the project's last session when none is open, and says when that was", (t) => {
    const w = new ClaudeWindow("last-known");
    w.start("gone").prompt("gone", 4_000).reply("gone", 77_000, 3_900).exit("gone").open(t);
    const { id, source, tokens } = w.look();
    assert.deepEqual([id, source, tokens], ["gone", "lastKnown", 77_000]);
    assert.match(w.tooltip(), /Last active: \w+ \d+, \d+:\d+/);
  });

  test("the project's last session, however Windows spells its folder", { skip: process.platform !== "win32" }, (t) => {
    const w = new ClaudeWindow("Spelled-Another-Way");
    w.start("gone", { at: join(home, "work", "spelled-another-way").toLowerCase() }).prompt("gone", 60).reply("gone", 10_000, 60).exit("gone");
    assert.equal(w.open(t).look().id, "gone");
  });

  test("no other project's, though both share a folder in Claude's home", (t) => {
    const ours = new ClaudeWindow("a-b");
    ours.start("ours").prompt("ours", 60).reply("ours", 10_000, 60);
    ours.start("theirs", { at: join(home, "work", "a.b") }).prompt("theirs", 10).reply("theirs", 20_000, 10);
    ours.start("silent").write("silent", 5, `${JSON.stringify({ type: "summary", summary: "s" })}\n`);
    for (const id of ["ours", "theirs", "silent"]) ours.exit(id);
    assert.equal(ours.open(t).look().id, "ours");
  });
});

describe("a new session", () => {
  test("waits with a dash until its first answer, and never shows another one's count", (t) => {
    const w = new ClaudeWindow("fresh");
    w.start("old", { typed: 600 }).prompt("old", 600).reply("old", 400_000, 590).open(t);
    assert.deepEqual([w.look().id, w.look().tokens], ["old", 400_000]);
    w.start("new");
    assert.deepEqual([w.look().id, w.look().open], ["old", 1], "an empty tab is no session");
    w.start("new", { typed: 0 });
    assert.deepEqual([w.look().status, w.look().id], ["waiting", "new"], "nothing is on disk yet");
    w.prompt("new");
    assert.equal(w.look().status, "waiting");
    assert.match(w.item.text, /comment.* -$/);
    assert.equal(w.tooltip(), "This Claude session has no token count yet");
    assert.ok(w.service.getLastActivityMs() > 0, "the usage bars see the user at work");
    w.tool("new", 51_000);
    assert.deepEqual([w.look().id, w.look().tokens], ["new", 51_000]);
    w.result("new").reply("new", 52_000);
    w.look();
    assert.deepEqual([w.toasted("new"), w.toasted("old")], [1, 0]);
  });

  test("that answers within one look is announced once", (t) => {
    const w = new ClaudeWindow("quick");
    w.start("old", { typed: 600 }).prompt("old", 600).reply("old", 400_000, 590).open(t).look();
    w.start("quick", { typed: 0 }).prompt("quick").reply("quick", 30_000);
    w.look();
    w.look();
    assert.equal(w.toasted("quick"), 1);
  });

  test("after /clear waits too, though its process is the old one", (t) => {
    const w = new ClaudeWindow("cleared");
    w.start("other", { typed: 900 }).prompt("other", 900).reply("other", 120_000, 880);
    w.start("mine", { typed: 60 }).prompt("mine", 60).reply("mine", 400_000, 50).open(t).look();
    w.start("cleared", { typed: 1, as: "mine" });
    assert.deepEqual([w.look().status, w.look().tokens], ["waiting", null]);
  });

  test("whose first turn was stopped is at rest", (t) => {
    const w = new ClaudeWindow("stopped");
    w.start("cut", { typed: 30 }).prompt("cut", 30).write("cut", 20, prompt("[Request interrupted by user]")).open(t).look();
    assert.equal(w.item.text, "$(claude) -");
  });

  test("isn't there in a project with only an empty tab", (t) => {
    const w = new ClaudeWindow("nothing").start("blank").open(t);
    assert.equal(w.look().status, "no-session");
    assert.deepEqual([w.item.text, w.tooltip()], ["$(claude) -", "No active Claude session"]);
  });
});

test("an API error keeps the count, and its turn is announced", (t) => {
  const w = new ClaudeWindow("api-error");
  w.start("s", { typed: 60 }).prompt("s", 60).reply("s", 150_000, 50).open(t).look();
  w.start("s", { typed: 1 }).prompt("s", 1);
  w.look();
  w.reply("s", 0, 0, { model: "<synthetic>" });
  assert.equal(w.look().tokens, 150_000);
  assert.equal(w.toasted("s"), 1);
});

test("the tooltip counts the sessions and leaves empty tabs out", (t) => {
  const w = new ClaudeWindow("count");
  w.start("own", { typed: 60 }).prompt("own", 60).reply("own", 90_000, 50);
  w.start("desk", { app: "claude-desktop", typed: 90 }).prompt("desk", 90).tool("desk", 10_000, 80);
  w.start("blank1").start("blank2").open(t).look();
  assert.match(w.tooltip(), /Watching 1 of 2 Claude sessions \(1 in progress\)/);
});

test("a title shows the way it was typed", (t) => {
  const w = new ClaudeWindow("title");
  w.start("s", { typed: 9 }).prompt("s", 9, "fix `a_b_c` in <main>").reply("s", 1_000, 8).open(t).look();
  assert.ok(w.tooltip().includes('"fix \\`a\\_b\\_c\\` in \\<main\\>"'), w.tooltip());
});
