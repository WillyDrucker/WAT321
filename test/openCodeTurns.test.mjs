// A prompt through an OpenCode session: it gets its own answer whatever else happens in there, it waits for
// a turn that runs, it ends at its deadline, and what's cancelled sends nothing.
import { startOpenCode } from "./support/openCodeServe.mjs";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { serveRequest } from "../out/shared/providers/opencode/serveClient.js";
import { readTurnOutcome } from "../out/shared/providers/opencode/serveTurnOutcome.js";
import { runSessionTurn } from "../out/shared/providers/opencode/sessionTurn.js";

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const LONG = 5_000;

describe("what became of a prompt", { concurrency: true }, () => {
  let ids = 0;
  const asked = (id, at) => ({ id, type: "user", time: { created: at } });
  const said = (at, text, finish = "stop", error) => ({ id: `a${++ids}`, type: "assistant", time: { created: at }, finish, content: text === null ? [] : [{ type: "text", text }], ...(error && { error: { message: error } }) });
  const idle = (at, outcome = "succeeded") => ({ id: `i${++ids}`, type: "idle", time: { created: at }, outcome });
  const steps = (count) => Array.from({ length: count }, (_, i) => said(200 + i, `step ${i}`, "tool-calls"));
  const running = { state: "running" };
  const done = (text) => ({ state: "done", text });
  const failed = (error) => ({ state: "failed", error });
  const [p1, p2, p3] = [["p1", 100], ["p2", 105], ["p3", 106]];

  // The messages of a session, the oldest first, and what they say about each prompt.
  const CASES = {
    "two prompts, one idle marker": [[asked("p1", 100), said(110, "ONE"), asked("p2", 120), said(130, "TWO"), idle(140)], [p1, done("ONE")], [p2, done("TWO")]],
    "three of them": [[asked("p1", 100), said(110, "ONE"), asked("p2", 120), said(130, "TWO"), asked("p3", 140), said(150, "THREE"), idle(160)], [p1, done("ONE")], [p2, done("TWO")], [p3, done("THREE")]],
    "two turns, one after the other": [[asked("p1", 100), said(110, "ONE"), idle(120), asked("p2", 130), said(140, "TWO"), idle(150)], [p1, done("ONE")], [["p2", 130], done("TWO")]],
    "a turn that still writes": [[asked("p1", 100), said(110, "partial")], [p1, running]],
    "one that waits behind a turn": [[asked("p1", 100), said(110, "one"), said(130, "more", "tool-calls")], [["p2", 120], running]],
    "one that waits, and the turn before is over": [[asked("p1", 100), said(110, "ONE"), idle(130)], [["p2", 120], running]],
    "one that waits behind a turn of two thousand steps": [[asked("p1", 100), ...steps(2_100)], [["p2", 9_000], running]],
    "nothing listed yet": [[], [p1, running]],
    "one that joined a turn at its tools": [[asked("p1", 100), said(110, "let me look", "tool-calls"), asked("p2", 120), said(130, "TWO"), idle(140)], [p1, failed(/answered the two as one turn/)], [p2, done("TWO")]],
    "a turn that failed": [[asked("p1", 100), said(110, null, "error", "upstream said no"), idle(120, "failed")], [p1, failed(/^upstream said no$/)]],
    "one that was stopped": [[asked("p1", 100), idle(120, "interrupted")], [p1, failed(/ended interrupted/)]],
    "an answer without text": [[asked("p1", 100), said(110, null), idle(120)], [p1, done("(no assistant text in response)")]],
    "several steps": [[asked("p1", 100), said(110, "thinking", "tool-calls"), said(120, "FINAL"), idle(130)], [p1, done("FINAL")]],
    "a last step without text": [[asked("p1", 100), said(110, "ANSWER"), said(120, null), idle(130)], [p1, done("ANSWER")]],
    "a turn longer than a page": [[asked("p1", 100), ...steps(40)], [p1, running]],
    "a prompt 150 messages back": [[asked("p1", 100), ...steps(149), said(400, "FIRST"), idle(401), asked("p2", 500), said(510, "LATER"), idle(520)], [p1, done("FIRST")], [["p2", 500], done("LATER")]],
    "a prompt further back than anybody looks": [[asked("p1", 100), ...steps(2_100), said(9_000, "FINAL"), idle(9_001)], [p1, failed(/could not be told apart/)]],
    "a server that names no prompt": [[asked("x", 100), said(110, "ONE"), idle(120)], [[null, 100], done("ONE")], [[null, 125], running]],
  };
  const check = async (open, messages, expected) => {
    const { id } = open.newSession({ messages });
    for (const [[prompt, sentAt], { state, text, error }] of expected) {
      const { data } = await readTurnOutcome(open.serve, id, { id: prompt, sentAt }, {});
      assert.deepEqual([data.state, data.text], [state, text], String(prompt));
      if (error) assert.match(data.error, error);
    }
  };
  for (const [name, [messages, ...expected]] of Object.entries(CASES)) {
    test(name, async (t) => check(await startOpenCode(t), messages, expected));
  }

  test("without a cursor, as far back as one long page goes, and never a later prompt's answer", async (t) => {
    const open = await startOpenCode(t, { hasCursor: false });
    await check(open, [asked("p1", 100), ...steps(30), said(400, "FINAL"), idle(401)], [[p1, done("FINAL")]]);
    await check(open, [asked("p1", 100), ...steps(150), said(400, "FIRST"), idle(401), asked("p2", 500), said(510, "LATER"), idle(520)], [[p1, failed(/could not be told apart/)]]);
  });
});

describe("a prompt", { concurrency: true }, () => {
  /** Runs one, and says how it ended, what it showed on its way and how long that took. */
  const run = async (open, session, prompt, { ms = 10_000, signal = new AbortController().signal } = {}) => {
    const [stages, texts, startedAt] = [[], [], Date.now()];
    const request = { serve: open.serve, sessionId: session.id, model: null, prompt, deadline: startedAt + ms, signal };
    const end = await runSessionTurn({ ...request, onStage: (stage) => stages.push(stage), onText: (chars) => texts.push(chars) });
    return { ...end, stages, texts, tookMs: Date.now() - startedAt };
  };
  const abortIn = (ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  };

  test("is answered the moment its turn ends, and shows how much text has come", async (t) => {
    const open = await startOpenCode(t, { turnMs: 300 });
    open.prompt(open.newSession({ turnMs: 100 }), "in another session");
    const { end, text, stages, texts, tookMs } = await run(open, open.newSession(), "hello");
    assert.deepEqual([end, text, stages, texts], ["answered", "reply to: hello", ["received", "writing"], ["reply to: hello".length]]);
    assert.ok(tookMs < 1_500, `${tookMs} ms`);
  });

  test("is answered without events, without a list of what runs, and without a name for it", async (t) => {
    for (const lacks of [{ hasEvents: false }, { listsActive: false }, { namesPrompts: false }]) {
      const open = await startOpenCode(t, lacks);
      assert.equal((await run(open, open.newSession(), "hello")).text, "reply to: hello", JSON.stringify(lacks));
    }
  });

  test("never goes into a turn that runs, whoever started it", async (t) => {
    const open = await startOpenCode(t, { turnMs: 400 });
    const session = open.newSession();
    open.prompt(session, "from somebody else");
    const ends = await Promise.all(["one", "two", "three"].map((prompt) => run(open, session, prompt)));
    assert.deepEqual(ends.map(({ text }) => text), ["reply to: one", "reply to: two", "reply to: three"]);
    assert.deepEqual(open.seen.overlaps, []);
  });

  test("isn't sent when the session stays busy for all of the time", async (t) => {
    const open = await startOpenCode(t, { turnMs: LONG });
    const session = open.newSession();
    const first = run(open, session, "a long one", { ms: 3_000 });
    const { end, tookMs } = await run(open, session, "behind it", { ms: 700 });
    assert.equal(end, "busy");
    assert.ok(tookMs < 1_300, `${tookMs} ms`);
    assert.equal((await first).end, "unanswered");
    assert.deepEqual(open.seen.prompts, ["a long one"]);
  });

  test("isn't sent once its caller has given up, whenever that is", async (t) => {
    const open = await startOpenCode(t, { turnMs: LONG });
    const aborted = AbortSignal.abort();
    assert.equal((await run(open, open.newSession(), "never", { signal: aborted })).end, "cancelled");
    assert.equal((await serveRequest(open.serve, "GET", "/api/session/active", { signal: aborted })).ok, false);
    assert.deepEqual(open.seen.requests, []);
    const session = open.newSession();
    open.prompt(session, "from somebody else");
    const [waiting, queued] = await Promise.all([700, 300].map((ms) => run(open, session, "never", { signal: abortIn(ms) })));
    assert.deepEqual([waiting.end, queued.end], ["cancelled", "cancelled"]);
    assert.ok(waiting.tookMs < 1_000 && queued.tookMs < 600, `${waiting.tookMs} and ${queued.tookMs} ms`);
    assert.deepEqual(open.seen.prompts, ["from somebody else"]);
  });

  test("lets its caller go at once, also while it's being sent and while its turn runs", async (t) => {
    const open = await startOpenCode(t, { turnMs: LONG });
    const [sending, working] = await Promise.all([
      run(open, open.newSession({ promptDelayMs: 2_000 }), "slow to send", { signal: abortIn(400) }),
      run(open, open.newSession(), "slow to answer", { signal: abortIn(1_000) }),
    ]);
    assert.deepEqual([sending.end, working.end], ["cancelled", "cancelled"]);
    assert.ok(sending.tookMs < 900 && working.tookMs < 1_500, `${sending.tookMs} and ${working.tookMs} ms`);
  });

  test("may have been sent when the server never said so", async (t) => {
    const open = await startOpenCode(t);
    assert.equal((await run(open, open.newSession({ promptDelayMs: 1_500 }), "slow", { ms: 800 })).end, "unsure");
    const session = open.newSession({ promptDelayMs: 600 });
    const end = run(open, session, "cut off");
    await pause(300);
    open.close();
    assert.match((await end).end, /unsure/);
  });

  test("isn't sent to a server that can't say whether the session is busy", async (t) => {
    const open = await startOpenCode(t);
    const session = open.newSession();
    const wrong = { ...open, serve: { ...open.serve, password: "another" } };
    const { end, reason } = await run(wrong, session, "never");
    assert.equal(end, "failed");
    assert.match(reason, /was not sent/);
    assert.deepEqual(open.seen.prompts, []);
  });

  test("that fails comes back with the server's reason", async (t) => {
    const open = await startOpenCode(t);
    const { end, reason } = await run(open, open.newSession(), "FAIL please");
    assert.deepEqual([end, reason], ["failed", "the model refused"]);
  });
});
