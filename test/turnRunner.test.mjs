// One Codex turn, from the prompt to its one answer, however it ends.
import { home, workspace } from "./support/extensionHost.mjs";
import { appServer, quiet } from "./support/codexAppServer.mjs";
import { sessionMeta, wholeTurn } from "./support/rollout.mjs";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { saveBridgeThreadRecord, loadBridgeThreadRecord } from "../out/epicHandshake/codexThread/threadRecord.js";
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
