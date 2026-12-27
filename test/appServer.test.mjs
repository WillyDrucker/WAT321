// The bridge's line to `codex app-server`: each request gets its own answer or a reason, events reach who
// listens, and one app-server stays warm until it's idle, stopped or replaced by a newer Codex.
import { standIn } from "./support/extensionHost.mjs";
import { CODEX, appServer, quiet } from "./support/codexAppServer.mjs";
import { settle } from "./support/usage.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { AppServerClient } from "../out/epicHandshake/appServer/appServerClient.js";
import { AppServerLifecycle } from "../out/epicHandshake/appServer/appServerLifecycle.js";

const load = createRequire(import.meta.url);
const bootstrap = load("../out/epicHandshake/appServer/appServerBootstrap.js");
const cliResolver = load("../out/shared/providers/codex/cliResolver.js");
void standIn;

/** Run as `node app-server`, it answers by the method's name. */
const SERVER = `
const say = (frame) => process.stdout.write(JSON.stringify(frame) + "\\n");
const held = [];
let rest = "";
process.stdin.on("data", (piece) => {
  const lines = (rest + piece).split("\\n");
  rest = lines.pop();
  for (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (method === "echo") say({ id, result: params });
    if (method === "hold") held.push(id);
    if (method === "release") for (const one of [id, ...held.reverse()]) say({ id: one, result: one });
    if (method === "refuse") say({ id, error: { code: -32600, message: "no rollout found" } });
    if (method === "null-error") say({ id, error: null, result: "fine" });
    if (method === "event") { say({ method: "turn/started", params }); say({ id, result: null }); }
    if (method === "noise") { process.stdout.write("secret words\\n\\n"); say({ secret: "words" }); say({ id: 999, result: 1 }); say({ id, result: 1 }); }
    if (method === "pieces") {
      const bytes = Buffer.from(JSON.stringify({ id, result: "größe" }) + "\\n");
      const cut = bytes.indexOf(0xc3) + 1;
      process.stdout.write(bytes.subarray(0, cut));
      setTimeout(() => process.stdout.write(bytes.subarray(cut)), 30);
    }
    if (method === "die") process.exit(3);
    if (method === "leave") { say({ id, result: 1 }); process.exit(0); }
    if (method === "stubborn") { process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); say({ id, result: 1 }); }
  }
});
`;

let folder;
const startFolder = process.cwd();
before(() => {
  folder = mkdtempSync(join(tmpdir(), "wat321-app-server-"));
  writeFileSync(join(folder, "app-server"), SERVER);
  process.chdir(folder);
});
after(() => {
  process.chdir(startFolder);
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A client whose Codex is the script above, and what it logged. */
function connect(t) {
  const log = [];
  const logger = { ...quiet, info: (m) => log.push(m), warn: (m) => log.push(m), error: (m) => log.push(m) };
  const client = new AppServerClient(logger, "test", { ...CODEX, command: process.execPath });
  client.spawn();
  t.after(() => client.forceKill());
  return { client, log };
}

describe("a request", { timeout: 15_000 }, () => {
  test("gets its own answer, in whatever order they come", async (t) => {
    const { client } = connect(t);
    const held = [client.sendRequest("hold", 1), client.sendRequest("hold", 2)];
    const [last, first, second] = await Promise.all([client.sendRequest("release", {}), ...held]);
    assert.deepEqual([first, second, last], [1, 2, 3]);
    assert.deepEqual(await client.sendRequest("echo", { a: ["ö"] }), { a: ["ö"] });
    assert.equal(await client.sendRequest("pieces", {}), "größe");
  });

  test("fails with Codex's own words, which callers go by", async (t) => {
    const { client } = connect(t);
    await assert.rejects(client.sendRequest("refuse", {}), { message: "no rollout found" });
    assert.equal(await client.sendRequest("null-error", {}), "fine");
  });

  test("fails after its time, and a late answer hurts nobody", async (t) => {
    const { client, log } = connect(t);
    await client.sendRequest("echo", {});
    await assert.rejects(client.sendRequest("hold", {}, 50), /didn't answer hold within 0\.05 seconds/);
    await client.sendRequest("release", {});
    await client.sendRequest("echo", {});
    assert.ok(log.some((line) => line.includes("nobody waits for")));
  });

  test("fails when Codex ends, and so does the next one", async (t) => {
    const { client } = connect(t);
    const waiting = client.sendRequest("hold", {});
    await Promise.all([assert.rejects(waiting, /ended unexpectedly, with code 3/), assert.rejects(client.sendRequest("die", {}), /code 3/)]);
    assert.equal(client.isAlive, false);
    await assert.rejects(client.sendRequest("echo", {}), /isn't running/);
    client.sendNotification("initialized", {});
  });

  test("that breaks off while it's written fails, and nothing else does", async (t) => {
    const { client } = connect(t);
    await client.sendRequest("leave", {});
    await assert.rejects(client.sendRequest("echo", "x".repeat(5_000_000), 5_000), /EPIPE|ECONNRESET|EOF|ended|isn't running/);
  });
});

test("events reach who listens, and one that fails doesn't stop the next", async (t) => {
  const { client } = connect(t);
  const seen = [];
  client.onNotification("turn/started", () => { throw new Error("broken"); });
  const { dispose } = client.onNotification("turn/started", (params) => seen.push(params));
  await client.sendRequest("event", { n: 1 });
  dispose();
  await client.sendRequest("event", { n: 2 });
  assert.deepEqual(seen, [{ n: 1 }]);
});

test("the log names a strange line's shape and never what's in it", async (t) => {
  const { client, log } = connect(t);
  await client.sendRequest("noise", {});
  assert.ok(log.some((line) => line.includes("12 characters")) && log.some((line) => line.includes("with secret")), log.join("\n"));
  assert.ok(!log.some((line) => line.includes("words")));
});

test("closing lets it end by itself, and ends one that won't", async (t) => {
  for (const [method, graceMs] of [["echo", 10_000], ["stubborn", 200]]) {
    const { client, log } = connect(t);
    await client.sendRequest(method, {});
    const open = assert.rejects(client.sendRequest("hold", {}), /was closed/);
    const startedAt = Date.now();
    await client.shutdown(graceMs);
    assert.ok(Date.now() - startedAt < 5_000);
    assert.equal(client.isAlive, false);
    await open;
    if (method === "echo") assert.ok(log.some((line) => /ended with code 0/.test(line)) || process.platform !== "win32", log.join("\n"));
  }
});

describe("the warm app-server", () => {
  /** A lifecycle whose starts the test answers, with `installed` for the Codex on this computer. */
  function lifecycle(t, { isProcessing = () => false } = {}) {
    const starts = [];
    const servers = [];
    const installed = { current: CODEX };
    t.mock.method(cliResolver, "resolveCodexCli", async () => installed.current);
    t.mock.method(cliResolver, "peekResolvedCodexCli", () => installed.current);
    t.mock.method(bootstrap, "spawnInitializedAppServer", (_logger, _name, cli) => new Promise((resolve, reject) => starts.push({ cli, resolve, reject })));
    const life = new AppServerLifecycle(quiet, isProcessing);
    const ready = async (cli = CODEX) => {
      const server = appServer({ cli });
      servers.push(server);
      starts.shift().resolve(server);
      await settle();
      return server;
    };
    return { life, starts, servers, installed, ready };
  }

  test("starts once for all who ask, and stays", async (t) => {
    const { life, starts, ready } = lifecycle(t);
    const both = Promise.all([life.ensureClient(), life.ensureClient()]);
    await settle();
    assert.equal(starts.length, 1);
    const server = await ready();
    assert.deepEqual(await both, [server, server]);
    assert.equal(await life.ensureClient(), server);
    assert.equal(starts.length, 0);
  });

  test("is replaced when it died, and when Codex was upgraded", async (t) => {
    const { life, starts, installed, ready } = lifecycle(t);
    const ask = async (cli) => {
      const client = life.ensureClient();
      await settle();
      return starts.length === 0 ? client : ready(cli);
    };
    const first = await ask();
    first.isAlive = false;
    const second = await ask();
    assert.notEqual(second, first);
    installed.current = null;
    assert.equal(await ask(), second, "none found says nothing against it");
    installed.current = { ...CODEX, version: "codex-cli 2" };
    const third = await ask(installed.current);
    assert.notEqual(third, second);
    assert.equal(second.isAlive, false);
  });

  test("that's still starting is ended by a stop, and whoever waits hears why", async (t) => {
    for (const end of ["stop", "forceRestart"]) {
      const { life, ready } = lifecycle(t);
      const waiting = assert.rejects(life.ensureClient(), /stopped or restarted while Codex was starting/);
      await settle();
      await life[end]();
      const server = await ready();
      await waiting;
      assert.equal(server.isAlive, false);
      if (end === "stop") await assert.rejects(life.ensureClient(), /stopped or restarted/);
      t.mock.restoreAll();
    }
  });

  test("ends after a quarter of an hour without a turn, and never during one", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let isBusy = true;
    const { life, ready } = lifecycle(t, { isProcessing: () => isBusy });
    const asked = life.ensureClient();
    await settle();
    const server = await ready();
    await asked;
    life.resetIdleTimer();
    t.mock.timers.tick(15 * 60_000);
    assert.equal(server.isAlive, true);
    isBusy = false;
    t.mock.timers.tick(60_000);
    assert.equal(server.isAlive, false);
  });

  test("says so when no Codex is installed, after a second look", async (t) => {
    const { life, installed } = lifecycle(t);
    installed.current = null;
    const forgets = t.mock.method(cliResolver, "forgetResolvedCodexCli", () => undefined);
    await assert.rejects(life.ensureClient(), /Codex CLI is unavailable/);
    assert.deepEqual([cliResolver.resolveCodexCli.mock.callCount(), forgets.mock.callCount()], [2, 1]);
  });
});
