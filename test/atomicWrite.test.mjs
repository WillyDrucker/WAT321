// Files are replaced in one step, and some of them are the user's own, such as Claude's settings.
import { home } from "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import fs, { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";
import { writeFileAtomic } from "../out/engine/fs/atomicWrite.js";

const folder = join(home, "own-files");
const at = (name) => join(folder, name);

before(() => mkdirSync(folder, { recursive: true }));

test("a new file is written, and nothing is left beside it", () => {
  assert.equal(writeFileAtomic(at("new.json"), "text"), true);
  assert.equal(readFileSync(at("new.json"), "utf8"), "text");
  assert.deepEqual(readdirSync(folder), ["new.json"]);
});

// Only an administrator can link to a file on Windows, so where the link leads is made up.
test("a link stays one, and the file it leads to gets the text", (t) => {
  writeFileSync(at("link.json"), "a link");
  writeFileSync(at("dotfiles.json"), "old");
  t.mock.method(fs, "realpathSync", (path) => (path === at("link.json") ? at("dotfiles.json") : path));
  assert.equal(writeFileAtomic(at("link.json"), "new"), true);
  assert.deepEqual(["link.json", "dotfiles.json"].map((name) => readFileSync(at(name), "utf8")), ["a link", "new"]);
});

// Windows has no such mode, so it's only looked at what the new file is made with.
test("a file nobody else may read is never made readable", (t) => {
  writeFileSync(at("private.json"), "old");
  t.mock.method(fs, "statSync", () => ({ mode: 0o100600 }));
  const write = t.mock.method(fs, "writeFileSync");
  assert.equal(writeFileAtomic(at("private.json"), "new"), true);
  assert.equal(write.mock.calls[0].arguments[2].mode, 0o600);
});
