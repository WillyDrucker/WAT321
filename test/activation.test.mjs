// The extension as a whole, from start to end: the bridge is only installed when it can work, and the
// health report knows what happened since the start.
import { home, standIn, vscode, workspace } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import extension from "../out/extension.js";

const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done)); };
const setting = (key) => vscode.workspace.getConfiguration("wat321").get(key);

/** Starts the extension with these settings, with no CLI on the machine. */
async function start(t, settings) {
  standIn.settings.user = settings;
  // Asked for is enough. Run, they would put the bridge's files in place and start Claude's CLI.
  t.mock.method(standIn.commands, "set", (id, run) =>
    Map.prototype.set.call(standIn.commands, id, /\.(un)?installUnified$/.test(id) ? async () => {} : run)
  );
  const context = vscode.extensionContext();
  t.after(() => {
    extension.deactivate();
    // As VS Code does. A timer that outlives this keeps the test from ending.
    for (const subscription of context.subscriptions.reverse()) subscription.dispose();
  });
  extension.activate(context);
  await settle();
}
const installs = () => standIn.executed.filter((id) => id === "wat321.bridge.installUnified").length;

beforeEach((t) => {
  const path = process.env.PATH;
  process.env.PATH = "";
  t.after(() => (process.env.PATH = path));
  standIn.reset();
  standIn.openFolders(workspace);
});

test("a bridge that's on with no backend turned on is turned off, and never installed", async (t) => {
  await start(t, { "wat321.epicHandshake.enabled": true, "wat321.enableCodex": false, "wat321.enableOpenCode": false });
  assert.deepEqual([installs(), setting("epicHandshake.enabled")], [0, false]);
  assert.ok(standIn.messages.some((text) => /needs Claude plus Codex/.test(text)), standIn.messages.join("\n"));
});

test("one that can work is brought up to date once, and the health report has this start in it", async (t) => {
  await start(t, { "wat321.epicHandshake.enabled": true });
  assert.deepEqual([installs(), setting("epicHandshake.enabled")], [1, true]);
  await vscode.commands.executeCommand("wat321.showProviderHealth");
  const report = standIn.outputChannels.find(({ name }) => name === "WAT321 Health").lines.join("\n");
  assert.match(report, /activated claude/);
  assert.match(report, /activated codex/);
});

test("what's past its time goes with every start, also when the bridge is off", async (t) => {
  const bridge = join(home, ".wat321", "epic-handshake");
  // The prompts that older versions kept, and an image for a prompt from an hour ago.
  const [prompt, image] = [join(bridge, "sent", "codex", "ws", "a.md"), join(bridge, "attachments", "clipboard", "old.png")];
  const reply = join(bridge, "sent", "claude", "ws", "a.md");
  for (const path of [prompt, image, reply]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "x");
    utimesSync(path, Date.now() / 1_000 - 3_600, Date.now() / 1_000 - 3_600);
  }
  await start(t, { "wat321.epicHandshake.enabled": false });
  assert.deepEqual([prompt, image, reply].map(existsSync), [false, false, true]);
});
