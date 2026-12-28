// One Codex turn, from the prompt to its one answer, however it ends.
import { home, workspace } from "./support/extensionHost.mjs";
import { appServer, quiet } from "./support/codexAppServer.mjs";
import { sessionMeta, wholeTurn } from "./support/rollout.mjs";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { saveBridgeThreadRecord, loadBridgeThreadRecord } from "../out/epicHandshake/codexThread/threadRecord.js";
import { dispatchTurn } from "../out/epicHandshake/codexTurn/codexTurnDispatch.js";
import { UserCancelError } from "../out/epicHandshake/codexTurn/failureClassifier.js";
import { consumeCancelFlag, writeCancelFlag } from "../out/epicHandshake/codexTurn/turnFlags.js";
import { openTurnRollout } from "../out/epicHandshake/codexTurn/turnRollout.js";
import { runTurnOnce } from "../out/epicHandshake/codexTurn/turnRunner.js";

const rollout = join(home, "rollout.jsonl");
const heartbeat = () => JSON.parse(readFileSync(join(home, ".wat321", "epic-handshake", "turn-heartbeat.prompt-1.json"), "utf8"));
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)); };

beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.UTC(2026, 5, 15) });
  rmSync(join(home, ".wat321"), { recursive: true, force: true });
  saveBridgeThreadRecord({ ...loadBridgeThreadRecord(workspace), threadId: "t", model: "m", effort: "high" });
  writeFileSync(rollout, sessionMeta());
});

/** Starts a turn on this app-server. `end` holds how it ended, once it has. */
async function start(client, waitMode = "standard") {
  const end = {};
  runTurnOnce({
    client,
    threadId: "t",
    env: { id: "prompt-1", body: "hi" },
    workspacePath: workspace,
    wsHash: "ws",
    logger: quiet,
    waitMode,
    rollout: openTurnRollout(() => rollout),
  }).then((text) => (end.answer = text), (err) => (end.error = err));
  await settle();
  return end;
}
const codex = (turnStart = { turn: { id: "mine" } }) => appServer({ answers: { "turn/start": turnStart } });
const completed = (more) => ({ turn: { id: "mine", status: "completed", items: [], ...more } });

test("the answer is what Codex says when the turn ends", async () => {
  const client = codex();
  const end = await start(client);
  assert.equal(heartbeat().stage, "dispatched");
  assert.equal(client.asked("turn/start")[0].input[0].text, "hi");
  client.emit("turn/completed", completed({ items: [{ type: "agentMessage", text: "the answer" }] }));
  await settle();
  assert.deepEqual(end, { answer: "the answer" });
  assert.equal(heartbeat().stage, "complete");
  assert.equal(client.listeners(), 0);
});

describe("Codex tells of every session it has", () => {
  const started = (threadId, id) => ({ threadId, turn: { id } });
  const words = (threadId, turnId, delta) => ({ threadId, turnId, itemId: `${turnId}-1`, delta });

  test("so a sub-agent's words and its end aren't the answer, only signs of life", async (t) => {
    const client = codex();
    const end = await start(client, "adaptive");
    client.emit("turn/started", started("t", "mine"));
    for (let i = 0; i < 4; i++) {
      t.mock.timers.tick(100_000);
      client.emit("item/started", { threadId: "agent", turnId: "its-own", item: { type: "commandExecution" } });
    }
    client.emit("item/agentMessage/delta", words("agent", "its-own", "what the agent says"));
    client.emit("turn/completed", { threadId: "agent", ...completed({ id: "its-own" }) });
    await settle();
    assert.deepEqual([end, client.asked("turn/interrupt")], [{}, []]);
    client.emit("item/agentMessage/delta", words("t", "mine", "what Codex says"));
    client.emit("turn/completed", { threadId: "t", ...completed() });
    await settle();
    assert.deepEqual(end, { answer: "what Codex says" });
  });

  test("and a turn from before that ends late isn't this one's end", async () => {
    const client = codex();
    const end = await start(client);
    client.emit("turn/started", started("t", "mine"));
    client.emit("turn/completed", { threadId: "t", turn: { id: "before", status: "interrupted", items: [] } });
    client.emit("turn/completed", { threadId: "t", turn: { id: "before", status: "completed", items: [{ type: "agentMessage", text: "the last answer" }] } });
    await settle();
    assert.deepEqual(end, {});
    client.emit("turn/completed", { threadId: "t", ...completed({ items: [{ type: "agentMessage", text: "this answer" }] }) });
    await settle();
    assert.deepEqual(end, { answer: "this answer" });
  });
});

test("a turn is known by its start when the answer to `turn/start` got lost", async (t) => {
  const client = appServer({ answers: { "turn/start": () => new Promise(() => {}) } });
  const end = await start(client);
  client.emit("turn/started", { threadId: "t", turn: { id: "mine" } });
  appendFileSync(rollout, wholeTurn("mine", "my answer"));
  t.mock.timers.tick(2_000);
  await settle();
  assert.deepEqual(end, { answer: "my answer" });
});

test("an end nobody announces is found in the session file, under the turn's own name", async (t) => {
  const end = await start(codex());
  appendFileSync(rollout, wholeTurn("theirs", "somebody else's answer"));
  t.mock.timers.tick(4_000);
  await settle();
  assert.deepEqual(end, {});
  appendFileSync(rollout, wholeTurn("mine", "my answer"));
  t.mock.timers.tick(2_000);
  await settle();
  assert.deepEqual(end, { answer: "my answer" });
});

test("a failed end still takes an answer that made it to the file, and else says why", async (t) => {
  for (const arrives of [true, false]) {
    const client = codex();
    const end = await start(client);
    client.emit("turn/completed", completed({ status: "failed", error: { message: "stream disconnected" } }));
    if (arrives) appendFileSync(rollout, wholeTurn("mine", "just in time"));
    for (let s = 0; s < (arrives ? 1 : 6); s++) t.mock.timers.tick(1_000);
    await settle();
    assert.equal(end.answer ?? end.error.message, arrives ? "just in time" : "stream disconnected");
    writeFileSync(rollout, sessionMeta());
  }
});

test("the user's cancel stops Codex and the wait, and the next one is for the next turn", async (t) => {
  const client = codex();
  const end = await start(client);
  writeCancelFlag(workspace);
  t.mock.timers.tick(500);
  await settle();
  assert.ok(end.error instanceof UserCancelError);
  assert.deepEqual(client.asked("turn/interrupt"), [{ threadId: "t", turnId: "mine" }]);
  assert.equal(heartbeat().stage, "complete");
  writeCancelFlag(workspace);
  t.mock.timers.tick(500);
  assert.equal(consumeCancelFlag(workspace), true);
});

test("a cancel that comes a moment too late is over with its turn, or it would hit the next one", async () => {
  const deps = (client) => ({ workspacePath: workspace, logger: quiet, ensureClient: async () => client, forceRestart() {} });
  const client = codex();
  const turn = dispatchTurn(deps(client), { id: "prompt-1", body: "hi", waitMode: "standard" });
  await settle();
  writeCancelFlag(workspace);
  client.emit("turn/completed", completed({ items: [{ type: "agentMessage", text: "done already" }] }));
  assert.equal(await turn, "done already");
  assert.equal(consumeCancelFlag(workspace), false);

  const failing = codex(new Error("no such model"));
  const failed = dispatchTurn(deps(failing), { id: "prompt-1", body: "hi", waitMode: "standard" });
  writeCancelFlag(workspace);
  await assert.rejects(failed, /no such model/);
  assert.equal(consumeCancelFlag(workspace), false);
});

test("a turn Codex refuses ends at once and leaves nothing listening", async () => {
  const client = codex(new Error("thread not found"));
  const end = await start(client);
  assert.equal(end.error.message, "thread not found");
  assert.equal(client.listeners(), 0);
});

test("without a time limit, a dead app-server still ends the turn", async (t) => {
  const client = codex();
  const end = await start(client, "fire-and-forget");
  t.mock.timers.tick(45 * 60_000);
  await settle();
  assert.deepEqual(end, {});
  client.isAlive = false;
  t.mock.timers.tick(60_000);
  await settle();
  assert.match(end.error.message, /died/);
});
