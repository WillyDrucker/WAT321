// The names users' own settings hang on: shortcuts call the commands, settings files hold the keys, and
// VS Code remembers a hidden status bar item by its id. None of them may ever go or change.
import { standIn, vscode } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { SETTING } from "../out/engine/settingsKeys.js";
import extension from "../out/extension.js";

const COMMANDS = [
  "wat321.clearAllSettings",
  "wat321.showProviderHealth",
  "wat321.epicHandshake.enable",
  "wat321.epicHandshake.disable",
  "wat321.epicHandshake.manage",
  "wat321.epicHandshake.compactCodexSession",
  "wat321.epicHandshake.resetCodexSession",
  "wat321.epicHandshake.deleteCodexSession",
  "wat321.epicHandshake.deleteAllCodexSessions",
  "wat321.epicHandshake.restartCodexBridge",
  "wat321.epicHandshake.stageClipboardImage",
  "wat321.modelBridge.show",
  "wat321.modelBridge.setZenApiKey",
  "wat321.modelBridge.clearZenApiKey",
];
const SETTINGS = [
  "wat321.enableClaude",
  "wat321.enableCodex",
  "wat321.enableOpenCode",
  "wat321.localEndpoint",
  "wat321.displayMode",
  "wat321.usageDisplay",
  "wat321.enableHeatmap",
  "wat321.enableTokensPerSecondCounters",
  "wat321.statusBarPriority",
  "wat321.notifications.mode",
  "wat321.notifications.claude",
  "wat321.notifications.codex",
  "wat321.epicHandshake.enabled",
  "wat321.epicHandshake.suppressCodexNotifications",
  "wat321.clearAllData",
];
const STATUS_BAR_ITEMS = [
  "wat321.session",
  "wat321.claudeUsageStatus",
  "wat321.weekly",
  "wat321.codexSession",
  "wat321.codexUsageStatus",
  "wat321.codexWeekly",
  "wat321.sessionTokens",
  "wat321.codexSessionTokens",
  "wat321.epicHandshake",
  "wat321.modelBridge",
];

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const context = vscode.extensionContext();
const sorted = (names) => [...names].sort();

before(() => extension.activate(context));
after(() => {
  extension.deactivate();
  for (const subscription of context.subscriptions) subscription.dispose();
});

test("every command keeps its id", () => {
  assert.deepEqual(sorted(manifest.contributes.commands.map((c) => c.command)), sorted(COMMANDS));
});

test("every command in the menu does something", () => {
  assert.deepEqual(COMMANDS.filter((id) => !standIn.commands.has(id)), []);
});

test("the commands for OpenCode's key also answer to the other name they had", () => {
  const others = ["wat321.modelBridge.setOpenCodeApiKey", "wat321.modelBridge.clearOpenCodeApiKey"];
  assert.deepEqual(others.filter((id) => !standIn.commands.has(id)), []);
});

test("every setting keeps its key, in the manifest and in the code", () => {
  const declared = manifest.contributes.configuration.flatMap((section) => Object.keys(section.properties));
  assert.deepEqual(sorted(declared), sorted(SETTINGS));
  assert.deepEqual(sorted(Object.values(SETTING).map((key) => `wat321.${key}`)), sorted(SETTINGS));
});

test("every status bar item keeps its id", () => {
  assert.deepEqual(sorted(new Set(standIn.statusBarItems.map((item) => item.id))), sorted(STATUS_BAR_ITEMS));
});
