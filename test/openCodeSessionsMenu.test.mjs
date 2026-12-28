// The menu for OpenCode's and the local model's sessions: switch, reset and delete them. A prompt can make a
// session while a dialog is open, so each change goes onto what is there by then.
import { standIn, vscode, workspace } from "./support/extensionHost.mjs";
import { startOpenCode } from "./support/openCodeServe.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { bridgeStateDir, openCodeRoutesStateDir } from "../out/engine/openWorkspace.js";
import { isPaused, setPaused } from "../out/epicHandshake/bridgeWindowState.js";
import { showOpenCodeSessionsPicker } from "../out/epicHandshake/openCodeSessions/openCodeSessionsPicker.js";
import { pickRoute } from "../out/openCodeRoutes/statusBar/routePicker.js";

const route = (id, alias, kind, more) => ({ id, alias, model: id, kind, dataRetention: "retained", harnessProviderID: "opencode", ...more });
const PICKLE = route("big-pickle", "Big Pickle", "remote");
const OTHER = route("other", "Other One", "remote");
const LOCAL = route("local-llm", "Local LLM", "local", { loadedModel: "Qwen3-8B" });

const ALIASES = join(bridgeStateDir(), "session-aliases.json");
const save = (dir, name, value) => (mkdirSync(dir, { recursive: true }), writeFileSync(join(dir, name), JSON.stringify(value)));
const saveSessions = (sessions, active = null) =>
  save(bridgeStateDir(), "session-aliases.json", { opencode: sessions, local: {}, activeAliases: { opencode: active, local: null } });
const sessions = () => JSON.parse(readFileSync(ALIASES, "utf8"));
const S = (sessionId, instanceId = "big-pickle") => ({ sessionId, instanceId });

/** Opens the menu and picks the rows with these labels, one menu after the other. Returns all it showed. */
async function choose(target, ...labels) {
  const shown = [];
  vscode.window.showQuickPick = async (rows, { title }) => {
    shown.push({ title, rows: rows.map(({ label, description }) => (description ? `${label} | ${description}` : label)) });
    const next = labels.shift();
    return next && rows.find(({ label }) => next.test(label));
  };
  return { result: await showOpenCodeSessionsPicker(target), shown, said: standIn.messages.at(-1) };
}

beforeEach(() => {
  for (const dir of [openCodeRoutesStateDir(), bridgeStateDir()]) rmSync(dir, { recursive: true, force: true });
  standIn.reset();
  standIn.openFolders(workspace);
  setPaused(false);
  save(openCodeRoutesStateDir(), "config.json", { enabled: true, activeInstanceId: "other", openCodeServerUrl: "", instances: [LOCAL, PICKLE, OTHER] });
  save(bridgeStateDir(), "config.json", { projectName: "Pickles" });
});

test("the menu names the model and the session the next prompt takes", async () => {
  const { shown } = await choose("opencode");
  assert.deepEqual(shown, [
    {
      title: "Manage OpenCode",
      rows: [
        "🔵 BACK",
        "OPENCODE MODEL: Other One | Click to change model.",
        "OPENCODE SESSION: Created on next prompt to OpenCode",
        "RESET OPENCODE SESSION | Fresh session on next prompt.",
        "DELETE OPENCODE SESSION | Remove the active session.",
        "DELETE ALL OPENCODE SESSIONS (0) | Nothing to clear right now.",
        shown[0].rows[6],
        shown[0].rows[7],
      ],
    },
  ]);
  assert.match(shown[0].rows[6], /PAUSE/);
  assert.match(shown[0].rows[7], /CANCEL/);
  saveSessions({ S1: S("a"), S2: S("b") }, "S2");
  const { rows } = (await choose("opencode")).shown[0];
  assert.equal(rows[2], "OPENCODE SESSION: Epic Handshake Claude-to-OpenCode S2");
  assert.deepEqual(rows.slice(4, 6), ["DELETE OPENCODE SESSION (S2) | Remove the active session.", "DELETE ALL OPENCODE SESSIONS (2) | Removes every bridge session for this workspace."]);
  const local = (await choose("local")).shown[0];
  assert.deepEqual([local.title, local.rows[1]], ["Manage Local LLM", "LOCAL LLM MODEL SETTINGS: Qwen3-8B | Click to open Local Endpoint settings."]);
});

test("back and cancel are for the menu above, pause and resume work here", async () => {
  assert.equal((await choose("opencode", /BACK/)).result, "back");
  assert.equal((await choose("opencode", /CANCEL/)).result, "cancel-turn");
  assert.equal((await choose("opencode", /PAUSE/)).shown.length, 1);
  assert.equal(isPaused(), true);
  assert.equal((await choose("opencode", /RESUME/)).shown.length, 2, "it opens again");
  assert.equal(isPaused(), false);
});

test("the model row opens the route picker, or the local endpoint's setting", async () => {
  await choose("opencode", /MODEL/);
  await choose("local", /MODEL/);
  assert.deepEqual(standIn.executed, ["wat321.modelBridge.pickActiveInstance", "workbench.action.openSettings"]);
});

test("a picked route says which session stays on its own, but not of one whose route is gone", async () => {
  save(openCodeRoutesStateDir(), "config.json", { enabled: true, activeInstanceId: "big-pickle", instances: [LOCAL, PICKLE, OTHER] });
  vscode.window.showQuickPick = async (rows) => rows.find(({ label }) => label === "Other One");
  for (const [route, stays] of [["big-pickle", " Session S1 stays on Big Pickle. Start a new session to use Other One."], ["dropped", ""], [null, ""]]) {
    saveSessions({ S1: S("a", route) }, "S1");
    await pickRoute("remote");
    assert.equal(standIn.messages.at(-1), `OpenCode: active instance set to Other One.${stays}`);
  }
});

test("another session can be made the active one", async (t) => {
  assert.match((await choose("opencode", /SESSION: /)).said, /No OpenCode sessions yet/);
  const openCode = await startOpenCode(t);
  const known = openCode.newSession();
  save(openCodeRoutesStateDir(), "config.json", { enabled: true, openCodeServerUrl: openCode.serve.url, openCodeServerPassword: openCode.serve.password, instances: [PICKLE, OTHER] });
  saveSessions({ S1: S("gone", "other"), S2: S(known.id, "dropped"), S3: S("bare", null) }, "S1");
  const { shown, said } = await choose("opencode", /SESSION: /, /S2/);
  assert.equal(shown[1].title, "Switch OpenCode session");
  assert.deepEqual(shown[1].rows.slice(0, 4).map((row) => row.replace(/ - +\d+.* ago/, " - long ago")), [
    "🔵 BACK",
    "✔️ Pickles Epic Handshake Claude-to-OpenCode S1 | Other One",
    "Pickles Epic Handshake Claude-to-OpenCode S2 | m  - long ago",
    "Pickles Epic Handshake Claude-to-OpenCode S3 | (no model)",
  ]);
  assert.equal(sessions().activeAliases.opencode, "S2");
  assert.equal(said, "Active OpenCode session: Pickles Epic Handshake Claude-to-OpenCode S2.");
  assert.equal((await choose("opencode", /SESSION: /, /CANCEL/)).result, "cancel-turn");
});

test("a reset starts anew with the next prompt and keeps the session", async () => {
  assert.match((await choose("opencode", /^RESET/)).said, /No active OpenCode session/);
  saveSessions({ S1: S("a") }, "S1");
  standIn.answers.push("Cancel");
  await choose("opencode", /^RESET/);
  assert.equal(sessions().activeAliases.opencode, "S1");
  standIn.answers.push("Reset");
  await choose("opencode", /^RESET/);
  assert.deepEqual([sessions().activeAliases.opencode, Object.keys(sessions().opencode)], [null, ["S1"]]);
});

test("a delete takes one or all, but none that a prompt made meanwhile", async () => {
  assert.match((await choose("opencode", /^DELETE OPENCODE/)).said, /No active OpenCode session to delete/);
  assert.match((await choose("opencode", /^DELETE ALL/)).said, /No OpenCode sessions to delete/);
  saveSessions({ S1: S("a"), S2: S("b") }, "S2");
  const ask = vscode.window.showWarningMessage;
  const meanwhile = (answer, ...saved) => (vscode.window.showWarningMessage = async () => (saveSessions(...saved), answer));
  meanwhile("Delete", { S1: S("a"), S2: S("b"), S3: S("c") }, "S3");
  await choose("opencode", /^DELETE OPENCODE/);
  assert.deepEqual([Object.keys(sessions().opencode), sessions().activeAliases.opencode], [["S1", "S3"], "S3"]);
  // S3 is another session by now, one that took over the name.
  meanwhile("Delete All", { S1: S("a"), S3: S("new"), S4: S("d") }, "S4");
  assert.match((await choose("opencode", /^DELETE ALL/)).said, /cleared 2 sessions/);
  assert.deepEqual([Object.keys(sessions().opencode), sessions().activeAliases.opencode], [["S3", "S4"], "S4"]);
  vscode.window.showWarningMessage = ask;
  standIn.answers.push("Delete All");
  await choose("opencode", /^DELETE ALL/);
  assert.deepEqual([sessions().opencode, sessions().activeAliases.opencode], [{}, null]);
});
