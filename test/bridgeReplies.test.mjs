// Collecting what came back while nobody waited: with the next prompt, all at once, or one by its id.
import { heldBy, openBridge, until } from "./support/bridgeServer.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";

const dispatchOf = (text) => /Dispatch id: ([0-9a-f-]{36})/.exec(text)[1];

describe("a late reply", { concurrency: 5 }, () => {
  test("comes along with the next answer, once", async (t) => {
    const bridge = await openBridge(t);
    const before = randomUUID();
    bridge.leaveReply(before, "from before", 60_000);
    const ask = bridge.ask({ prompt: "x", timeout_sec: 60 });
    bridge.answer(await bridge.nextPrompt(), "the answer");
    const { text } = await ask.result;
    assert.ok(text.includes("from before") && text.includes(`dispatch ${before}`) && text.includes("the answer"), text);
    assert.doesNotMatch(await bridge.say("wat321_bridge"), /from before/);
  });

  test("is collected with the others, each named by its prompt", async (t) => {
    const bridge = await openBridge(t);
    const [one, two] = [randomUUID(), randomUUID()];
    bridge.leaveReply(one, "first");
    bridge.leaveReply(two, "second");
    const text = await bridge.say("wat321_bridge");
    for (const part of ["first", "second", `dispatch ${one}`, `dispatch ${two}`]) assert.ok(text.includes(part), part);
    assert.equal(bridge.delivered().length, 2);
  });

  test("can be asked for by its id, from any model, and the others stay", async (t) => {
    const bridge = await openBridge(t);
    const sent = await bridge.ask({ alias: "opencode", prompt: "detached", fire_and_forget: true, session: "S1: odd" }).result;
    const dispatch = dispatchOf(sent.text);
    assert.match(bridge.openCodePrompt(dispatch), /^session_alias: S1: odd$/m);
    assert.match(await bridge.say("wat321_bridge"), new RegExp(dispatch), "it's still on its way");
    bridge.leaveOpenCodeReply(dispatch, "from the pickle");
    const other = bridge.leaveReply(randomUUID(), "from Codex");
    const wrong = await bridge.call("wat321_bridge", { reply_id: "nope" }).result;
    assert.ok(wrong.isError && wrong.text.includes(other), wrong.text);
    const { text } = await bridge.call("wat321_bridge", { reply_id: dispatch }).result;
    assert.ok(text.includes("from the pickle") && text.includes("Reply from Big Pickle (opencode)"), text);
    assert.deepEqual(bridge.replies(), [other]);
    assert.match(await bridge.say("wat321_bridge", { reply_id: other }), /from Codex/);
  });

  test("that a live wait is about to take is left for it", async (t) => {
    const bridge = await openBridge(t);
    const wait = heldBy(process.pid);
    bridge.leaveReply(wait.envelopeId, "somebody waits for this", 30_000);
    bridge.setWait(wait);
    assert.doesNotMatch(await bridge.say("wat321_bridge"), /somebody waits/);
    bridge.setWait(null);
    assert.match(await bridge.say("wat321_bridge"), /somebody waits/);
  });
});

describe("several servers on one workspace", { concurrency: 5 }, () => {
  test("never both wait for Codex, also when they take over from a dead one", async (t) => {
    const bridge = await openBridge(t, { servers: 5, fastPolls: true });
    const deadPid = 2 ** 30;
    for (let round = 0; round < 40; round++) {
      if (round % 2 === 1) bridge.setWait(heldBy(deadPid));
      const asks = bridge.servers.map((server) => server.ask({ prompt: "x", timeout_sec: 600 }));
      const id = await bridge.nextPrompt();
      const said = [];
      for (const ask of asks) ask.result.then(({ text }) => said.push(text));
      await until(() => said.length === asks.length - 1, `${asks.length - 1} refusals in round ${round}`);
      for (const text of said) assert.match(text, /already in flight/, `round ${round}`);
      assert.deepEqual(bridge.prompts(), [id], `round ${round}`);
      bridge.answer(id, "yours");
      await Promise.all(asks.map((ask) => ask.result));
      assert.deepEqual([bridge.wait(), bridge.waitLeftovers()], [null, []]);
    }
  });

  test("hand a reply over only once", async (t) => {
    const bridge = await openBridge(t, { servers: 4, fastPolls: true });
    for (let round = 0; round < 10; round++) {
      const bodies = Array.from({ length: 6 }, (_, i) => `reply ${round}-${i}.`);
      for (const body of bodies) bridge.leaveReply(randomUUID(), body);
      const texts = await Promise.all(bridge.servers.map((server) => server.say("wat321_bridge")));
      const all = texts.join("\n");
      for (const body of bodies) assert.equal(all.split(body).length - 1, 1, body);
    }
  });
});
