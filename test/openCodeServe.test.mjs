// The `opencode serve` that WAT321 runs: when it's started, told of a new config, started again or left alone,
// and that no process is left behind.
import { behave, installOpenCode, LOCAL, log, manage, ON, pids, starts, until } from "./support/openCodeProcess.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { beforeEach, describe, test } from "node:test";
import { isPidAlive } from "../out/engine/pidLiveness.js";

const processes = createRequire(import.meta.url)("../out/shared/providers/cliProcess.js");

beforeEach(installOpenCode);

describe("a server", { timeout: 60_000 }, () => {
  test("is started once, with its own password and the local model's window", async (t) => {
    const { manager, state, changes } = manage(t);
    await manager.reconcile({ ...ON, ...LOCAL });
    assert.match(state().serve.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(state().serve.password.length > 20);
    assert.deepEqual([state().localEndpoint, state().localContextWindow, state().issue], [LOCAL.localEndpoint, 40_000, ""]);
    assert.deepEqual(state().cloudRoutes.map((route) => route.model), ["cloud-one"]);
    await manager.reconcile({ ...ON, ...LOCAL });
    assert.equal(log().length, 1, "neither started nor told anything again");
    assert.equal(changes(), 1);
  });

  test("gets a new config while it runs, and is started again for a new key", async (t) => {
    const { manager, state } = manage(t);
    await manager.reconcile(ON);
    const { url } = state().serve;
    await manager.reconcile({ ...ON, ...LOCAL });
    assert.deepEqual([state().serve.url, state().localContextWindow, log().filter((line) => line === "reload").length], [url, 40_000, 1]);
    await manager.reconcile({ ...ON, ...LOCAL, apiKey: "example-key" });
    assert.equal(starts().length, 2);
    assert.match(starts()[1], /key=example-key$/);
    await manager.reconcile({ ...ON, ...LOCAL, apiKey: "example-key" });
    assert.equal(starts().length, 2);
    await until(() => !isPidAlive(pids()[0]), "the first server ends");
  });

  test("is waited for when the window closes, and only then", async (t) => {
    const waits = t.mock.method(processes, "killCliProcessTreeAndWait");
    const { manager } = manage(t);
    await manager.reconcile(ON);
    await manager.reconcile({ ...ON, apiKey: "example-key" });
    assert.deepEqual([starts().length, waits.mock.callCount()], [2, 0]);
    manager.dispose();
    assert.equal(waits.mock.callCount(), 1);
  });

  test("that refuses a config is started again with it", async (t) => {
    const { manager, state } = manage(t);
    await manager.reconcile(ON);
    behave({ refusesReload: true });
    await manager.reconcile({ ...ON, ...LOCAL });
    assert.equal(starts().length, 2);
    assert.equal(state().localContextWindow, 40_000);
  });

  test("tells of its models anew, and an empty list doesn't take the known ones away", async (t) => {
    const { manager, state, changes } = manage(t);
    const models = () => state().cloudRoutes.map((route) => route.model);
    await manager.reconcile(ON);
    behave({ isOffline: true });
    await manager.reconcile(ON);
    assert.deepEqual([models(), changes()], [["cloud-one"], 1]);
    behave({ cloudModel: "cloud-two" });
    await manager.reconcile(ON);
    assert.deepEqual([models(), changes()], [["cloud-two"], 2]);
  });

  test("that gives the local model another window than it has is warned about", async (t) => {
    behave({ ownWindow: 128_000 });
    const { manager, lines } = manage(t);
    await manager.reconcile({ ...ON, ...LOCAL });
    assert.ok(lines.some((line) => /128000 tokens.*40000/.test(line)), lines.join("\n"));
  });

  test("ends when OpenCode is turned off", async (t) => {
    const { manager, state } = manage(t);
    await manager.reconcile(ON);
    await manager.reconcile({ ...ON, enabled: false });
    assert.deepEqual([state().serve, state().issue], [null, ""]);
    await until(() => !isPidAlive(pids()[0]), "it ends");
  });
});
