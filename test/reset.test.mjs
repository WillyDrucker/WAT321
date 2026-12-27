// Reset WAT321: which settings and files go, what it leaves alone, and that it names every place that
// refused, since a value left behind there still applies.
import { home, standIn, vscode, workspace } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { clientStateDir } from "../out/engine/openWorkspace.js";
import { registerResetCommand } from "../out/reset/resetCommand.js";

const FOLDER_SETTINGS = join(workspace, ".vscode", "settings.json");
const WORKSPACE_FILE = join(home, "example.code-workspace");
/** Two settings VS Code only takes at the user scope, so its API can't clear them from a file. */
const STALE = "wat321.notifications.mode";
const STALE_TOO = "wat321.enableOpenCode";

beforeEach(() => {
  standIn.reset();
  standIn.openFolders(workspace);
  for (const path of [FOLDER_SETTINGS, WORKSPACE_FILE, join(home, ".wat321")]) rmSync(path, { recursive: true, force: true });
  mkdirSync(dirname(FOLDER_SETTINGS), { recursive: true });
  registerResetCommand(vscode.extensionContext(), () => {});
});

/** Runs Reset with the dialog answered, and returns what it said at the end. */
async function reset(answer = "Clear Everything") {
  standIn.answers.push(answer);
  await vscode.commands.executeCommand("wat321.clearAllSettings");
  return standIn.messages.at(-1);
}

/** Resets with `text` as a settings file, and returns what's left in it. */
async function resetFile(text, file = FOLDER_SETTINGS) {
  writeFileSync(file, text);
  await reset();
  return readFileSync(file, "utf8");
}

test("every scope goes back to the defaults, and other extensions' settings stay", async () => {
  standIn.settings.user = { "wat321.displayMode": "Compact", "editor.tabSize": 2 };
  standIn.settings.workspace = { "wat321.enableHeatmap": false };
  assert.match(await reset(), /All defaults restored/);
  assert.deepEqual(standIn.settings.user, { "editor.tabSize": 2, "wat321.epicHandshake.enabled": false, "wat321.clearAllData": false });
  assert.deepEqual(standIn.settings.workspace, {});
});

test("the window's stored state and the shared caches go", async () => {
  const stored = [join(clientStateDir(), "state.json"), join(home, ".wat321", "claude-usage.cache.json")];
  for (const file of stored) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "{}");
  }
  await reset();
  assert.deepEqual(stored.filter((file) => existsSync(file)), []);
});

test("Cancel changes nothing but the checkbox", async () => {
  standIn.settings.user = { "wat321.displayMode": "Compact", "wat321.clearAllData": true };
  await reset("Cancel");
  assert.deepEqual(standIn.settings.user, { "wat321.displayMode": "Compact", "wat321.clearAllData": false });
});

test("a setting VS Code won't clear at the folder is taken out of its file", async () => {
  assert.equal(await resetFile(`{\n  "${STALE}": "Off",\n  "editor.tabSize": 2\n}\n`), `{\n  "editor.tabSize": 2\n}\n`);
  assert.equal(await resetFile(`{\n  "editor.tabSize": 2,\n  "${STALE}": "Off"\n}\n`), `{\n  "editor.tabSize": 2\n}\n`);
  assert.equal(await resetFile(`{"${STALE}": "Off", "editor.tabSize": 2}`), `{"editor.tabSize": 2}`);
  assert.equal(await resetFile(`{"${STALE}": "Off"}`), `{}`);
});

test("comments stay, wherever they stand", async () => {
  assert.equal(
    await resetFile(`{\n  "${STALE}": "Off" /* keep this note */,\n  "editor.tabSize": 2\n}\n`),
    `{\n  /* keep this note */\n  "editor.tabSize": 2\n}\n`
  );
  assert.equal(await resetFile(`{\n  "${STALE}": "Off", // why\n  "editor.tabSize": 2\n}\n`), `{\n  // why\n  "editor.tabSize": 2\n}\n`);
  assert.equal(
    await resetFile(`{\n  // theirs\n  "editor.tabSize": 2, // two\n  "${STALE}": "Off"\n}\n`),
    `{\n  // theirs\n  "editor.tabSize": 2 // two\n}\n`
  );
});

test("a setting written more than once goes completely", async () => {
  const copies = Array.from({ length: 70 }, () => `  "${STALE}": "Off",\n`).join("");
  assert.equal(await resetFile(`{\n${copies}  "editor.tabSize": 2\n}\n`), `{\n  "editor.tabSize": 2\n}\n`);
});

test("a workspace file is cleaned in every `settings` it holds, and only there", async () => {
  vscode.workspace.workspaceFile = vscode.Uri.file(WORKSPACE_FILE);
  const text = `{"folders": [], "${STALE}": "mine", "settings": {"${STALE}": "Off"}, "settings": {"a": 1, "${STALE_TOO}": true}}`;
  assert.equal(await resetFile(text, WORKSPACE_FILE), `{"folders": [], "${STALE}": "mine", "settings": {}, "settings": {"a": 1}}`);
  assert.match(standIn.messages.at(-1), /All defaults restored/);
});

test("a workspace with no folders gets its settings cleared too", async () => {
  vscode.workspace.workspaceFolders = undefined;
  vscode.workspace.workspaceFile = vscode.Uri.file(WORKSPACE_FILE);
  standIn.settings.workspace = { "wat321.displayMode": "Compact" };
  writeFileSync(WORKSPACE_FILE, `{"folders": []}`);
  await reset();
  assert.deepEqual(standIn.settings.workspace, {});
});

test("a file that isn't valid is left alone and named", async () => {
  assert.equal(await resetFile(`{ "${STALE}": "Off" `), `{ "${STALE}": "Off" `);
  assert.match(standIn.messages.at(-1), /except where the change was refused: the settings file of "workspace"/);
});

test("an empty settings file is no problem", async () => {
  assert.equal(await resetFile(""), "");
  assert.match(standIn.messages.at(-1), /All defaults restored/);
});

test("a file that can't be read is named", async () => {
  mkdirSync(FOLDER_SETTINGS);
  assert.match(await reset(), /the settings file of "workspace", which could not be read/);
});

test("a scope that refuses is named, the checkbox included", async () => {
  standIn.settings.workspace = { "wat321.displayMode": "Compact" };
  standIn.refusesWrite = (scope) => scope === "workspace";
  assert.match(await reset(), /refused: the workspace settings\./);

  standIn.refusesWrite = (_scope, key) => key === "wat321.clearAllData";
  standIn.settings.user = { "wat321.clearAllData": true };
  assert.match(await reset(), /refused: the user settings\./);
});
