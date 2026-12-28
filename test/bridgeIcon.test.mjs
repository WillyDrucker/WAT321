// The bridge's icon on the status bar: what it shows for each way of waiting, and what comes first.
import { standIn, vscode, workspace } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { EPIC_HANDSHAKE_DIR, workspaceFolders } from "../out/engine/wat321Paths.js";
import { workspaceHash } from "../out/engine/workspaceHash.js";
import { BridgeStageCoordinator } from "../out/epicHandshake/bridgeStage/bridgeStageCoordinator.js";
import { setPaused } from "../out/epicHandshake/bridgeWindowState.js";
import { loadBridgeThreadRecord, saveBridgeThreadRecord } from "../out/epicHandshake/codexThread/threadRecord.js";
import { clearTurnFlags, writeInFlightFlag, writeProcessingFlag } from "../out/epicHandshake/codexTurn/turnFlags.js";
import { ItemIcon } from "../out/epicHandshake/statusBar/itemIcon.js";
import { EpicHandshakeStatusBarItem } from "../out/epicHandshake/statusBar/statusBarItem.js";
import { pickWaitMode } from "../out/shared/bridge/bridgeFlags.js";
import { readOpenCodeBeat } from "../out/shared/bridge/openCodeBeat.js";

const here = workspaceHash(workspace);
const CALL = join(workspaceFolders(here).openCodeRoutes, "heartbeat.json");
const icon = (name) => `$(wat321-${name})`;
const [ARROW, EMPTY] = [icon("square-arrow-right"), icon("square")];
const idle = { workspacePath: workspace, phase: "idle", latchedStage: null, returning: false, paused: false, waitMode: "standard", heartbeat: null };
const stage = (latchedStage, waitMode) => ({ ...idle, phase: "stage", latchedStage, waitMode, heartbeat: { target: "codex" } });

beforeEach((t) => {
  rmSync(EPIC_HANDSHAKE_DIR, { recursive: true, force: true });
  rmSync(CALL, { force: true });
  mkdirSync(EPIC_HANDSHAKE_DIR, { recursive: true });
  // An even second, where a blinking icon shows its first half.
  t.mock.timers.enable({ apis: ["Date"], now: Math.floor(Date.now() / 2_000) * 2_000 });
});

/** An icon with its own memory. Each call says what it shows now. */
function item() {
  let [snapshot, mail] = [idle, null];
  const picker = new ItemIcon({ snapshot: () => snapshot }, { snapshot: () => mail });
  return (stage = idle, { late = 0, ageMs = 60_000 } = {}) => {
    [snapshot, mail] = [stage, { pendingCount: late, newestAgeMs: late ? ageMs : null }];
    return picker.pick(workspace);
  };
}

describe("a question to Codex", () => {
  test("shows its own way of waiting, whatever is picked for the others", () => {
    pickWaitMode(here, "adaptive");
    writeInFlightFlag(workspace);
    assert.equal(item()(stage("working", "standard")), ARROW);
    pickWaitMode(here, "standard");
    assert.equal(item()(stage("working", "adaptive")), icon("square-three"));
  });

  test("blinks from the way there to the work, and shows a tick once it's back", (t) => {
    const paint = item();
    writeInFlightFlag(workspace);
    assert.equal(paint(), ARROW);
    t.mock.timers.tick(1_000);
    assert.equal(paint(), EMPTY);
    writeProcessingFlag(workspace);
    t.mock.timers.tick(3_000);
    assert.equal(paint(), icon("square-info"));
    assert.equal(paint(stage("complete", "adaptive")), icon("square-five"));
    rmSync(EPIC_HANDSHAKE_DIR, { recursive: true });
    mkdirSync(EPIC_HANDSHAKE_DIR);
    saveBridgeThreadRecord({ ...loadBridgeThreadRecord(workspace), lastSuccessAt: new Date().toISOString() });
    assert.equal(paint(), icon("square-check"));
    t.mock.timers.tick(2_000);
    assert.equal(paint(), icon("epic-handshake"));
  });
});

describe("a call to OpenCode or the local model", () => {
  const call = (waitMode) => {
    mkdirSync(dirname(CALL), { recursive: true });
    writeFileSync(CALL, JSON.stringify({ phase: "calling", startedAt: new Date().toISOString(), alias: "Local LLM", model: "m", timeoutMs: 60_000, waitMode }));
  };

  test("walks through its stages when adaptive is picked and somebody waits", () => {
    pickWaitMode(here, "adaptive");
    // One of an older server doesn't say how it waits. Those only wrote it when somebody did.
    for (const [mode, shown, readAs] of [["fire-and-forget", ARROW, "fire-and-forget"], ["standard", icon("square-one"), "standard"], [undefined, icon("square-one"), "standard"]]) {
      call(mode);
      assert.deepEqual([item()(), readOpenCodeBeat(here).waitMode], [shown, readAs], mode);
    }
    rmSync(CALL);
    assert.equal(readOpenCodeBeat(here), null);
  });
});

test("a pause comes before everything, and then a turn, late replies and a failure, in that order", () => {
  saveBridgeThreadRecord({ ...loadBridgeThreadRecord(workspace), consecutiveFailures: 1 });
  writeInFlightFlag(workspace);
  assert.equal(item()({ ...idle, paused: true }, { late: 1 }), icon("square-pause"));
  assert.equal(item()(idle, { late: 1 }), ARROW);
  clearTurnFlags(workspace);
  assert.match(item()(idle, { late: 1 }), /mail/);
  assert.equal(item()(idle, { late: 1, ageMs: 6 * 60_000 }), icon("square-alert"), "a reply nobody takes doesn't hide it for good");
  assert.equal(item()(), icon("square-alert"));
});

test("a pause shows without a folder too, where it stops OpenCode", (t) => {
  standIn.openFolders();
  t.after(() => standIn.openFolders(workspace));
  const stages = new BridgeStageCoordinator({ emit() {} });
  t.after(() => stages.dispose());
  const picker = new ItemIcon(stages, { snapshot: () => ({ pendingCount: 0, newestAgeMs: null }) });
  for (const [paused, shown] of [[true, "square-pause"], [false, "epic-handshake"]]) {
    setPaused(paused);
    stages.look();
    assert.equal(picker.pick(null), icon(shown));
  }
});

test("the item is only there while the bridge is on, and VS Code only hears what's new", (t) => {
  const calls = [];
  let text = "";
  const bar = { get text() { return text; }, set text(next) { calls.push((text = next)); }, show: () => calls.push("show"), hide: () => calls.push("hide"), dispose() {} };
  t.mock.method(vscode.window, "createStatusBarItem", () => bar);
  const shown = new EpicHandshakeStatusBarItem({ on: () => ({ dispose() {} }) }, { snapshot: () => idle }, { snapshot: () => ({ pendingCount: 0, newestAgeMs: null }) });
  for (const isOn of [false, true, true, true, false, false, true]) shown.refresh(isOn);
  assert.deepEqual(calls, [icon("epic-handshake"), "show", "hide", "show"]);
});
