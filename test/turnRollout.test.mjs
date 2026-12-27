// Following one Codex turn in its session file. An earlier answer, or another window's in the same
// session, must never come back as this turn's.
import { commentary, event, finalAnswer, line, sessionMeta, toolCall, toolOutput, turnCompleted, turnStarted, wholeTurn } from "./support/rollout.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { openTurnRollout } from "../out/epicHandshake/codexTurn/turnRollout.js";

const folder = fs.mkdtempSync(join(tmpdir(), "wat321-rollout-"));
after(() => fs.rmSync(folder, { recursive: true, force: true }));

let file;
let files = 0;
let writtenAt = Math.floor(Date.now() / 1000) - 1_000;
beforeEach(() => (file = join(folder, `${++files}.jsonl`)));

/** Every write moves the file's time, as it does over a real turn. */
function touch() {
  writtenAt += 2;
  fs.utimesSync(file, writtenAt, writtenAt);
}
function append(text) {
  fs.appendFileSync(file, text);
  touch();
}
/** A view opened on a file that holds `before`. */
function open(before = sessionMeta()) {
  append(before);
  const view = openTurnRollout(() => file);
  view.setTurnId("mine");
  return view;
}
const stageOf = (view) => view.read()?.progress.stage ?? null;

test("a turn shows from its own start on, and never the answer before it", () => {
  const view = open(sessionMeta() + wholeTurn("earlier", "the same words"));
  append(event("thread_settings_applied") + line("response_item", { type: "message", role: "user", content: [] }));
  assert.equal(view.read(), null);
  assert.equal(view.completedReply(), null);
  append(turnStarted("mine"));
  assert.equal(stageOf(view), "received");
  append(toolCall("shell_command", "c1"));
  assert.equal(stageOf(view), "working");
  assert.equal(view.read().progress.activeTool, "shell_command");
  assert.equal(view.completedReply(), null);
  append(finalAnswer("the same words") + turnCompleted("mine", "the same words"));
  assert.equal(stageOf(view), "complete");
  assert.equal(view.completedReply(), "the same words");
});

describe("another window's turn in the same session", () => {
  test("that starts and ends later doesn't change the answer", () => {
    const view = open();
    append(turnStarted("mine") + turnStarted("theirs") + finalAnswer("their answer") + turnCompleted("theirs", "their answer"));
    assert.equal(view.completedReply(), null);
    append(finalAnswer("my answer") + turnCompleted("mine", "my answer"));
    assert.equal(view.completedReply(), "my answer");
  });

  test("that starts first is never taken for this one", () => {
    const view = open();
    append(wholeTurn("theirs", "their answer"));
    assert.equal(view.completedReply(), null);
    append(wholeTurn("mine", "my answer"));
    assert.equal(view.completedReply(), "my answer");
  });

  test("keeps the answer back when it isn't on the line that ends the turn", () => {
    const view = open();
    append(turnStarted("mine") + turnStarted("theirs") + finalAnswer("whose is this?") + event("task_complete", { turn_id: "mine" }));
    assert.equal(view.completedReply(), null);
  });
});

describe("a Codex that doesn't name its turns", () => {
  const started = () => event("task_started");
  const ended = (answer) => event("task_complete", { last_agent_message: answer });

  test("is read from the last message", () => {
    const view = open();
    append(started() + finalAnswer("an answer") + ended());
    assert.equal(view.completedReply(), "an answer");
  });

  test("gives no answer once a second turn began", () => {
    const view = open();
    append(started() + ended("whose is this?") + started() + toolCall("read_file", "c1"));
    assert.equal(view.completedReply(), null);
    assert.equal(stageOf(view), "working");
  });
});

test("there's no answer until `turn/start` has named the turn", () => {
  append(sessionMeta());
  const view = openTurnRollout(() => file);
  append(wholeTurn("theirs", "their answer") + wholeTurn("mine", "my answer"));
  assert.equal(view.completedReply(), null);
  view.setTurnId("mine");
  assert.equal(view.completedReply(), "my answer");
});

test("an unchanged file isn't read again", (t) => {
  const view = open();
  append(turnStarted("mine") + toolCall("read_file", "c1"));
  const first = view.read();
  const reads = t.mock.method(fs, "readSync");
  assert.equal(view.read().version, first.version);
  assert.equal(view.read().progress, first.progress);
  view.completedReply();
  assert.equal(reads.mock.callCount(), 0);
});

test("a new session's file, made after the dispatch, is read from its start", () => {
  let path = null;
  const view = openTurnRollout(() => path);
  view.setTurnId("mine");
  assert.equal(view.read(), null);
  append(sessionMeta() + wholeTurn("mine", "first answer"));
  path = file;
  assert.equal(view.completedReply(), "first answer");
});

test("an old file that's found late counts as earlier", (t) => {
  // An older Codex gives its turns no name, so only the place in the file tells them apart.
  const unnamed = (answer) => event("task_started") + finalAnswer(answer) + event("task_complete");
  append(sessionMeta() + unnamed("stale answer"));
  // A file's birth can't be set, so what `stat` says about it is.
  const stat = fs.statSync;
  t.mock.method(fs, "statSync", (path) => Object.assign(stat(path), { birthtimeMs: Date.now() - 3_600_000 }));
  let path = null;
  const view = openTurnRollout(() => path);
  view.setTurnId("mine");
  path = file;
  assert.equal(view.completedReply(), null);
  append(unnamed("new answer"));
  assert.equal(view.completedReply(), "new answer");
});

test("half a line waits for the rest, and a mention of a start isn't one", () => {
  const view = open();
  append(toolOutput("c0", 'found: {"type":"task_started"}'));
  assert.equal(view.read(), null);
  const start = turnStarted("mine");
  append(start.slice(0, 40));
  assert.equal(view.read(), null);
  append(start.slice(40));
  assert.equal(stageOf(view), "received");
});

test("a very long turn, and one very long line, still give the answer", () => {
  const view = open();
  append(toolOutput("c0", "y".repeat(1_300_000)));
  assert.equal(view.read(), null);
  append(turnStarted("mine") + toolCall("shell_command", "c1") + toolOutput("c9", "x".repeat(4_000)).repeat(120));
  assert.equal(stageOf(view) !== null, true);
  append(finalAnswer("long answer") + turnCompleted("mine", "long answer"));
  assert.equal(view.completedReply(), "long answer");
});

test("a file that got shorter starts over from its end", () => {
  const view = open(sessionMeta() + wholeTurn("one", "one") + wholeTurn("two", "two"));
  fs.writeFileSync(file, sessionMeta() + wholeTurn("one", "one"));
  touch();
  assert.equal(view.completedReply(), null);
  assert.equal(view.read(), null);
  append(wholeTurn("mine", "three"));
  assert.equal(view.completedReply(), "three");
});

test("broken lines are skipped", () => {
  const view = open();
  const plan = JSON.stringify({ plan: [null, 3, { step: "a", status: "pending" }] });
  append(`${turnStarted("mine")}null\n7\n"text"\n{broken\n${toolCall("update_plan", "p1", "null")}${toolCall("update_plan", "p2", plan)}${finalAnswer("survived")}${turnCompleted("mine", "survived")}`);
  assert.equal(view.completedReply(), "survived");
  assert.deepEqual(view.read().progress.plan, [{ text: "a", status: "pending" }]);
});

test("a turn that failed has no answer, whatever Codex said before", () => {
  const view = open();
  const failed = event("task_complete", { turn_id: "mine", last_agent_message: null, error: { message: "You've hit your usage limit." } });
  append(turnStarted("mine") + commentary("I'll look into it first.") + failed);
  assert.equal(stageOf(view), "complete");
  assert.equal(view.completedReply(), null);
});

test("a turn that ends without a message has no answer", () => {
  const view = open();
  append(`${turnStarted("mine")}null\n${turnCompleted("mine", null)}`);
  assert.equal(stageOf(view), "complete");
  assert.equal(view.completedReply(), null);
});
