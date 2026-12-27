// The walk of the status bar through a turn's stages: each one shows, however fast the turn is, and it ends.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const { StageWalk } = createRequire(import.meta.url)("../out/epicHandshake/bridgeStage/stageWalk.js");

const beat = (stage, dispatchId = "a") => ({ dispatchId, target: "codex", stage, turnStartedAt: 0, lastProgressAt: 0 });

/** What shows, looked at once a second, as `working 3` for three seconds of it. `beatAt` gives the heartbeat. */
function shown(seconds, beatAt) {
  const walk = new StageWalk();
  const runs = [];
  for (let second = 0; second < seconds; second++) {
    const turn = walk.step(beatAt(second), second * 1000);
    const name = turn === null ? "nothing" : turn.dispatchId === "a" ? turn.stage : `${turn.dispatchId}: ${turn.stage}`;
    if (runs.at(-1)?.name === name) runs.at(-1).seconds++;
    else runs.push({ name, seconds: 1 });
  }
  return runs.map((run) => `${run.name} ${run.seconds}`);
}

test("a turn that's over at the first look still shows every stage, and only once", () => {
  assert.deepEqual(
    shown(20, () => beat("complete")),
    ["dispatched 4", "received 1", "working 1", "writing 1", "complete 3", "nothing 10"]
  );
});

test("a turn's end shows also when its heartbeat is gone before the walk gets there", () => {
  assert.deepEqual(
    shown(12, (second) => (second < 2 ? beat("complete") : null)),
    ["dispatched 4", "received 1", "working 1", "writing 1", "complete 3", "nothing 2"]
  );
});

test("a turn that breaks off leaves the bar, and never shows as complete", () => {
  assert.deepEqual(
    shown(12, (second) => (second < 5 ? beat("received") : null)),
    ["dispatched 4", "received 4", "nothing 4"]
  );
});

test("a heartbeat that's missing for a moment changes nothing", () => {
  assert.deepEqual(shown(10, (second) => (second === 5 || second === 6 ? null : beat("received"))), ["dispatched 4", "received 6"]);
});

test("a stage nothing more is heard from goes on, but only a real end shows as one", () => {
  assert.deepEqual(shown(600, () => beat("dispatched")), ["dispatched 30", "received 15", "working 30", "writing 525"]);
});

test("the next turn shows as soon as the last one is through", () => {
  assert.deepEqual(
    shown(16, (second) => (second < 4 ? beat("complete") : beat("received", "b"))),
    ["dispatched 4", "received 1", "working 1", "writing 1", "complete 3", "b: dispatched 4", "b: received 2"]
  );
});
