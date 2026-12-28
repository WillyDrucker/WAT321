// What the bridge's server offers Claude, and what it turns away before anything is sent.
import "./support/extensionHost.mjs";
import { openBridge } from "./support/bridgeServer.mjs";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findAskTarget } from "../out/bridgeServer/askTarget.js";

const only = (target) => ({ enabled: { codex: false, opencode: false, [target]: true } });

test("a call in an older shape that says Codex goes to Codex, whatever else it names", () => {
  const config = { instances: [{ id: "big-pickle", alias: "Big Pickle", kind: "remote" }], activeInstanceId: "big-pickle" };
  const targetOf = (args) => findAskTarget(args, config, { codex: true, opencode: true, local: false }).target;
  assert.equal(targetOf({ target: "codex", alias: "Big Pickle" }), "codex");
  assert.equal(targetOf({ target: "codex", instance_id: "big-pickle" }), "codex");
  assert.equal(targetOf({ target: "codex", instance_id: "a route that's gone" }), "codex");
  assert.deepEqual([targetOf({ target: "opencode", instance_id: "big-pickle" }), targetOf({ alias: "Codex" }), targetOf({})], ["opencode", "codex", "opencode"]);
});

describe("the bridge's server", { concurrency: 4 }, () => {
  test("offers its tools and pages, and only for the models that are on", async (t) => {
    const [all, codex, none] = await Promise.all([openBridge(t, { enabled: { codex: true, opencode: true, local: true } }), openBridge(t, only("codex")), openBridge(t, only("nothing"))]);
    const tools = async (bridge) => (await bridge.request("tools/list")).tools.map((tool) => tool.name);
    const pages = async (bridge) => (await bridge.request("resources/list")).resources.map((r) => r.uri);
    assert.deepEqual(await tools(all), ["wat321_ask", "wat321_bridge", "wat321_session"]);
    assert.deepEqual(await tools(codex), ["wat321_ask", "wat321_bridge"]);
    assert.deepEqual([await tools(none), await pages(none)], [[], []]);
    assert.ok((await pages(codex)).every((uri) => !/opencode|local/.test(uri)));
    assert.equal((await pages(all)).length, 12);
  });

  test("answers every page it lists", async (t) => {
    const bridge = await openBridge(t, { enabled: { codex: true, opencode: true, local: true } });
    for (const { uri, mimeType } of (await bridge.request("resources/list")).resources) {
      const [page] = (await bridge.request("resources/read", { uri })).contents;
      assert.equal(page.mimeType, mimeType, uri);
      if (mimeType === "application/json") assert.equal(JSON.parse(page.text).error, undefined, uri);
      else assert.match(page.text, /^# [^]{400}/, uri);
    }
    const [missing] = (await bridge.request("resources/read", { uri: "bridge://nope" })).contents;
    assert.match(missing.text, /Unknown resource/);
  });

  test("sends nothing for a call that can't be meant that way", async (t) => {
    const bridge = await openBridge(t);
    const refused = async (args, reason) => assert.match((await bridge.ask(args).result).text, reason);
    await refused({ prompt: "  " }, /non-empty `prompt`/);
    await refused({ prompt: "/compact" }, /bridge:\/\/docs\/codex\/compact/);
    await refused({ prompt: "x", fire_and_forget: true, adaptive: true }, /mutually exclusive/);
    await refused({ prompt: "x", alias: "no such model" }, /no such model/);
    const drain = await bridge.call("wat321_bridge", { action: "status" }).result;
    assert.equal(drain.isError, true);
    assert.match(await bridge.say("wat321_session", { target: "codex", action: "create" }), /status bar/);
    bridge.raiseFlag("paused");
    await refused({ prompt: "x" }, /paused/);
    assert.deepEqual(bridge.prompts(), []);
  });
});
