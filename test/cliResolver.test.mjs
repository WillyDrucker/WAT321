// Finding a provider's CLI, starting it and stopping it. Nothing real is started but Node itself, once.
import { home, standIn } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, win32 } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { killCliProcessTree, killCliProcessTreeAndWait, spawnCli } from "../out/shared/providers/cliProcess.js";
import { createCliResolver, resetCliResolverCache } from "../out/shared/providers/cliResolver.js";
import { resolveCodexCli } from "../out/shared/providers/codex/cliResolver.js";
import { isSupportedOpenCodeVersion } from "../out/shared/providers/opencode/cliResolver.js";

const extension = process.platform === "win32" ? ".cmd" : "";
let folders = 0;
/** A folder with these commands in it, or with a folder where a name ends in a slash. */
function folderWith(...names) {
  const folder = join(home, `bin-${++folders}`);
  mkdirSync(folder);
  for (const name of names) {
    if (name.endsWith("/")) mkdirSync(join(folder, name));
    else {
      writeFileSync(join(folder, name), "");
      chmodSync(join(folder, name), 0o755);
    }
  }
  return folder;
}
const onPath = (...entries) => (process.env.PATH = entries.join(delimiter));

const realPath = process.env.PATH;
let launched;
/** What `--version` prints, by file name. An Error goes to stderr with a failing exit code. */
let versions;
beforeEach((t) => {
  t.after(() => (process.env.PATH = realPath));
  launched = [];
  versions = {};
  resetCliResolverCache();
  t.mock.method(childProcess, "spawn", (command) => {
    launched.push(command);
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {}, unref() {} });
    const said = versions[command.replace(/ --version$/, "").split(/[\\/]/).pop()];
    setImmediate(() => {
      if (said instanceof Error) child.stderr.emit("data", `node:internal\nError: ${said.message}\n    at x`);
      else child.stdout.emit("data", `${said}\nmore`);
      child.emit("close", said instanceof Error ? 1 : 0);
    });
    return child;
  });
});
const commandOnly = (pathCommand) => createCliResolver({ pathCommand, extensionId: null, bundledRelPath: () => null });
const inPlatform = (t, platform) => {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  t.after(() => Object.defineProperty(process, "platform", real));
};

describe("a command on PATH", () => {
  test("is the first file by that name, named in full, and never one from the working folder", async (t) => {
    inPlatform(t, "linux");
    const found = folderWith("tool");
    const cwd = process.cwd();
    t.after(() => process.chdir(cwd));
    process.chdir(home);
    mkdirSync(join(home, "relative"), { recursive: true });
    writeFileSync(join(home, "relative", "tool"), "");
    versions.tool = "tool 1.2.3";
    onPath("relative", folderWith("tool/"), found, folderWith("tool"));
    assert.deepEqual(await commandOnly("tool").resolve(), { command: join(found, "tool"), needsShell: false, source: "path", version: "tool 1.2.3" });
    onPath("relative", folderWith("tool/"));
    assert.equal(await commandOnly("tool").resolve(), null);
    assert.equal(launched.length, 1);
  });

  test("on Windows goes by PATHEXT, and a script goes through the shell", { skip: process.platform !== "win32" }, async (t) => {
    const pathExt = process.env.PATHEXT;
    t.after(() => (process.env.PATHEXT = pathExt));
    process.env.PATHEXT = ".EXE;.CMD";
    const both = folderWith("tool.cmd", "tool.exe");
    Object.assign(versions, { "tool.EXE": "tool 1", "tool.CMD": "tool 2" });
    onPath(`"${both}"`);
    assert.equal((await commandOnly("tool").resolve()).needsShell, false);
    onPath(folderWith("tool.cmd"));
    const script = await commandOnly("tool").resolve();
    assert.deepEqual([script.needsShell, script.version], [true, "tool 2"]);
  });

  test("that isn't there or doesn't run is none, and isn't tried again", async () => {
    onPath(folderWith(`broken${extension}`));
    versions[`broken${extension.toUpperCase()}`] = versions.broken = new Error("no binary");
    for (const [command, launches] of [["missing", 0], ["broken", 1]]) {
      const resolver = commandOnly(command);
      assert.equal(await resolver.resolve(), null);
      assert.equal(await resolver.resolve(), null);
      assert.equal(resolver.peek(), null);
      assert.equal(launched.length, launches, command);
    }
  });

  test("is found for real", async () => {
    childProcess.spawn.mock.restore();
    onPath(dirname(process.execPath));
    assert.equal((await commandOnly("node").resolve()).version, process.version);
  });
});

describe("the kept answer", () => {
  const setUp = () => {
    onPath(folderWith(`tool${extension}`));
    versions[`tool${extension.toUpperCase()}`] = versions.tool = "tool 1";
    return commandOnly("tool");
  };

  test("serves everybody until it's forgotten", async () => {
    const tool = setUp();
    assert.equal(tool.peek(), undefined);
    const [a, b] = await Promise.all([tool.resolve(), tool.resolve()]);
    assert.equal(a, b);
    assert.equal(await tool.resolve(), a);
    assert.equal(tool.peek(), a);
    assert.equal(launched.length, 1);
    resetCliResolverCache();
    assert.equal(tool.peek(), undefined);
    await tool.resolve();
    assert.equal(launched.length, 2);
  });

  test("isn't the one of a search that was still going when it was forgotten", async () => {
    const tool = setUp();
    const overtaken = tool.resolve();
    tool.forget();
    const latest = tool.resolve();
    assert.equal((await overtaken).version, "tool 1");
    assert.equal(tool.peek(), undefined);
    assert.equal(tool.peek(), undefined);
    const kept = await latest;
    assert.equal(tool.peek(), kept);
  });
});

describe("a CLI that a VS Code extension brings along", () => {
  /** Codex on PATH and in its extension, saying these versions. Null for one that isn't installed. */
  async function codexFrom(path, bundled) {
    resetCliResolverCache();
    onPath(path === null ? home : folderWith(`codex${extension}`));
    const folder = folderWith();
    standIn.extensions["openai.chatgpt"] = folder;
    const platform = { win32: ["windows-x86_64", "codex.exe"], linux: ["linux-x86_64", "codex"], darwin: [`darwin-${process.arch === "arm64" ? "arm64" : "x86_64"}`, "codex"] }[process.platform];
    if (bundled !== null) {
      mkdirSync(join(folder, "bin", platform[0]), { recursive: true });
      writeFileSync(join(folder, "bin", ...platform), "");
    }
    childProcess.spawn.mock.mockImplementation((command) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
      const said = command.includes(folder) ? bundled : path;
      setImmediate(() => {
        child[said instanceof Error ? "stderr" : "stdout"].emit("data", said instanceof Error ? `Error: ${said.message}` : `codex-cli ${said}`);
        child.emit("close", said instanceof Error ? 1 : 0);
      });
      return child;
    });
    return resolveCodexCli();
  }

  test("gives way to a newer one on PATH, and only to a newer one", async () => {
    const order = ["0.99.0", "0.144.0-alpha.2", "0.144.0-alpha.10", "0.144.0-beta", "0.144.0", "0.144.1", "1.0.0"];
    for (let i = 1; i < order.length; i++) {
      assert.equal((await codexFrom(order[i], order[i - 1])).source, "path", `${order[i]} is newer than ${order[i - 1]}`);
      assert.equal((await codexFrom(order[i - 1], order[i])).source, "extension-bundled", `${order[i - 1]} is older than ${order[i]}`);
    }
    assert.equal((await codexFrom("1.0.0", "1.0.0")).source, "extension-bundled");
    assert.equal((await codexFrom("1.0.0", "no number")).source, "path");
  });

  test("is the only one, or none, and a broken one is named", async () => {
    assert.equal((await codexFrom(null, "1.0.0")).passedOver, undefined);
    assert.equal((await codexFrom("1.0.0", null)).passedOver, undefined);
    assert.equal(await codexFrom(null, null), null);
    assert.equal((await codexFrom(new Error("no binary"), "1.0.0")).passedOver, "codex on PATH failed to run (Error: no binary)");
    assert.equal((await codexFrom("1.0.0", new Error("wrong chip"))).passedOver, "the openai.chatgpt extension's codex failed to run (Error: wrong chip)");
  });

  test("wins without a look at PATH where versions don't matter", async () => {
    standIn.extensions["some.tool"] = folderWith("tool-bundled");
    onPath(folderWith(`tool${extension}`));
    versions["tool-bundled"] = "tool 1";
    const tool = createCliResolver({ pathCommand: "tool", extensionId: "some.tool", bundledRelPath: () => "tool-bundled" });
    assert.equal((await tool.resolve()).source, "extension-bundled");
    assert.equal(launched.length, 1);
  });
});

test("OpenCode counts from version 2, and one that doesn't say gets the benefit of the doubt", () => {
  assert.deepEqual(["opencode 1.9.0", "2.6.4", "opencode 10.0.0", "opencode dev build"].map(isSupportedOpenCodeVersion), [false, true, true, true]);
});

describe("a script behind the Windows shell", () => {
  const start = (...args) => spawnCli({ command: "C:\\My Tools\\tool.cmd", needsShell: true }, args, {});

  test("gets every word as it was", () => {
    start("plain", "two words", "ends in \\");
    assert.deepEqual(launched, ['"C:\\My Tools\\tool.cmd" plain "two words" "ends in \\\\"']);
  });

  test("never gets what the shell would rewrite", () => {
    for (const word of ["%PATH%", "wow!", 'say "x"', "two\nlines"]) assert.throws(() => start(word), /would rewrite/, word);
    assert.deepEqual(launched, []);
  });
});

test("stopping a CLI on Windows ends what it started, and falls back to the CLI alone", (t) => {
  inPlatform(t, "win32");
  const kills = (finish) => {
    const killer = Object.assign(new EventEmitter(), { unref() {} });
    let started;
    childProcess.spawn.mock.mockImplementation((command, args) => ((started = [win32.basename(command), ...args]), killer));
    const signals = [];
    killCliProcessTree({ pid: 4242, kill: (signal) => signals.push(signal) });
    assert.deepEqual(started, ["taskkill.exe", "/pid", "4242", "/T", "/F"]);
    finish(killer);
    return signals;
  };
  assert.deepEqual(kills((k) => k.emit("exit", 0, null)), []);
  assert.deepEqual(kills((k) => k.emit("exit", 1, null)), ["SIGKILL"]);
  assert.deepEqual(kills((k) => k.emit("exit", null, "SIGTERM")), ["SIGKILL"]);
  assert.deepEqual(kills((k) => k.emit("error", new Error("no taskkill"))), ["SIGKILL"]);
});

test("so does a window that closes, and it waits for that", (t) => {
  inPlatform(t, "win32");
  const kills = (status) => {
    let started;
    t.mock.method(childProcess, "spawnSync", (command, args) => ((started = [win32.basename(command), ...args]), { status }));
    const signals = [];
    killCliProcessTreeAndWait({ pid: 4242, kill: (signal) => signals.push(signal) });
    assert.deepEqual(started, ["taskkill.exe", "/pid", "4242", "/T", "/F"]);
    return signals;
  };
  assert.deepEqual(kills(0), []);
  assert.deepEqual(kills(1), ["SIGKILL"]);
  // It took too long, or there's no taskkill.
  assert.deepEqual(kills(null), ["SIGKILL"]);
});
