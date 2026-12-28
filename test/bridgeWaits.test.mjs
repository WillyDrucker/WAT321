// Waiting for Codex: one wait at a time per workspace, what a wait says when it ends without an answer, and
// that a cancelled one takes nothing.
import { heldBy, openBridge, pause, until } from "./support/bridgeServer.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmdirSync, utimesSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

const BUSY = /already in flight/;
const DETACHED = /Fire-and-forget dispatch complete/;

describe("a wait for Codex", { concurrency: 5 }, () => {
  test("brings the answer back under its prompt, and leaves nothing behind", async (t) => {
    const bridge = await openBridge(t);
    for (const [adaptive, mode, waitMode] of [[false, "sync", "standard"], [true, "adaptive", "adaptive"]]) {
      const ask = bridge.ask({ prompt: "hello there", adaptive, timeout_sec: 60 });
      const id = await bridge.nextPrompt();
      assert.match(bridge.promptText(id), new RegExp(`^wait_mode: ${waitMode}$[^]*^hello there$`, "m"));
      const { envelopeId, mode: waits, pid, host } = bridge.wait();
      assert.deepEqual([envelopeId, waits, pid, host], [id, mode, bridge.pid, hostname()]);
      const reply = bridge.answer(id, "the answer");
      const { text } = await ask.result;
      assert.ok(text.includes("the answer") && text.includes("> **Codex:** hello there"), text);
      assert.ok(bridge.delivered().includes(reply) && !bridge.replies().includes(reply));
      assert.equal(bridge.wait(), null);
    }
  });

  test("whose turn failed is an error, as it is from the other models", async (t) => {
    const bridge = await openBridge(t, { fastPolls: true });
    const ask = bridge.ask({ prompt: "x", timeout_sec: 60 });
    bridge.answer(await bridge.nextPrompt(), "The turn ended without a reply.", { intent: "blocker" });
    assert.deepEqual(await ask.result, { text: "The turn ended without a reply.", isError: true });
  });

  test("keeps a second prompt out for as long as its turn shows life", async (t) => {
    const bridge = await openBridge(t);
    const ask = bridge.ask({ prompt: "a long job", adaptive: true, timeout_sec: 600 });
    const id = await bridge.nextPrompt();
    bridge.claim(id);
    bridge.beat(id);
    bridge.setWait({ ...bridge.wait(), startedAt: Date.now() - 5 * 60_000 });
    assert.match((await bridge.ask({ prompt: "second" }).result).text, BUSY);
    assert.deepEqual(bridge.prompts(), [id]);
    bridge.answer(id, "done at last");
    assert.match((await ask.result).text, /done at last/);
  });

  test("of another session keeps everybody out until that session's server is gone", async (t) => {
    const bridge = await openBridge(t);
    bridge.setWait(heldBy(process.pid));
    assert.match((await bridge.ask({ prompt: "x", timeout_sec: 5 }).result).text, BUSY);
    assert.match((await bridge.ask({ prompt: "x", fire_and_forget: true }).result).text, BUSY);
    assert.deepEqual(bridge.prompts(), []);
    // Its turn may still run, but nobody waits for it any more.
    const orphan = bridge.queuePrompt();
    bridge.beat(orphan);
    bridge.setWait(heldBy(spawnSync(process.execPath, ["-e", ""]).pid, orphan));
    const ask = bridge.ask({ prompt: "x", timeout_sec: 60 });
    const id = await bridge.nextPrompt();
    assert.deepEqual([bridge.wait().envelopeId, bridge.wait().pid], [id, bridge.pid]);
    assert.deepEqual(bridge.waitLeftovers(), []);
    bridge.answer(id, "mine");
    assert.match((await ask.result).text, /mine/);
  });

  test("of an older server, which names no process, holds while its prompt is there and its time isn't up", async (t) => {
    const bridge = await openBridge(t);
    bridge.setWait({ envelopeId: randomUUID() });
    assert.match((await bridge.ask({ prompt: "x", fire_and_forget: true }).result).text, DETACHED);
    const envelopeId = bridge.queuePrompt();
    const startedAt = Date.now() - 5 * 60_000;
    bridge.setWait({ envelopeId, startedAt, timeoutSec: 600 });
    assert.match((await bridge.ask({ prompt: "x", fire_and_forget: true }).result).text, BUSY);
    bridge.setWait({ envelopeId, startedAt, timeoutSec: 60 });
    assert.match((await bridge.ask({ prompt: "x", fire_and_forget: true }).result).text, DETACHED);
  });

  test("isn't begun when nobody else could see it", async (t) => {
    const bridge = await openBridge(t, { fastPolls: true });
    // A folder has its name, so the wait can't be written down.
    const inTheWay = join(bridge.handshake, "wait-status.testws.json");
    mkdirSync(inTheWay);
    utimesSync(inTheWay, 0, 0);
    const { text, isError } = await bridge.ask({ prompt: "x", timeout_sec: 60 }).result;
    assert.ok(isError && /nothing was sent/.test(text), text);
    assert.deepEqual(bridge.prompts(), []);
  });

  test("that ends without an answer says where the prompt stands", async (t) => {
    const bridge = await openBridge(t, { fastClock: true });
    const wait = async (stage) => {
      const ask = bridge.ask({ prompt: "x", timeout_sec: 60 });
      const id = await bridge.nextPrompt();
      stage(id);
      const { text } = await ask.result;
      const stays = bridge.prompts().includes(id);
      bridge.dropPrompt(id);
      return [text, stays];
    };
    const [nobody, staysThen] = await wait(() => {});
    assert.match(nobody, /within 60s, so it was withdrawn and nothing ran/);
    assert.equal(staysThen, false);
    const [claimed] = await wait((id) => bridge.claim(id));
    assert.match(claimed, /The turn is still running/);
    const gone = { acquiredAt: Date.now(), pid: spawnSync(process.execPath, ["-e", ""]).pid, host: hostname() };
    const [crashed, staysForAWindow] = await wait((id) => writeFileSync(join(bridge.dirs.prompts, `${id}.md.claim`), JSON.stringify(gone)));
    assert.doesNotMatch(crashed, /nothing ran|again after that/, "a window had begun with it");
    assert.equal(staysForAWindow, true);
    const ahead = bridge.queuePrompt();
    const [queued, staysQueued] = await wait(() => bridge.beat(ahead));
    assert.match(queued, /queued behind another Codex turn/);
    assert.equal(staysQueued, true);
  });

  test("goes on behind another turn that's alive, and stops once nothing is", async (t) => {
    const bridge = await openBridge(t, { fastClock: true });
    const ahead = bridge.queuePrompt();
    const beating = setInterval(() => bridge.beat(ahead), 50);
    t.after(() => clearInterval(beating));
    bridge.beat(ahead);
    const startedAt = bridge.now();
    const ask = bridge.ask({ prompt: "x", adaptive: true, timeout_sec: 1_200 });
    const id = await bridge.nextPrompt();
    await pause(1_500);
    assert.ok(bridge.now() - startedAt > 120_000);
    bridge.answer(id, "worth the wait");
    assert.match((await ask.result).text, /worth the wait/);

    const next = bridge.ask({ prompt: "y", adaptive: true, timeout_sec: 1_200 });
    bridge.claim(await bridge.nextPrompt());
    clearInterval(beating);
    assert.match((await next.result).text, /no heartbeat from the bridge dispatcher for 1\d\ds \(threshold 120s\)/);
  });

  test("ends with the session that asked, and leaves the answer for the next one", async (t) => {
    const bridge = await openBridge(t);
    bridge.ask({ prompt: "x", timeout_sec: 60 });
    const id = await bridge.nextPrompt();
    bridge.hangUp();
    await until(() => bridge.wait() === null, "the end of the wait");
    const reply = bridge.answer(id, "nobody is there");
    await pause(700);
    assert.deepEqual(bridge.replies(), [reply]);
  });

  test("isn't begun for a prompt that can't be sent, and the late replies stay", async (t) => {
    const bridge = await openBridge(t);
    const late = bridge.leaveReply(randomUUID(), "from before", 60_000);
    rmdirSync(bridge.dirs.prompts);
    writeFileSync(bridge.dirs.prompts, "");
    const { text, isError } = await bridge.ask({ prompt: "x", timeout_sec: 60 }).result;
    assert.ok(isError && /nothing was sent/.test(text), text);
    assert.deepEqual([bridge.wait(), bridge.replies()], [null, [late]]);
  });

  test("that's cancelled takes nothing: its answer and the late ones stay for the next call", async (t) => {
    const bridge = await openBridge(t);
    const late = bridge.leaveReply(randomUUID(), "from before", 60_000);
    const ask = bridge.ask({ prompt: "x", timeout_sec: 60 });
    let answered = false;
    ask.result.then(() => (answered = true));
    const id = await bridge.nextPrompt();
    await until(() => !bridge.replies().includes(late), "the late reply's way out of the inbox");
    ask.cancel();
    await until(() => bridge.wait() === null, "the end of the wait");
    const reply = bridge.answer(id, "nobody is waiting");
    await pause(700);
    assert.equal(answered, false);
    assert.deepEqual(new Set(bridge.replies()), new Set([late, reply]));
  });
});

describe("whether a call waits", { concurrency: 5 }, () => {
  test("is what the workspace is set to, unless the call says otherwise", async (t) => {
    const bridge = await openBridge(t);
    bridge.raiseFlag("fire-and-forget");
    assert.match((await bridge.ask({ prompt: "x" }).result).text, DETACHED);
    const ask = bridge.ask({ prompt: "y", fire_and_forget: false, timeout_sec: 60 });
    const [first, second] = bridge.prompts().length > 1 ? bridge.prompts() : [await bridge.nextPrompt(), await bridge.nextPrompt()];
    const asked = [first, second].find((id) => bridge.promptText(id).includes("\ny\n"));
    bridge.answer(asked, "waited for");
    assert.match((await ask.result).text, /waited for/);
  });
});
