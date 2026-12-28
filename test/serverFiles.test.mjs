// The bridge's server on this PC after an upgrade. Claude can start it at any moment, so the new one goes in
// before anything of the old one goes out, and an older window may have put its own back.
import { home } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, test } from "node:test";
import { installServer, removeOldServerFiles, SERVER_PATH } from "../out/bridgeInstall/serverFiles.js";

const extension = join(home, "extension");
const shipped = join(extension, "dist", "bridge");
const installed = dirname(SERVER_PATH);
const NEW = { "channel.mjs": "new", "codex/compactSession.mjs": "new", "docs/inbox.md": "new" };
const OLD = {
  "channel.mjs": "old",
  "askRouter.mjs": "old",
  "codex/compactSession.mjs": "old",
  "codex/mailbox.mjs": "old",
  "opencode/dispatch.mjs": "old",
  "docs/inbox.md": "old",
  "docs/gone.md": "old",
  "node_modules/zod/package.json": "{}",
  "node_modules/@modelcontextprotocol/sdk/index.js": "old",
};

function put(folder, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
}
const files = () =>
  Object.fromEntries(
    readdirSync(installed, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [path.slice(installed.length + 1).replaceAll("\\", "/"), readFileSync(path, "utf8")])
  );
const folders = () => readdirSync(installed, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

beforeEach(() => {
  for (const folder of [extension, installed]) rmSync(folder, { recursive: true, force: true });
  put(shipped, NEW);
});

test("a first install puts all of it where Claude looks", () => {
  installServer(extension);
  assert.equal(SERVER_PATH, join(home, ".wat321", "bridge", "bin", "channel.mjs"));
  assert.deepEqual(files(), NEW);
});

test("the file Claude starts goes in last", (t) => {
  const copied = t.mock.method(fs, "copyFileSync").mock;
  installServer(extension);
  assert.match(copied.calls.at(-1).arguments[0], /channel\.mjs$/);
});

test("an upgrade leaves the old files until nobody reads them any more, then takes them all", async () => {
  put(installed, OLD);
  installServer(extension);
  assert.deepEqual(files(), { ...OLD, ...NEW });
  await removeOldServerFiles(extension);
  assert.deepEqual(files(), NEW);
  assert.deepEqual(folders(), ["codex", "docs"]);
});

test("a server an older window put back keeps its files", async () => {
  installServer(extension);
  put(installed, OLD);
  await removeOldServerFiles(extension);
  assert.deepEqual(files(), OLD);
  installServer(extension);
  await removeOldServerFiles(extension);
  assert.deepEqual(files(), NEW);
});

test("also when that window starts while the folder of packages is going", async (t) => {
  installServer(extension);
  t.mock.method(fs.promises, "rm", async () => put(installed, OLD));
  await removeOldServerFiles(extension);
  assert.deepEqual(files(), OLD);
});

test("what something else holds open goes the next time", async (t) => {
  put(installed, OLD);
  installServer(extension);
  const refuse = (real) => (path, ...rest) => {
    if (/node_modules|mailbox/.test(path)) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    return real(path, ...rest);
  };
  const held = [
    t.mock.method(fs.promises, "rm", async (...args) => refuse(async () => {})(...args)),
    t.mock.method(fs, "rmSync", refuse(fs.rmSync)),
  ];
  await removeOldServerFiles(extension);
  assert.ok(existsSync(join(installed, "node_modules")) && existsSync(join(installed, "codex", "mailbox.mjs")));
  assert.ok(!existsSync(join(installed, "askRouter.mjs")));
  for (const { mock } of held) mock.restore();
  await removeOldServerFiles(extension);
  assert.deepEqual(files(), NEW);
});

test("a folder another window took out in the meantime is no error", async (t) => {
  put(installed, OLD);
  installServer(extension);
  const read = fs.readdirSync;
  t.mock.method(fs, "readdirSync", (folder, options) => {
    if (/bin.opencode$/.test(folder)) rmSync(folder, { recursive: true });
    return read(folder, options);
  });
  await removeOldServerFiles(extension);
  assert.deepEqual(files(), NEW);
});

test("a copy another window has on its way in stays", async () => {
  installServer(extension);
  put(installed, { "channel.mjs.4711.tmp": "half" });
  await removeOldServerFiles(extension);
  assert.deepEqual(files(), { ...NEW, "channel.mjs.4711.tmp": "half" });
});
