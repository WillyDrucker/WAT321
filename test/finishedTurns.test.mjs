// When a turn counts as finished, and that each one is announced once: in the session the widget follows
// and in the others, by its own time, and never in the middle of a message.
import "./support/extensionHost.mjs";
import { answer, line, prompt } from "./support/claudeSessions.mjs";
import { event, finalAnswer, toolCall, toolOutput, turnStarted } from "./support/rollout.mjs";
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { EventHub } from "../out/engine/eventHub.js";
import { detectResponseComplete } from "../out/engine/notifications/responseCompleteDetector.js";
import { OtherSessionTurns } from "../out/sessionTokens/service/otherSessionTurns.js";
import { readClaudeTurn } from "../out/sessionTokens/claude/claudeTurnClassifier.js";
import { parseLastAssistantText } from "../out/sessionTokens/claude/transcriptParsers.js";
import { readCodexTurn } from "../out/sessionTokens/codex/codexTurnClassifier.js";

const NOW = Date.UTC(2026, 5, 15, 12);
beforeEach((t) => t.mock.timers.enable({ apis: ["Date"], now: NOW }));

describe("the end of a Claude turn", () => {
  const kind = (...lines) => readClaudeTurn(lines.join("")).kind;
  const toolUse = [{ type: "tool_use", name: "Read" }];

  test("is an answer that calls no tool, named by its own time", () => {
    const turn = readClaudeTurn(prompt("q") + answer("done", NOW - 5_000) + line({ type: "system", timestamp: new Date(NOW).toISOString() }));
    assert.deepEqual(turn, { kind: "assistant-done", completedAt: NOW - 5_000 });
  });

  test("isn't the text ahead of a tool call, or a thought", () => {
    assert.equal(kind(answer("I'll read it first.", NOW, { stop: "tool_use" })), "assistant-pending");
    assert.equal(kind(answer("", NOW, { stop: "tool_use", content: toolUse })), "assistant-pending");
    assert.equal(kind(answer("", NOW, { stop: null, content: [{ type: "text", text: "Now I'll read it." }, ...toolUse] })), "assistant-pending");
    assert.equal(kind(answer("", NOW, { content: [{ type: "thinking", thinking: "..." }] })), "assistant-pending");
  });

  test("isn't an interrupt, a compact or a new prompt", () => {
    assert.equal(kind(answer("done"), prompt("[Request interrupted by user]")), "interrupted");
    assert.equal(kind(answer("done"), prompt("This session is being continued from a previous conversation...")), "compact-end");
    assert.equal(kind(answer("done"), prompt("next")), "user");
    assert.equal(kind(), "unknown");
  });
});

describe("the end of a Codex turn", () => {
  const ended = (...lines) => readCodexTurn(lines.join(""));
  const timeOf = (text) => Date.parse(JSON.parse(text).timestamp);

  test("is where Codex says so", () => {
    const end = event("task_complete");
    assert.deepEqual(ended(turnStarted("a"), toolCall("shell", "c"), end, event("token_count")), { kind: "assistant-done", completedAt: timeOf(end) });
    assert.equal(ended(end, event("user_message")).kind, "user");
    assert.equal(ended(toolCall("shell", "c")).kind, "assistant-pending");
    assert.equal(ended(finalAnswer("x"), event("turn_aborted")).kind, "interrupted");
    assert.equal(ended(toolOutput("c", "x")).kind, "unknown");
  });

  test("isn't its final answer yet, since it can go on after one", () => {
    const answered = turnStarted("a") + finalAnswer("done");
    assert.deepEqual(ended(answered, event("token_count")), { kind: "assistant-pending", completedAt: null });
    assert.equal(ended(answered, event("user_message", { message: "and the tests?" })).kind, "user");
    assert.equal(ended(answered, toolCall("shell", "c")).kind, "assistant-pending");
    const end = event("task_complete");
    assert.deepEqual(ended(answered, toolCall("shell", "c"), finalAnswer("now it is"), end), { kind: "assistant-done", completedAt: timeOf(end) });
  });
});

test("another session's turn is news once, and only when it's new", () => {
  const others = new OtherSessionTurns({
    newsMs: 30_000,
    sessionIdOf: (c) => c.key,
    completedTurnAtOf: (c) => c.turnAt,
    describe: (c) => ({ transcriptPath: c.key, label: "", sessionTitle: "" }),
  });
  const look = (...sessions) => {
    others.observe(sessions.map(([key, turnAt]) => ({ key, turnAt })), "followed", NOW);
    return others.take().map((turn) => `${turn.sessionId} ${NOW - turn.completedTurnAt}`);
  };
  assert.deepEqual(look(["other", NOW - 20_000], ["followed", null]), [], "seen for the first time");
  assert.deepEqual(look(["other", NOW - 5_000], ["followed", NOW - 1_000]), ["other 5000"]);
  assert.deepEqual(look(["other", null], ["followed", null]), [], "a new prompt");
  assert.deepEqual(look(["other", NOW - 5_000]), [], "the same turn again");
  assert.deepEqual(look(["other", NOW - 4_000], ["quiet", NOW - 90_000]), ["other 4000"]);
  assert.deepEqual(look(["quiet", NOW - 60_000]), [], "ended a while ago");
});

describe("a toast", () => {
  /** The detector on a service that a test moves by hand. */
  function start({ tail = "", preview = true } = {}) {
    const listeners = new Set();
    const feed = { others: [], tail, session: null };
    const events = new EventHub();
    const toasts = [];
    events.on("session.responseComplete", (toast) => toasts.push(toast));
    detectResponseComplete({
      provider: "claude",
      displayName: "Claude",
      tokenService: {
        subscribe: (listener) => listeners.add(listener),
        unsubscribe: (listener) => listeners.delete(listener),
        getActiveTranscriptPath: () => "followed.jsonl",
        takeOtherFinishedTurns: () => feed.others.splice(0),
      },
      readTail: () => feed.tail,
      parseAssistantText: parseLastAssistantText,
      completedTurnAt: (text) => readClaudeTurn(text).completedAt,
      shouldParsePreview: () => preview,
      events,
    });
    const emit = (completedTurnAt, more = {}) => {
      const session = { sessionId: "followed", label: "work", sessionTitle: "Title", completedTurnAt, ...more };
      for (const listener of listeners) listener({ status: "ok", session });
      return toasts.splice(0);
    };
    const wait = () => {
      for (const listener of listeners) listener({ status: "waiting" });
      return toasts.splice(0);
    };
    return { feed, emit, wait };
  }

  test("comes once per turn, with the end of its answer", () => {
    const { feed, emit } = start();
    feed.tail = prompt("q") + answer("the first answer", NOW - 2_000);
    const [toast] = emit(NOW - 2_000);
    assert.equal(toast.completionMs, NOW - 2_000);
    assert.equal(toast.responsePreview, "the first answer");
    assert.equal(toast.label, "work");
    assert.equal(emit(NOW - 2_000).length, 0);
    assert.equal(emit(null).length, 0);
    assert.equal(emit(NOW - 1_000).length, 1);
  });

  test("comes for a turn that ran and ended between two looks, right after a compact too", () => {
    const { emit } = start();
    emit(NOW - 20_000);
    assert.equal(emit(NOW - 500).length, 1);
  });

  test("doesn't come for a turn that ended long ago, or for one its app announces", () => {
    const { emit } = start();
    assert.equal(emit(NOW - 31_000).length, 0);
    assert.equal(emit(NOW - 1_000, { selfAnnounced: true }).length, 0);
    assert.equal(emit(NOW - 1_000).length, 0, "and not later either");
  });

  test("comes for another session's turn while the followed one waits, and isn't repeated once it's followed", () => {
    const { feed, wait, emit } = start();
    feed.others.push({ sessionId: "other", transcriptPath: "other.jsonl", label: "b", sessionTitle: "B", completedTurnAt: NOW - 3_000 });
    assert.deepEqual(wait().map((toast) => toast.sessionId), ["other"]);
    assert.equal(emit(NOW - 3_000, { sessionId: "other" }).length, 0);
  });

  test("never shows a later turn's text", () => {
    const { feed, wait } = start();
    feed.tail = answer("first", NOW - 9_000) + prompt("q") + answer("second", NOW - 2_000);
    for (const completedTurnAt of [NOW - 9_000, NOW - 2_000]) feed.others.push({ sessionId: "other", transcriptPath: "o", label: "", sessionTitle: "", completedTurnAt });
    assert.deepEqual(wait().map((toast) => toast.responsePreview), ["", "second"]);
  });

  test("reads nothing for its preview while notifications are off", () => {
    const { feed, emit } = start({ preview: false });
    feed.tail = answer("private", NOW - 1_000);
    assert.equal(emit(NOW - 1_000)[0].responsePreview, "");
  });
});
