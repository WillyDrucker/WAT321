// Telling Claude about the bridge, and taking it back. A project's entry is written straight into its
// `.mcp.json`. The claude CLI, a stand-in here, is only asked for what WAT321 can't write itself.
import { home, standIn, vscode, workspace } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { beforeEach, test } from "node:test";

const load = createRequire(import.meta.url);
const { registerBridgeInstall } = load("../out/bridgeInstall/index.js");
const { SERVER_PATH } = load("../out/bridgeInstall/serverFiles.js");
const { openWorkspaceId } = load("../out/engine/openWorkspace.js");

const PROJECT = join(workspace, ".mcp.json");
const EVERYWHERE = join(home, ".claude.json");
const SETTINGS = join(home, ".claude", "settings.json");
const extensionPath = join(import.meta.dirname, "..");
const save = (path, value) => writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const run = (command) => vscode.commands.executeCommand(`wat321.bridge.${command}`);
const install = () => run("installUnified");
const entry = () => ({
  type: "stdio",
  command: "node",
  args: [SERVER_PATH],
  env: { WAT321_WORKSPACE_ID: openWorkspaceId(), WAT321_WORKSPACE_PATH: workspace },
});

/** What the CLI was asked, and the exit code and words it answers an `add` with. */
let asked;
let answer;
beforeEach((t) => {
  for (const path of [PROJECT, EVERYWHERE, join(home, ".claude"), join(home, ".wat321")]) rmSync(path, { recursive: true, force: true });
  standIn.reset();
  standIn.openFolders(workspace);
  asked = [];
  answer = [0, ""];
  t.mock.method(load("../out/shared/providers/claude/cliResolver.js"), "resolveClaudeCli", async () => ({ command: "claude", needsShell: false }));
  t.mock.method(load("../out/shared/providers/cliProcess.js"), "spawnCli", (_cli, args, { cwd }) => {
    asked.push(`${args.slice(1, 4).join(" ")}${cwd === workspace ? " here" : ""}`);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    const [code, words] = args[1] === "add" ? answer : [0, ""];
    setImmediate(() => (child.stderr.write(words), setImmediate(() => child.emit("close", code))));
    return child;
  });
  const context = { ...vscode.extensionContext(), extensionPath };
  registerBridgeInstall(context);
  t.after(() => context.subscriptions.forEach((subscription) => subscription.dispose()));
});

test("a project gets the entry beside its other servers, and a second start writes nothing", async () => {
  save(PROJECT, { mcpServers: { other: { command: "x" }, wat321: { command: "old" } }, extra: 1 });
  await install();
  assert.deepEqual(read(PROJECT), { mcpServers: { other: { command: "x" }, wat321: entry() }, extra: 1 });
  assert.ok(existsSync(SERVER_PATH));
  assert.deepEqual(read(SETTINGS).permissions.allow, ["ask", "session", "bridge"].map((tool) => `mcp__wat321__wat321_${tool}`));
  // Written again it would lose this spacing.
  save(PROJECT, JSON.stringify(read(PROJECT), null, 7));
  const before = readFileSync(PROJECT, "utf8");
  await install();
  assert.equal(readFileSync(PROJECT, "utf8"), before);
  assert.deepEqual(asked, []);
});

test("the entry a window without a folder made goes once a project has its own", async () => {
  save(EVERYWHERE, { mcpServers: { wat321: entry() } });
  await install();
  assert.deepEqual(asked, ["remove -s user"]);
});

test("a .mcp.json that isn't valid stays as it is, and the CLI registers the bridge", async () => {
  save(PROJECT, "{ not json");
  await install();
  assert.equal(readFileSync(PROJECT, "utf8"), "{ not json");
  assert.deepEqual(asked, ["remove -s user", "remove -s project here", "add -s project here"]);
});

test("without a folder the CLI registers it for every project, once", async () => {
  standIn.openFolders();
  await install();
  assert.deepEqual(asked, ["remove -s user", "add -s user"]);
  save(EVERYWHERE, { mcpServers: { wat321: { ...entry(), env: { WAT321_WORKSPACE_ID: "default" } } } });
  await install();
  assert.equal(asked.length, 2);
});

test("what the CLI says when it fails is what the user gets to read, and nothing is allowed", async () => {
  save(PROJECT, "{ not json");
  answer = [1, "no such scope"];
  await assert.rejects(install(), /claude mcp add failed \(exit 1\): no such scope/);
  assert.ok(!existsSync(SETTINGS));
});

test("an entry of an early version goes, one that starts our server stays", async () => {
  const projects = { "/a": { mcpServers: { wat321: { args: ["/gone/channel.mjs"] }, other: {} } }, "/b": { mcpServers: { wat321: entry() } }, "/c": {} };
  save(EVERYWHERE, { projects, oauth: "kept" });
  await install();
  delete projects["/a"].mcpServers.wat321;
  assert.deepEqual(read(EVERYWHERE), { projects, oauth: "kept" });
});

test("off takes out the entry and the tools, and waits for an install that's still at it", async () => {
  save(PROJECT, "{ not json");
  await Promise.all([install(), run("uninstallUnified")]);
  const out = ["remove -s user", "remove -s project here"];
  assert.deepEqual(asked, [...out, "add -s project here", ...out]);
  assert.deepEqual(read(SETTINGS).permissions.allow, []);
});

test("the old server's files go a minute after the last install", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const old = join(SERVER_PATH, "..", "askRouter.mjs");
  mkdirSync(join(old, ".."), { recursive: true });
  writeFileSync(old, "old");
  await install();
  t.mock.timers.tick(59_000);
  await install();
  t.mock.timers.tick(59_000);
  for (let i = 0; i < 50; i++) await new Promise((done) => setImmediate(done));
  assert.ok(existsSync(old));
  t.mock.timers.tick(1_000);
  t.mock.timers.reset();
  for (let i = 0; i < 100 && existsSync(old); i++) await new Promise((done) => setTimeout(done, 20));
  assert.ok(!existsSync(old));
});
