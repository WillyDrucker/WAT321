// OpenCode and the local model through the bridge's server: whose session a prompt runs in, what a caller
// hears that gets no answer, and what the status bar sees meanwhile.
import { openBridge, until } from "./support/bridgeServer.mjs";
import { startOpenCode } from "./support/openCodeServe.mjs";
import assert from "node:assert/strict";
import { describe, test } from "node:test";

const PICKLE = { id: "big-pickle", alias: "Big Pickle", model: "big-pickle", kind: "remote", dataRetention: "retained", harnessProviderID: "opencode" };
const OTHER = { ...PICKLE, id: "other", alias: "Other One", model: "other" };
const LOCAL = { ...PICKLE, id: "local-llm", alias: "Local LLM", model: "", kind: "local", dataRetention: "local", harnessProviderID: "llama.cpp" };

describe("a question to OpenCode", { concurrency: 5 }, () => {
  const open = async (t, { turnMs = 50, ...options } = {}) => {
    const openCode = await startOpenCode(t, { turnMs });
    const bridge = await openBridge(t, { enabled: { codex: true, opencode: true, local: true }, ...options });
    bridge.offerRoutes([PICKLE, OTHER, LOCAL], openCode.serve);
    const ask = (args) => bridge.ask({ alias: "opencode", timeout_sec: 10, ...args }).result;
    return { openCode, bridge, ask };
  };

  test("starts a session, and the next one goes on in it", async (t) => {
    const { openCode, bridge, ask } = await open(t);
    const { text } = await ask({ alias: "pickle", prompt: "hello\nthere" });
    assert.equal(text, "> **pickle:** hello\n> there\n\nreply to: hello\nthere");
    await ask({ prompt: "and again" });
    assert.deepEqual([openCode.seen.made.length, openCode.seen.made[0].model], [1, { id: "big-pickle", providerID: "opencode" }]);
    const { sessions } = await bridge.page("bridge://sessions/opencode");
    assert.deepEqual([sessions.length, sessions[0].alias, sessions[0].active, sessions[0].instance.alias], [1, "S1", true, "Big Pickle"]);
    assert.equal(bridge.routesFile("last-used.json").instanceId, "big-pickle");
    assert.equal((await bridge.page("bridge://status")).lastUsed.alias, "Big Pickle");
    // Without an alias it's for the route that answered last, and not for Codex.
    assert.match((await ask({ alias: undefined, prompt: "no name" })).text, /reply to: no name/);
  });

  test("says so when the session's own model answers and not the one that was named", async (t) => {
    const { openCode, bridge, ask } = await open(t);
    await ask({ alias: "Big Pickle", prompt: "one" });
    const { text } = await ask({ alias: "Other One", prompt: "two" });
    assert.match(text, /reply to: two\n\nNote: session S1 runs on Big Pickle, .* so Big Pickle answers and not Other One/);
    assert.deepEqual(openCode.seen.models.at(-1), { id: "big-pickle", providerID: "opencode" });
    assert.match((await ask({ alias: "big", prompt: "x", adaptive: true })).text, /only supported for target='codex'/);
    assert.match((await ask({ alias: "nobody", prompt: "x" })).text, /not a known backend/);
    assert.match((await ask({ alias: "l", prompt: "x" })).text, /ambiguous - matched: Big Pickle, Local LLM/);
    bridge.offerRoutes([PICKLE, { ...PICKLE, id: "big-pickle-pro", alias: "Big Pickle Pro" }], openCode.serve);
    assert.match((await ask({ alias: "pickle", prompt: "x" })).text, /ambiguous/);
    assert.match((await ask({ alias: "big pickle", prompt: "the whole name" })).text, /reply to: the whole name$/);
  });

  test("says so when OpenCode has dropped the session's own model and another one takes over", async (t) => {
    const { openCode, bridge, ask } = await open(t);
    await ask({ alias: "Big Pickle", prompt: "one" });
    const third = { ...PICKLE, id: "third", alias: "Third One", model: "third" };
    bridge.offerRoutes([OTHER, third], openCode.serve);
    const dropped = "Note: OpenCode no longer offers the route session S1 was created on (big-pickle), so Other One answers";
    for (const alias of ["opencode", "Other One"]) assert.ok((await ask({ alias, prompt: "two" })).text.endsWith(`reply to: two\n\n${dropped}.`), alias);
    assert.deepEqual(openCode.seen.models.at(-1), { id: "other", providerID: "opencode" });
    const { text } = await ask({ alias: "Third One", prompt: "three" });
    assert.ok(text.includes(`${dropped} and not Third One. For Third One, start a session on it first: `), text);
    assert.ok((await ask({ alias: "opencode", prompt: "four", fire_and_forget: true })).text.endsWith(`${dropped}.`));
  });

  test("shows on the status bar for as long as it runs", async (t) => {
    // Long enough for a busy PC to still find it at work.
    const { bridge, ask } = await open(t, { turnMs: 1_500 });
    const answer = ask({ prompt: "hello" });
    await until(() => bridge.routesFile("heartbeat.json")?.sessionId, "the call's file with its session");
    const { alias, instanceId, waitMode } = bridge.routesFile("heartbeat.json");
    assert.deepEqual([alias, instanceId, waitMode], ["Big Pickle", "big-pickle", "standard"]);
    await until(() => bridge.heartbeats()[0]?.stage === "received", "the stage");
    await answer;
    assert.equal(bridge.routesFile("heartbeat.json"), null);
    // The way back plays from the last one.
    assert.deepEqual(bridge.heartbeats().map(({ target, stage }) => [target, stage]), [["opencode", "complete"]]);
  });

  test("that takes too long says where its reply will be, and reading that back sends nothing", async (t) => {
    const { openCode, bridge, ask } = await open(t, { turnMs: 6_500 });
    const { text, isError } = await ask({ prompt: "a long job", timeout_sec: 5 });
    assert.ok(isError && /within 5s\. The turn is still running in session S1\. .*session:'S1', prompt:''/.test(text), text);
    assert.match((await ask({ session: "S1", prompt: "" })).text, /still at work/);
    await until(() => !openCode.isActive(), "the end of the turn");
    assert.equal((await ask({ session: "S1", prompt: "" })).text, "reply to: a long job");
    assert.deepEqual(openCode.seen.prompts, ["a long job"]);
    assert.deepEqual(bridge.heartbeats(), []);
  });

  test("that's cancelled while its session is made leaves no session behind", async (t) => {
    const { openCode, bridge } = await open(t);
    openCode.delaySessions(700);
    const ask = bridge.ask({ alias: "opencode", prompt: "never" });
    await until(() => openCode.seen.requests.length > 0, "the request for a session");
    ask.cancel();
    await until(() => bridge.heartbeats().length === 0, "the end of the call");
    openCode.delaySessions(0);
    assert.deepEqual((await bridge.page("bridge://sessions/opencode")).sessions, []);
    assert.deepEqual(openCode.seen.prompts, []);
  });

  test("that gets no session in time says that nothing was sent", async (t) => {
    const { openCode, bridge, ask } = await open(t);
    openCode.delaySessions(7_000);
    assert.match((await ask({ prompt: "never", timeout_sec: 5 })).text, /time was up before the session was ready, so the prompt was not sent/);
    assert.deepEqual([(await bridge.page("bridge://sessions/opencode")).sessions, openCode.seen.prompts], [[], []]);
  });

  test("that nobody waits for goes to the window, with all it needs", async (t) => {
    const { bridge, ask } = await open(t);
    await ask({ alias: "Big Pickle", prompt: "one" });
    const { text } = await ask({ alias: "other", prompt: "go on\nalone", fire_and_forget: true });
    const [id] = bridge.openCodePrompts();
    assert.ok(text.includes(id) && /Fire-and-forget dispatch complete/.test(text) && /so Big Pickle answers and not Other One/.test(text), text);
    const file = bridge.openCodePrompt(id);
    for (const line of ["kind: outbound", "target: opencode", "alias: other", "wait_mode: fire-and-forget", "instance_id: other", "prompt_preview: go on alone"]) {
      assert.ok(file.includes(`${line}\n`), line);
    }
    assert.match(file, /---\n\ngo on\nalone\n$/);
    assert.match(await bridge.say("wat321_bridge"), /1 dispatch is still in flight:\n\n {2}- opencode to other \(queued, .*"go on alone"/);
  });

  test("is held back by a pause, but what was said before can be read", async (t) => {
    const { openCode, bridge, ask } = await open(t);
    await ask({ prompt: "one" });
    bridge.raiseFlag("paused");
    for (const more of [{}, { fire_and_forget: true }]) assert.match((await ask({ prompt: "two", ...more })).text, /paused, so nothing was sent/);
    assert.equal((await ask({ session: "S1", prompt: "" })).text, "reply to: one");
    assert.deepEqual([openCode.seen.prompts, bridge.openCodePrompts()], [["one"], []]);
    assert.equal((await bridge.page("bridge://status")).paused, true);
  });

  test("hears why there's no server", async (t) => {
    const { bridge, ask } = await open(t);
    await ask({ prompt: "one" });
    bridge.offerRoutes([PICKLE], null, { openCodeServerIssue: "OpenCode is too old." });
    const why = { text: "OpenCode is too old.", isError: true };
    assert.deepEqual([await ask({ prompt: "x" }), await ask({ session: "S1", prompt: "" })], [why, why]);
    assert.equal((await bridge.page("bridge://instances")).notReady, why.text);
    bridge.offerRoutes([PICKLE]);
    assert.match((await ask({ prompt: "x" })).text, /opencode serve is not running/);
  });

  test("works without a folder as long as somebody waits, and nothing else does", async (t) => {
    const { openCode, bridge, ask } = await open(t, { workspace: "default" });
    assert.match((await ask({ prompt: "hello" })).text, /reply to: hello/);
    assert.match((await ask({ prompt: "x", fire_and_forget: true })).text, /needs a folder/);
    assert.match((await ask({ alias: "Codex", prompt: "x" })).text, /needs a folder/);
    assert.deepEqual([bridge.prompts(), bridge.openCodePrompts(), openCode.seen.prompts], [[], [], ["hello"]]);
  });

  test("runs in the session it names, and those can be made, renamed and deleted", async (t) => {
    const { openCode, bridge, ask } = await open(t);
    const manage = (args) => bridge.say("wat321_session", { target: "opencode", ...args });
    const names = async (target) => (await bridge.page(`bridge://sessions/${target}`)).sessions.map(({ alias, active }) => (active ? `${alias}*` : alias));
    assert.match(await manage({ action: "create", instance_id: "other" }), /^Created session "Test Epic Handshake Claude-to-OpenCode S1" \(model: Other One\)/);
    assert.match(await bridge.say("wat321_session", { target: "local", action: "create" }), /Claude-to-Local S1" \(model: Local LLM\).*alias:'Local LLM', session:'S1'/);
    await manage({ action: "create" });
    assert.deepEqual([await names("opencode"), await names("local")], [["S1", "S2*"], ["S1*"]]);
    await ask({ session: "S1", prompt: "to the first" });
    assert.equal(openCode.seen.models.at(-1).id, "other");
    assert.match(await manage({ action: "rename", session: "S2", new_name: "S1" }), /already in use/);
    assert.equal(await manage({ action: "rename", session: "S2", new_name: "research" }), "Renamed S2 -> research.");
    assert.deepEqual(await names("opencode"), ["S1", "research*"]);
    await manage({ action: "delete", session: "research" });
    assert.deepEqual(await names("opencode"), ["S1"]);
    for (const [args, reason] of [
      [{ action: "delete", session: "S9" }, /'S9' not found/],
      [{ action: "rename", session: "S1" }, /requires a 'new_name'/],
      [{ action: "delete" }, /requires a 'session'/],
      [{ action: "list" }, /Unknown action 'list'/],
      [{ target: "codex", action: "create" }, /status bar menu/],
    ]) assert.match(await manage(args), reason);
    assert.match((await ask({ session: "S9", prompt: "x" })).text, /'S9' not found/);
    assert.match((await ask({ session: "S9", prompt: "" })).text, /'S9' not found/);
    assert.match((await ask({ prompt: " " })).text, /only valid with session/);
  });
});
