// What can go wrong with the `opencode serve` that WAT321 runs: it dies, isn't there, is told to stop while it
// starts, or is asked for many things at once.
import { behave, cli, installOpenCode, LOCAL, log, manage, ON, pids, starts, until } from "./support/openCodeProcess.mjs";
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { isPidAlive } from "../out/engine/pidLiveness.js";

beforeEach(installOpenCode);

describe("trouble", { timeout: 60_000 }, () => {
  test("a server that dies at once isn't started again and again, unless something changed", async (t) => {
    behave({ dies: true });
    const { manager, state } = manage(t);
    await manager.reconcile(ON);
    assert.match(state().issue, /stopped unexpectedly/);
    await manager.reconcile(ON);
    assert.equal(starts().length, 2);
    await manager.reconcile({ ...ON, apiKey: "another" });
    assert.equal(starts().length, 4);
    const later = Date.now() + 121_000;
    t.mock.method(Date, "now", () => later);
    behave({});
    await manager.reconcile({ ...ON, apiKey: "another" });
    assert.equal(starts().length, 5);
    assert.equal(state().issue, "");
  });

  test("one that dies while the last one still has the database gets a second try", async (t) => {
    behave({ diesAtFirst: true });
    const { manager, state, changes } = manage(t);
    await manager.reconcile(ON);
    assert.notEqual(state().serve, null);
    assert.deepEqual([starts().length, changes(), state().issue], [2, 1, ""]);
  });

  test("one that ends by itself is noticed", async (t) => {
    const { manager, state, changes } = manage(t);
    await manager.reconcile(ON);
    process.kill(pids()[0]);
    await until(() => state().serve === null, "it's noticed");
    assert.match(state().issue, /stopped unexpectedly/);
    assert.equal(changes(), 2);
  });

  test("the user hears what to do about a missing, an old or another program", async (t) => {
    const { manager, state } = manage(t);
    cli.resolveOpenCodeCli.mock.mockImplementation(async () => null);
    await manager.reconcile(ON);
    assert.match(state().issue, /not on PATH\. Install OpenCode 2 or newer from https/);
    cli.resolveOpenCodeCli.mock.mockImplementation(async () => ({ command: "x", needsShell: false, source: "path", version: "1.0.9" }));
    await manager.reconcile({ ...ON, apiKey: "1" });
    assert.match(state().issue, /1\.0\.9 is installed/);
    assert.equal(starts().length, 0);
  });

  test("a stop while it starts leaves nothing behind, and the next one starts again", async (t) => {
    const { manager, state } = manage(t);
    const running = manager.reconcile(ON);
    await until(() => starts().length === 1, "it started");
    manager.stop();
    await running;
    assert.equal(state().serve, null);
    await until(() => !isPidAlive(pids()[0]), "it ends");
    await manager.reconcile(ON);
    assert.notEqual(state().serve, null);
  });

  test("a stop while it loads a new config doesn't start it again", async (t) => {
    const { manager, state } = manage(t);
    await manager.reconcile(ON);
    behave({ refusesReload: true, reloadMs: 300 });
    const running = manager.reconcile({ ...ON, ...LOCAL });
    await until(() => log().includes("reload"), "it was told");
    manager.stop();
    await running;
    assert.deepEqual([starts().length, state().serve], [1, null]);
  });

  test("of many requests at once only the newest is served, and all of them hear of it", async (t) => {
    const { manager, state } = manage(t);
    const first = manager.reconcile(ON);
    await Promise.all([first, ...["a", "b", "c"].map((apiKey) => manager.reconcile({ ...ON, apiKey }))]);
    assert.deepEqual(starts().map((line) => line.split("key=")[1]), ["", "c"]);
    assert.notEqual(state().serve, null);
  });
});
