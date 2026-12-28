// The script Claude runs from its shell to have Codex's session compacted: one line and an exit code.
import { openBridge } from "./support/bridgeServer.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";

describe("compacting Codex's session", { concurrency: true }, () => {
  test("is a request in the mailbox, and the line says what became of it", async (t) => {
    const bridge = await openBridge(t);
    for (const [intent, line, code] of [["assessment", "Compacted (S3).", 0], ["blocker", "Codex reported an error.", 1]]) {
      const run = bridge.compact("testws");
      const id = await bridge.nextPrompt();
      assert.match(bridge.promptText(id), /^intent: compact$/m);
      bridge.answer(id, line, { intent });
      assert.deepEqual(await run, { code, text: `${line}\n` });
      assert.deepEqual(bridge.replies(), []);
    }
  });

  test("is taken back when no window starts it, and left when one has", async (t) => {
    const bridge = await openBridge(t, { fastClock: true });
    const alone = await bridge.compact("testws");
    assert.equal(alone.code, 1);
    assert.match(alone.text, /did not get to the request within 6 minutes, so nothing was compacted/);
    assert.deepEqual(bridge.prompts(), []);
    const run = bridge.compact("testws");
    bridge.claim(await bridge.nextPrompt());
    assert.match((await run).text, /still compacting after 6 minutes/);
    assert.equal(bridge.prompts().length, 1);
  });

  test("doesn't start while the bridge is paused, or without a workspace", async (t) => {
    const bridge = await openBridge(t, { fastClock: true });
    bridge.raiseFlag("paused");
    const { code, text } = await bridge.compact("testws");
    assert.equal(code, 1);
    assert.match(text, /is paused, so nothing was compacted/);
    for (const args of [[], ["../elsewhere"]]) assert.equal((await bridge.compact(...args)).code, 2);
    assert.deepEqual(bridge.prompts(), []);
    // What the help page has for a session without a folder. No window takes mail there.
    const folderless = await bridge.compact("default");
    assert.equal(folderless.code, 1);
    assert.match(folderless.text, /needs a folder that is open in VS Code/);
    assert.equal(existsSync(join(dirname(bridge.dirs.prompts), "default")), false);
  });

  test("is one command, which the help page has ready", async (t) => {
    const bridge = await openBridge(t);
    const [{ text }] = (await bridge.request("resources/read", { uri: "bridge://docs/codex/compact" })).contents;
    const [, script, id] = /^node "([^"]+)" (\S+)$/m.exec(text);
    assert.equal(id, "testws");
    assert.match(readFileSync(script, "utf8"), /process\.argv/);
  });
});
