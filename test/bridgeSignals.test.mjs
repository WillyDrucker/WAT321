// What windows tell each other about a running bridge turn: its heartbeat, and that its toast is held
// back because the bridge delivers the answer itself.
import { workspace } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import fs, { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { readNewestHeartbeat, readRunningHeartbeat, retireHeartbeat, writeHeartbeat } from "../out/engine/turnHeartbeat.js";
import { EPIC_HANDSHAKE_DIR } from "../out/engine/wat321Paths.js";
import { EventHub } from "../out/engine/eventHub.js";
import { workspaceHash } from "../out/engine/workspaceHash.js";
import { BridgeStageCoordinator } from "../out/epicHandshake/bridgeStage/bridgeStageCoordinator.js";
import { wireBridgeToastProbes } from "../out/epicHandshake/bridgeToastProbes.js";
import { loadBridgeThreadRecord, saveBridgeThreadRecord } from "../out/epicHandshake/codexThread/threadRecord.js";
import { setBridgePaused } from "../out/shared/bridge/bridgeFlags.js";
import { clearInFlightFlag, writeInFlightFlag, writeSuppressCodexToast } from "../out/epicHandshake/codexTurn/turnFlags.js";

const here = workspaceHash(workspace);

beforeEach(() => {
  rmSync(EPIC_HANDSHAKE_DIR, { recursive: true, force: true });
  mkdirSync(EPIC_HANDSHAKE_DIR, { recursive: true });
});

describe("a look at the bridge", () => {
  const coordinator = (t) => {
    const it = new BridgeStageCoordinator(new EventHub());
    t.after(() => it.dispose());
    it.start();
    return it;
  };
  const pause = () => setBridgePaused(here, true);

  test("comes as soon as something changes", async (t) => {
    const it = coordinator(t);
    assert.equal(it.snapshot().paused, false);
    const startedAt = Date.now();
    pause();
    while (!it.snapshot().paused && Date.now() - startedAt < 4_000) await new Promise((done) => setTimeout(done, 20));
    assert.ok(it.snapshot().paused && Date.now() - startedAt < 2_000, `${Date.now() - startedAt} ms`);
  });

  test("comes within five seconds when nobody hears of the change", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const it = coordinator(t);
    pause();
    t.mock.timers.tick(4_900);
    assert.equal(it.snapshot().paused, false);
    t.mock.timers.tick(100);
    assert.equal(it.snapshot().paused, true);
  });
});

describe("the heartbeat a window goes by", () => {
  const beat = (dispatchId, { ageMs = 0, stage = "working", target = "opencode", workspaceHash = here } = {}) => {
    writeHeartbeat({ dispatchId, target, workspaceHash, stage, activeTool: null, lastProgressAt: Date.now() - ageMs });
  };
  const newest = (...args) => readNewestHeartbeat(here, ...args)?.dispatchId;

  test("is the workspace's freshest live one, whatever else lies there", () => {
    beat("older", { ageMs: 30_000 });
    beat("newer", { ageMs: 1_000 });
    beat("elsewhere", { workspaceHash: "0000000000000000" });
    for (const [name, text] of [["null", "null"], ["torn", "{"], ["odd", `{"dispatchId":"odd","workspaceHash":"${here}","stage":"dreaming"}`]]) {
      writeFileSync(join(EPIC_HANDSHAKE_DIR, `turn-heartbeat.${name}.json`), text);
    }
    assert.equal(newest(), "newer");
    for (const id of ["newer", "older"]) beat(id, { ageMs: 121_000 });
    assert.equal(newest(), undefined, "two minutes without a sign, and a turn is dead");
  });

  test("stays with the turn it follows, which it finds without a look around", (t) => {
    beat("followed", { ageMs: 30_000 });
    beat("newer");
    const scan = t.mock.method(fs, "readdirSync");
    assert.equal(newest("followed"), "followed");
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(newest("gone"), "newer");
  });

  test("of a backend that still runs is no finished one", () => {
    beat("finished", { target: "codex", stage: "complete" });
    assert.equal(readRunningHeartbeat(here, "codex"), null);
    beat("running", { target: "codex", ageMs: 5_000 });
    beat("other", { target: "local" });
    assert.equal(readRunningHeartbeat(here, "codex").dispatchId, "running");
  });

  test("goes a while after its turn ended, but not the one of a later run of the same prompt", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    beat("over", { stage: "complete" });
    beat("again", { stage: "complete" });
    for (const id of ["over", "again"]) retireHeartbeat(id);
    beat("again");
    assert.equal(readdirSync(EPIC_HANDSHAKE_DIR).length, 2);
    t.mock.timers.tick(60_000);
    assert.deepEqual(readdirSync(EPIC_HANDSHAKE_DIR), ["turn-heartbeat.again.json"]);
  });
});

test("only the bridge's own Codex session has its toast held back", (t) => {
  let probes;
  const notifier = createRequire(import.meta.url)("../out/engine/notifications/toastNotifier.js");
  t.mock.method(notifier, "setBridgeToastProbes", (given) => (probes = given));
  saveBridgeThreadRecord({ ...loadBridgeThreadRecord(workspace), threadId: "bridge" });
  const wired = wireBridgeToastProbes();
  assert.equal(probes.isActive("bridge"), false);
  writeInFlightFlag(workspace);
  assert.deepEqual([probes.isActive("bridge"), probes.isActive("beside it")], [true, false]);
  clearInFlightFlag(workspace);
  assert.equal(probes.isActive("bridge"), false);

  // Codex can report the turn once every flag is down again. That counts once, and only for the bridge.
  writeSuppressCodexToast(workspace);
  assert.deepEqual(["beside it", "bridge", "bridge"].map((id) => probes.consumeCompletion(id)), [false, true, false]);
  wired.dispose();
  assert.equal(probes, null);
});
