// Turning the bridge on and off. It runs only with Claude and a backend that's both turned on and
// installed, and the setting never says "on" for a bridge that isn't running.
import { standIn, vscode, workspace } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { beforeEach, test } from "node:test";

const load = createRequire(import.meta.url);
const clis = load("../out/epicHandshake/cliAvailability.js");
const { watchEnableSetting } = load("../out/epicHandshake/epicHandshakeEnableFlow.js");
const { workspaceHash } = load("../out/engine/workspaceHash.js");
const { pickedWaitMode, pickWaitMode } = load("../out/shared/bridge/bridgeFlags.js");

const settings = () => vscode.workspace.getConfiguration("wat321");
const set = (key, value) => settings().update(key, value, vscode.ConfigurationTarget.Global);
const isOn = () => settings().get("epicHandshake.enabled");
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((done) => setImmediate(done)); };

let done;
let installed;
beforeEach(async (t) => {
  done = [];
  installed = { Claude: true, Codex: false, OpenCode: true };
  for (const name of Object.keys(installed)) {
    t.mock.method(clis, `is${name}Available`, async () => (done.push(`look for ${name}`), typeof installed[name] === "function" ? installed[name]() : installed[name]));
  }
  standIn.settings.user = {};
  standIn.messages.length = 0;
  for (const name of ["installUnified", "uninstallUnified"]) standIn.commands.set(`wat321.bridge.${name}`, () => done.push(name));
  await set("enableOpenCode", true);
  const watch = watchEnableSetting({
    logger: { info() {}, warn() {} },
    startBridge: async () => void done.push("start"),
    stopBridge: async () => void done.push("stop"),
  });
  t.after(() => watch.dispose());
});
async function turnOn() {
  await set("epicHandshake.enabled", true);
  await settle();
}

test("on: it looks for the CLIs, tells Claude, then starts", async () => {
  await turnOn();
  assert.deepEqual(done, ["look for Claude", "look for Codex", "look for OpenCode", "installUnified", "start"]);
  assert.equal(isOn(), true);
  await set("epicHandshake.enabled", false);
  await settle();
  assert.deepEqual(done.slice(5), ["stop", "uninstallUnified"]);
});

test("on again keeps the way of waiting that's picked, and a project without one gets Adaptive", async () => {
  standIn.openFolders(workspace);
  const here = workspaceHash(workspace);
  for (const [picked, kept] of [["fire-and-forget", "fire-and-forget"], ["standard", "adaptive"]]) {
    pickWaitMode(here, picked);
    await turnOn();
    assert.equal(pickedWaitMode(here), kept);
    await set("epicHandshake.enabled", false);
    await settle();
  }
});

test("a backend that's installed but turned off isn't one, and nobody looks for it", async () => {
  await set("enableOpenCode", false);
  await turnOn();
  assert.ok(!done.includes("look for OpenCode"));
  assert.ok(!done.includes("start"));
  assert.equal(isOn(), false);
  assert.match(standIn.messages[0], /turned on in WAT321 settings and installed/);
});

test("nor is one that's turned off while WAT321 looks for it", async () => {
  installed.OpenCode = () => set("enableOpenCode", false).then(() => true);
  await turnOn();
  assert.ok(!done.includes("start"));
  assert.equal(isOn(), false);
});

test("without Claude, or without any backend turned on, it stays off", async () => {
  installed.Claude = false;
  await turnOn();
  assert.deepEqual([isOn(), done.includes("start")], [false, false]);
  assert.match(standIn.messages[0], /needs the Claude Code CLI/);
  await set("enableCodex", false);
  await set("enableOpenCode", false);
  done.length = standIn.messages.length = 0;
  await turnOn();
  assert.deepEqual([isOn(), done.includes("look for Claude")], [false, false]);
  assert.match(standIn.messages[0], /needs Claude plus Codex and\/or OpenCode/);
});

test("off again while it's still looking wins", async () => {
  installed.Claude = () => set("epicHandshake.enabled", false).then(() => true);
  await turnOn();
  assert.ok(!done.includes("start") && !done.includes("installUnified"));
  assert.equal(isOn(), false);
});

test("turning off its last backend turns the bridge off", async () => {
  await turnOn();
  await set("enableCodex", false);
  await settle();
  assert.equal(isOn(), true);
  await set("enableOpenCode", false);
  await settle();
  assert.equal(isOn(), false);
  assert.ok(done.includes("stop"));
});
