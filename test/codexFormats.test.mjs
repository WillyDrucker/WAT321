// Codex has changed how it writes its session files more than once, and a PC has files of many versions. An
// older turn and one of today have to read the same.
import { home, workspace } from "./support/extensionHost.mjs";
import { event, FORMATS, lastLineAt, line, sessionMeta, tokenCount, turnCompleted, turnStarted } from "./support/rollout.mjs";
import { openSessionWidget } from "./support/sessionWidget.mjs";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { readCodexTurn } from "../out/sessionTokens/codex/codexTurnClassifier.js";
import { endOfTurn, eventsNewestFirst } from "../out/shared/codexSessions/rolloutEvent.js";
import { readTurnProgress } from "../out/shared/codexSessions/turnProgress.js";

const DAY = join(home, ".codex", "sessions", "2026", "06", "15");
beforeEach(() => {
  rmSync(join(home, ".codex"), { recursive: true, force: true });
  rmSync(join(home, ".wat321"), { recursive: true, force: true });
  mkdirSync(DAY, { recursive: true });
});
/** The id of a session, and its file. */
const idOf = (number) => `0199aaaa-0000-7000-8000-00000000000${number}`;
const fileOf = (number) => join(DAY, `rollout-2026-06-15T10-00-0${number}-${idOf(number)}.jsonl`);
function write(number, text, ago = 0) {
  appendFileSync(fileOf(number), text);
  const at = Date.now() / 1000 - ago;
  utimesSync(fileOf(number), at, at);
}

for (const [version, codex] of Object.entries(FORMATS)) {
  const { prompt, says, answers, calls, returns, command, compacts } = codex;
  describe(version, () => {
    test("a turn goes through its stages", () => {
      const steps = [
        [turnStarted("a") + prompt("q"), "received", null, "user"],
        [says("I'll look."), "received", null, "assistant-pending"],
        [calls(command, "1"), "working", command, "assistant-pending"],
        [returns("1"), "working", null, "assistant-pending"],
        [calls("web", "2") + calls(command, "3"), "working", command, "assistant-pending"],
        [returns("3"), "working", "web", "assistant-pending"],
        [returns("2") + says("Nearly done."), "working", null, "assistant-pending"],
        [answers("Done."), "writing", null, "assistant-pending"],
        [turnCompleted("a", "Done."), "complete", null, "assistant-done"],
        [turnStarted("b"), "received", null, "user"],
      ];
      let text = "";
      for (const [lines, stage, tool, kind] of steps) {
        text += lines;
        const { stage: seen, activeTool } = readTurnProgress(text);
        assert.deepEqual([seen, activeTool, readCodexTurn(text).kind], [stage, tool, kind], lines);
      }
    });

    test("the end of a turn is its answer, and never what was said on the way", () => {
      const end = (...lines) => endOfTurn(eventsNewestFirst(lines.join("")));
      const before = turnStarted("a") + prompt("q") + answers("The old answer.") + turnCompleted("a") + turnStarted("b");
      assert.equal(end(before, says("I'll look."), answers("Done."), turnCompleted("b", "Done.")), "Done.");
      assert.equal(end(before, says("I'll look.")), null);
      assert.equal(end(before, says("I'll look."), event("task_complete", { error: { message: "You've hit your usage limit." } })), "You've hit your usage limit.");
    });

    test("a session shows its first prompt, its count, its turn and its compaction", (t) => {
      t.mock.timers.enable({ apis: ["Date"], now: lastLineAt() });
      write(1, sessionMeta({ cwd: workspace }) + line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "x".repeat(40_000) }] }));
      write(1, line("turn_context", { model: "m", effort: "high" }) + turnStarted("a") + prompt("Fix the build") + tokenCount(60_000));
      const w = openSessionWidget(t, "codex");
      assert.deepEqual([w.look().tokens, w.look().session.sessionTitle], [60_000, "Fix the build"]);
      assert.match(w.item.text, /comment.* 60k/, "its turn runs");
      write(1, compacts());
      w.look();
      assert.equal(w.item.text, "$(openai) 🟧🟧🟧🟧🟧 100%");
      t.mock.timers.tick(5_000);
      write(1, answers("Done.") + turnCompleted("a", "Done.") + tokenCount(20_000));
      w.look();
      assert.deepEqual(w.toasts.map((toast) => toast.responsePreview), ["Done."]);
    });
  });
}

describe("the item", () => {
  test("never takes a sub-agent's session for the user's", (t) => {
    write(1, sessionMeta({ cwd: workspace }) + turnStarted("a") + tokenCount(60_000) + turnCompleted("a", "x"), 5);
    write(2, sessionMeta({ cwd: workspace, thread_source: "subagent" }) + turnStarted("a") + tokenCount(9_000));
    write(3, sessionMeta({ cwd: workspace, source: { subagent: { thread_spawn: { parent_thread_id: idOf(1) } } } }) + turnStarted("a") + tokenCount(9_000));
    const w = openSessionWidget(t, "codex");
    assert.deepEqual([w.look().id, w.look().open], [idOf(1), 1]);
    write(2, turnCompleted("a", "part of the work"));
    w.service.rollouts.noteChange(true);
    w.look();
    assert.deepEqual(w.toasts.filter((toast) => toast.sessionId !== idOf(1)), []);
  });

  test("shows a session's new name, also when nothing is written to its file", (t) => {
    write(1, sessionMeta({ cwd: workspace }) + turnStarted("a") + event("user_message", { message: "Fix the build" }) + tokenCount(60_000) + turnCompleted("a", "x"), 600);
    const w = openSessionWidget(t, "codex");
    assert.equal(w.look().session.sessionTitle, "Fix the build");
    writeFileSync(join(home, ".codex", "session_index.jsonl"), `${JSON.stringify({ id: idOf(1), thread_name: "The build" })}\n`);
    assert.equal(w.look().session.sessionTitle, "The build");
    assert.match(w.tooltip(), /The build/);
  });

  test("waits for a new session's first count, and shows the bridge's way to it", (t) => {
    write(1, sessionMeta({ cwd: workspace }) + turnStarted("a") + tokenCount(200_000) + turnCompleted("a", "x"), 600);
    const w = openSessionWidget(t, "codex");
    assert.equal(w.look().tokens, 200_000);
    write(2, sessionMeta({ cwd: workspace }) + turnStarted("b"));
    w.service.rollouts.noteChange(true);
    assert.deepEqual([w.look().status, w.look().id], ["waiting", idOf(2)]);
    assert.match(w.item.text, /comment.* -$/);
    w.moveBridge({ phase: "stage", latchedStage: "dispatched", heartbeat: { target: "codex", turnStartedAt: Date.now() } });
    assert.match(w.item.text, /debug-(dis)?connect(ed)?\) -$/);
    w.moveBridge({ phase: "idle", latchedStage: null, heartbeat: null });
    write(2, tokenCount(15_000));
    assert.equal(w.look().tokens, 15_000);
  });

  test("tells what Codex does for the bridge", (t) => {
    const plan = JSON.stringify({ plan: [{ step: "read", status: "completed" }, { step: "write", status: "in_progress" }] });
    const planned = line("response_item", { type: "function_call", name: "update_plan", call_id: "p", arguments: plan });
    write(1, sessionMeta({ cwd: workspace }) + turnStarted("a") + planned + FORMATS["today's Codex"].returns("p") + FORMATS["today's Codex"].calls("exec", "1") + tokenCount(60_000));
    const w = openSessionWidget(t, "codex");
    w.look();
    assert.doesNotMatch(w.tooltip(), /Codex: \d/, "in Codex itself the user sees it");
    w.moveBridge({ phase: "stage", latchedStage: "working", heartbeat: { target: "codex" } });
    assert.match(w.tooltip(), /Codex: 3\/5 Researching {2}\nPlan: step 2 of 2 - write {2}\nTool: exec \(.* elapsed\) {2}\n2 tool calls this turn/);
  });

  test("finds a session again that's older than the search goes back, and never another project's", (t) => {
    const old = join(home, ".codex", "sessions", "2020", "01", "01");
    mkdirSync(old, { recursive: true });
    for (let day = 1; day <= 30; day++) mkdirSync(join(home, ".codex", "sessions", "2026", "05", String(day).padStart(2, "0")), { recursive: true });
    const path = join(old, `rollout-2020-01-01T10-00-00-${idOf(7)}.jsonl`);
    writeFileSync(path, sessionMeta({ cwd: workspace }) + turnStarted("a") + tokenCount(33_000));
    const stored = join(home, ".wat321", "clients");
    const w = openSessionWidget(t, "codex");
    assert.equal(w.look().status, "no-session", stored);
    w.service.rollouts.follow({ path, cwd: workspace, mtime: 0, turn: { kind: "unknown", completedAt: null } });
    assert.equal(openSessionWidget(t, "codex").look().tokens, 33_000, "after a restart");
    writeFileSync(path, sessionMeta({ cwd: join(home, "elsewhere") }) + turnStarted("a") + tokenCount(33_000));
    assert.equal(openSessionWidget(t, "codex").look().status, "no-session");
  });
});
