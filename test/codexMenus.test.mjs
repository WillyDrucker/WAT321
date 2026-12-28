// The bridge's menus for Codex: what the rows say, what a turn locks, and that a click changes what the next
// prompt goes out with.
import { home, standIn, vscode, workspace } from "./support/extensionHost.mjs";
import { appServer, model, quiet } from "./support/codexAppServer.mjs";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { beforeEach, describe, test } from "node:test";

const load = createRequire(import.meta.url);
const { askModelList } = load("../out/epicHandshake/codexSettings/codexModelList.js");
const { readSessionPin } = load("../out/epicHandshake/codexSettings/codexSessionPin.js");
const { readCodexSandboxOverride } = load("../out/epicHandshake/codexSettings/codexSandboxOverride.js");
const { loadBridgeThreadRecord, saveBridgeThreadRecord } = load("../out/epicHandshake/codexThread/threadRecord.js");
const { clearTurnFlags, writeInFlightFlag } = load("../out/epicHandshake/codexTurn/turnFlags.js");
const { showMainMenu } = load("../out/epicHandshake/statusBar/mainMenu.js");
const { writeHeartbeat } = load("../out/engine/turnHeartbeat.js");
const { workspaceHash } = load("../out/engine/workspaceHash.js");
const { pickWaitMode, setBridgePaused } = load("../out/shared/bridge/bridgeFlags.js");

const here = workspaceHash(workspace);
const FAST = { id: "priority", name: "Fast", description: "1.5x speed" };
const LAST = ["🟡 PAUSE | Blocks new prompts until you resume.", "🔴 CANCEL | Request to stop Codex's current turn."];

/** Opens the main menu and picks the rows with these labels, one menu after the other. Returns the last one,
 * and in `before` the one before it. */
async function choose(...labels) {
  let last = null;
  vscode.window.showQuickPick = async (rows, { title }) => {
    last = { ...(last && { before: { title: last.title, rows: last.rows } }), title, rows: rows.map(({ label, description, detail }) => [label, description, detail].filter(Boolean).join(" | ")) };
    const next = labels.shift();
    const row = next && rows.find(({ label }) => next.test(label));
    assert.ok(!next || row, `no row ${next} in\n${last.rows.join("\n")}`);
    return row;
  };
  await showMainMenu();
  Object.defineProperty(last, "before", { enumerable: false });
  return last;
}
const record = (more) => saveBridgeThreadRecord({ ...loadBridgeThreadRecord(workspace), ...more });

beforeEach(async () => {
  standIn.reset();
  standIn.openFolders(workspace);
  for (const dir of [".wat321", ".codex"]) rmSync(join(home, dir), { recursive: true, force: true });
  setBridgePaused(here, false);
  pickWaitMode(here, "adaptive");
  await askModelList(
    appServer({
      models: [
        model("own", { isDefault: true, displayName: "Own", description: "The usual one. For most things.", serviceTiers: [FAST] }),
        model("old", { displayName: "Old", description: "Older", upgradeInfo: { model: "own", retirementAt: 1 } }),
        model("secret", { displayName: "Secret", hidden: true }),
      ],
    }),
    quiet
  );
});

describe("the main menu", () => {
  const RESTART = "RESTART EPIC HANDSHAKE BRIDGE | Cancel, clear and restart bridge.";

  test("before the first session", async () => {
    assert.deepEqual(await choose(), {
      title: "WAT321 Epic Handshake",
      rows: [
        "RETRIEVE LATE REPLIES (0) | No pending replies right now.",
        "MANAGE CODEX | Switch, reset, delete, or change model settings.",
        "WAIT MODE: ADAPTIVE | Click to switch to FIRE & FORGET.",
        RESTART,
        ...LAST,
      ],
    });
  });

  test("with a session that failed, OpenCode and the local model", async () => {
    record({ threadId: "t", sessionCounter: 3, consecutiveFailures: 1, lastError: "it broke" });
    standIn.settings.user = { "wat321.enableOpenCode": true, "wat321.localEndpoint": "http://127.0.0.1:1" };
    const { rows } = await choose();
    assert.deepEqual(rows.slice(1, 4), [
      "MANAGE CODEX (S3) | Switch, reset, delete, or change model settings.",
      "MANAGE OPENCODE | List, resume, or manage OpenCode sessions.",
      "MANAGE LOCAL LLM | List, resume, or manage local LLM sessions.",
    ]);
    assert.equal(rows[5], "CLEAR | Clears bridge errors, only if there's something to clear. | Last error: it broke");
    assert.equal(rows[6], `${RESTART} Resumes (S3) on next prompt.`);
    await choose(/^CLEAR/);
    assert.equal(loadBridgeThreadRecord(workspace).consecutiveFailures, 0);
  });

  test("during a turn, and one that looks stuck", async () => {
    writeInFlightFlag(workspace);
    const now = Date.now();
    const beat = { dispatchId: "a", target: "codex", workspaceHash: here, stage: "writing", activeTool: "shell_command", lastProgressAt: now };
    writeHeartbeat({ ...beat, lastActivityAt: now - 5_000, stageEnteredAt: { writing: now - 240_000 } });
    const { rows } = await choose();
    assert.match(rows[0], /^BRIDGE STATUS \| Live snapshot of the in-flight Codex turn \| 4\/5 writing for 4m.* \| last update 5s ago \| tool: shell_command$/);
    assert.equal(rows[3], "WAIT MODE: ADAPTIVE (Disabled - Message In-Flight) | Unlocks automatically when the bridge turn finishes.");
    writeHeartbeat({ ...beat, lastActivityAt: now - 90_000, stageEnteredAt: { writing: now - 240_000 } });
    assert.match((await choose()).rows[0], /Stage 4\/5 has not advanced.*looks stuck on flush - consider CANCEL$/);
    writeHeartbeat({ ...beat, stage: "working", lastActivityAt: now - 90_000 });
    assert.match((await choose()).rows[0], /3\/5 working.*no recent activity - watching$/);
  });

  test("a click on the way of waiting switches it, a pause hides it, and a cancel needs a turn", async () => {
    await choose(/^WAIT MODE/);
    assert.match((await choose()).rows[2], /^WAIT MODE: FIRE & FORGET \| Click to switch to ADAPTIVE\./);
    await choose(/PAUSE/);
    const { title, rows } = await choose();
    assert.equal(title, "WAT321 Epic Handshake (paused)");
    assert.deepEqual([rows.length, rows.at(-2)], [5, "🟢 RESUME | Lets new prompts through again."]);
    await choose(/CANCEL/);
    assert.match(standIn.messages.at(-1), /no Codex turn to cancel/);
  });
});

describe("the menu for Codex", () => {
  test("names the session, and locks what a turn needs", async () => {
    const rollout = join(home, ".codex", "sessions", "rollout-t.jsonl");
    mkdirSync(dirname(rollout), { recursive: true });
    writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { id: "t", cwd: workspace, model: "gone" } })}\n`);
    const name = `${basename(workspace)} Epic Handshake Claude-to-Codex S2`;
    writeFileSync(join(home, ".codex", "session_index.jsonl"), `${JSON.stringify({ id: "t", thread_name: name })}\n`);
    record({ threadId: "t", sessionCounter: 2 });
    const { title, rows } = await choose(/^MANAGE CODEX/);
    assert.equal(title, "Manage Codex");
    assert.deepEqual(rows, [
      "🔵 BACK",
      "CODEX MODEL SETTINGS: Default | Read-Only · Own · Medium",
      "CODEX SESSION: Epic Handshake Claude-to-Codex S2",
      "COMPACT CODEX SESSION (S2) | Free up context. | Codex replaces the session's history with its own summary.",
      "RESET CODEX SESSION | Fresh session on next prompt. | Keeps the old session visible in Codex's own history.",
      "DELETE CODEX SESSION (S2) | Remove the active session. | Deletes the currently active \"Epic Handshake\" session. Fresh session on next prompt.",
      "DELETE ALL CODEX SESSIONS (1) | Removes every bridge session for this workspace. | Fresh session on next prompt.",
      "REPAIR SESSIONS (1) | Repair stale sessions. | Attempts repairs if \"Epic Handshake\" session is experiencing a problem.",
      ...LAST,
    ]);
    writeInFlightFlag(workspace);
    const locked = (await choose(/^MANAGE CODEX/)).rows;
    assert.deepEqual(locked.map((row) => row.includes("(Disabled - Message In-Flight)")), [false, ...Array(7).fill(true), false, false]);
    await choose(/^MANAGE CODEX/, /^CODEX SESSION/);
    assert.match(standIn.messages.at(-1), /locked while a bridge turn is in flight/);
    clearTurnFlags(workspace);
  });

  test("without a session", async () => {
    const { rows } = await choose(/^MANAGE CODEX/);
    assert.deepEqual(rows.slice(2, 7), [
      "CODEX SESSION: Created on next prompt to Codex",
      "COMPACT CODEX SESSION | Free up context.",
      "RESET CODEX SESSION | Fresh session on next prompt. | Keeps the old session visible in Codex's own history.",
      "DELETE CODEX SESSION | Remove the active session.",
      "DELETE ALL CODEX SESSIONS (0) | Nothing to clear right now.",
    ]);
  });
});

describe("the Codex settings", () => {
  const settings = (...labels) => choose(/^MANAGE CODEX/, /^CODEX MODEL SETTINGS/, ...labels);
  const picks = () => {
    const { model: slug, effort, serviceTier } = readSessionPin(workspace);
    return [slug, effort, serviceTier, readCodexSandboxOverride(here)];
  };

  test("start on what Codex recommends, and say so", async () => {
    assert.deepEqual(await settings(), {
      title: "Codex Model Settings",
      rows: [
        "🔵 BACK",
        "MODEL: OWN *default* | Click to change model.",
        "EFFORT: MEDIUM *default* | Click to change effort.",
        "SPEED: STANDARD *default* | Click to switch to FAST: 1.5x speed.",
        "SANDBOX PERMISSION: READ-ONLY *default* | Click to switch to FULL-ACCESS.",
        ...LAST,
      ],
    });
  });

  test("change with a click each, and the menu stays open", async () => {
    const { rows } = await settings(/^SPEED/, /^SANDBOX/, /^EFFORT/, /^HIGH/);
    assert.deepEqual(picks(), ["own", "high", "priority", "full-access"]);
    assert.deepEqual(rows.slice(2, 5), [
      "EFFORT: HIGH | Click to change effort.",
      "SPEED: FAST | Click to switch to STANDARD.",
      "SANDBOX PERMISSION: FULL-ACCESS | Click to switch to READ-ONLY.",
    ]);
    assert.equal((await choose(/^MANAGE CODEX/)).rows[1], "CODEX MODEL SETTINGS | Full-Access · Own · High · Fast");
    const again = await settings(/^SPEED/, /^SANDBOX/);
    assert.equal(again.rows[4], "SANDBOX PERMISSION: READ-ONLY | Click to switch to FULL-ACCESS.", "a sandbox somebody chose is no default");
  });

  test("list the models Codex has, the hidden ones apart, and a warning on one that's going", async () => {
    // Closing the list leads back to the settings.
    const { title, rows } = (await settings(/^MODEL/)).before;
    assert.equal(title, "Codex model");
    assert.deepEqual(rows.slice(0, 7), [
      "🔵 BACK",
      "✔️ OWN *default* - The usual one",
      "⚠ OLD - Retired, Codex recommends Own",
      "Unlisted by Codex",
      "SECRET",
      "⌨️ PIN A MODEL BY SLUG | Type a slug Codex has not listed yet.",
      "🔄 REFRESH MODELS | Ask Codex again. New models appear as OpenAI enables them for your account.",
    ]);
    const after = await settings(/^MODEL/, /^⚠ OLD/);
    assert.equal(after.rows[1], "MODEL: ⚠ OLD | Retired, Codex recommends Own. Click to change model.");
    assert.equal(picks()[0], "old");
  });

  test("take a model by hand, with a yes when Codex doesn't know it", async () => {
    standIn.answers.push("  brand-new ", "Pin it");
    const { rows } = await settings(/^MODEL/, /PIN A MODEL/);
    assert.equal(picks()[0], "brand-new");
    assert.equal(rows[1], "MODEL: BRAND-NEW (unlisted) | Click to change model.");
    assert.equal(rows.some((row) => row.startsWith("SPEED")), false);
    standIn.answers.push("other", "Cancel");
    await settings(/^MODEL/, /PIN A MODEL/);
    assert.equal(picks()[0], "brand-new");
    standIn.answers.push("secret");
    await settings(/^MODEL/, /PIN A MODEL/);
    assert.equal(picks()[0], "secret");
  });

  test("say so when a change couldn't be saved", async (t) => {
    t.mock.method(load("../out/engine/fs/atomicWrite.js"), "writeFileAtomic", () => false);
    for (const row of [[/^MODEL/, /^SECRET/], [/^EFFORT/, /^HIGH/], [/^SPEED/], [/^SANDBOX/]]) {
      standIn.messages.length = 0;
      await settings(...row);
      assert.match(standIn.messages.join(), /the session change could not be saved\. Try again\.$/, row[0]);
    }
    assert.deepEqual(picks(), ["own", "medium", "default", "read-only"]);
  });

  test("a pause or a way back in a list of values changes nothing", async () => {
    const { title } = await settings(/^EFFORT/, /BACK/);
    assert.equal(title, "Codex Model Settings");
    await settings(/^EFFORT/, /PAUSE/);
    assert.equal((await choose()).title, "WAT321 Epic Handshake (paused)");
    assert.deepEqual(picks(), ["own", "medium", "default", "read-only"]);
  });
});
