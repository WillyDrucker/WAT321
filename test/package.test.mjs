// What ships: the bundles load by themselves, bring the licenses of the packages in them, and hold nothing of
// the PC they were built on.
import "./support/extensionHost.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const read = (file) => readFileSync(join(root, file), "utf8");

test("everything the package lists is there", () => {
  for (const file of [...manifest.files, manifest.main]) assert.ok(existsSync(join(root, file)), file);
});

test("the extension's bundle loads", () => {
  assert.equal(typeof createRequire(import.meta.url)(join(root, manifest.main)).activate, "function");
});

test("no bundle asks for a file or a package that isn't in it", () => {
  for (const file of ["dist/extension.js", "dist/bridge/channel.mjs", "dist/bridge/codex/compactSession.mjs"]) {
    const asked = [...read(file).matchAll(/^import .*?from "(.+?)"|[ (]require\d*\("(.+?)"\)/gm)].map((match) => match[1] ?? match[2]);
    assert.ok(asked.includes("node:fs"), file);
    // ajv holds its own name in code it writes out and never runs here.
    assert.deepEqual(asked.filter((name) => name !== "vscode" && !isBuiltin(name) && !name.startsWith("ajv")), [], file);
  }
});

test("each package in it brings its license", () => {
  const notices = read("dist/THIRD_PARTY_NOTICES.txt");
  for (const name of Object.keys(manifest.dependencies)) assert.match(notices, new RegExp(`^${name} \\d`, "m"));
});

test("it names no folder of the PC it was built on", () => {
  // The home folder as the system has it, since the one in the environment is a throwaway here.
  const spellings = [root, userInfo().homedir].flatMap((path) => [path, path.replaceAll("\\", "\\\\"), path.replaceAll("\\", "/")]);
  for (const entry of readdirSync(join(root, "dist"), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const text = readFileSync(join(entry.parentPath, entry.name), "utf8").toLowerCase();
    for (const path of spellings) assert.ok(!text.includes(path.toLowerCase()), `${entry.name} names ${path}`);
  }
});
