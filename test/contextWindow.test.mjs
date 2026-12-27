// Which window a Claude session counts against, 200K or 1M, when only its use and the settings tell.
import "./support/extensionHost.mjs";
import { claudeSettings, freshClaudeHome } from "./support/claudeSessions.mjs";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { SessionContextWindow } from "../out/sessionTokens/claude/sessionContextWindow.js";

const SONNET = "claude-sonnet-4-6";
const NATIVE = "claude-opus-5";
const [K200, M1] = [200_000, 1_000_000];

let windows;
let record;
beforeEach(() => {
  freshClaudeHome();
  claudeSettings({});
  windows = new SessionContextWindow();
  record = 0;
});
/** The window after a new usage record, or after another look at the last one. */
const after = (model, used) => windows.windowFor("session", model, used, ++record);
const again = (model, used) => windows.windowFor("session", model, used, record);

test("more than 200K proves 1M, also after a compact", () => {
  assert.equal(after(SONNET, 50_000), K200);
  assert.equal(after(SONNET, 300_000), M1);
  assert.equal(after(SONNET, 50_000), M1);
});

test("another model in between ends the proof, one that always runs at 1M too", () => {
  for (const other of ["claude-haiku-4-5", NATIVE]) {
    assert.equal(after(SONNET, 300_000), M1);
    after(other, 50_000);
    assert.equal(after(SONNET, 50_000), K200, other);
  }
});

test("the settings' 1M variant selects it, and turning it off ends the proof", () => {
  claudeSettings({ model: `${SONNET}[1m]` });
  assert.equal(after(SONNET, 50_000), M1);
  assert.equal(after(SONNET, 300_000), M1);
  claudeSettings({ model: SONNET });
  assert.equal(again(SONNET, 300_000), K200, "what was written before proves nothing about now");
  assert.equal(again(SONNET, 300_000), K200);
  assert.equal(after(SONNET, 50_000), K200);
  assert.equal(after(SONNET, 300_000), M1, "what's written now does");
});
